// Unifi GPT — local full-text search over saved conversations.
// Pure module (no chrome.* dependencies) so it is unit-testable under Node.

const CJK_RE = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u;
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;

/**
 * Tokenize text into index terms.
 * Latin/digit runs become lowercased words; CJK runs become character bigrams
 * (plus the trailing single char) which gives decent phrase-less recall for
 * Chinese/Japanese/Korean queries without a word segmenter. Mixed-script runs
 * are split per script so nothing is lost.
 * @param {string} text
 * @returns {string[]}
 */
export function tokenize(text) {
  if (!text) return [];
  const chars = Array.from(String(text).toLowerCase());
  const tokens = [];
  /** @type {string[]} run of current script class */
  let run = [];
  let runClass = null; // 'word' | 'cjk' | 'other'

  const flush = () => {
    if (!run.length) return;
    if (runClass === 'word') {
      tokens.push(run.join(''));
    } else if (runClass === 'cjk') {
      if (run.length === 1) {
        tokens.push(run[0]);
      } else {
        for (let i = 0; i < run.length - 1; i += 1) tokens.push(run[i] + run[i + 1]);
        // Also index single characters so short queries can reach the match
        // quorum and single-char lookups keep working.
        for (const ch of run) tokens.push(ch);
      }
    }
    run = [];
  };

  for (const ch of chars) {
    const cls = CJK_RE.test(ch) ? 'cjk' : (WORD_CHAR_RE.test(ch) ? 'word' : 'other');
    if (cls !== runClass) {
      flush();
      runClass = cls;
    }
    run.push(ch);
  }
  flush();
  return tokens;
}

/** Collapse whitespace for snippet work. */
function squash(text) {
  return String(text).replace(/\s+/g, ' ').trim();
}

/**
 * In-memory inverted index over conversation documents.
 * Document shape: { id, title, provider, type, ts, text }
 * `text` is the pre-joined searchable content of the conversation.
 */
export class SearchIndex {
  constructor() {
    /** @type {Map<string, Map<string, number>>} token -> (docId -> tf) */
    this.postings = new Map();
    /** @type {Map<string, {title: string, provider: string, type: string, ts: number, len: number}>} */
    this.docs = new Map();
    this.totalLen = 0;
  }

  get size() {
    return this.docs.size;
  }

  clear() {
    this.postings.clear();
    this.docs.clear();
    this.totalLen = 0;
  }

  has(id) {
    return this.docs.has(id);
  }

  /** Remove a document (cheap: leave stale postings, they are skipped at query time). */
  remove(id) {
    this.docs.delete(id);
  }

  add(doc) {
    if (!doc || !doc.id) return;
    this.remove(doc.id);
    const text = squash(`${doc.title ?? ''}\n${doc.text ?? ''}`);
    this.docs.set(doc.id, {
      title: doc.title ?? '',
      provider: doc.provider ?? '',
      type: doc.type ?? 'chat',
      ts: doc.ts ?? 0,
      len: Math.max(1, text.length),
    });
    this.totalLen += Math.max(1, text.length);
    const tf = new Map();
    for (const token of tokenize(text)) {
      tf.set(token, (tf.get(token) ?? 0) + 1);
    }
    for (const [token, count] of tf) {
      let posting = this.postings.get(token);
      if (!posting) {
        posting = new Map();
        this.postings.set(token, posting);
      }
      posting.set(doc.id, count);
    }
  }

  /**
   * Query the index.
   * @param {string} query
   * @param {{provider?: string, type?: string, limit?: number, docs?: (id: string) => any}} [opts]
   *   opts.docs optionally maps id -> live document so snippets can be rebuilt
   *   from the newest message text.
   * @returns {{id: string, score: number, snippet: string}[]}
   */
  search(query, opts = {}) {
    const qTokens = [...new Set(tokenize(query))];
    if (qTokens.length === 0) return [];
    const limit = opts.limit ?? 50;

    // docId -> score accumulation, plus how many distinct query tokens hit.
    const scores = new Map();
    const hits = new Map();
    const n = Math.max(1, this.docs.size);

    for (const token of qTokens) {
      const posting = this.postings.get(token);
      if (!posting) continue;
      const idf = Math.log(1 + n / posting.size);
      for (const [docId, tf] of posting) {
        const meta = this.docs.get(docId);
        if (!meta) continue;
        if (opts.provider && meta.provider !== opts.provider) continue;
        if (opts.type && meta.type !== opts.type) continue;
        const norm = tf / meta.len;
        const titleBoost = tokenize(meta.title).includes(token) ? 2.5 : 1;
        const recency = meta.ts ? 1 + Math.min(0.3, (Date.now() - meta.ts) / (1000 * 60 * 60 * 24 * 60)) : 1;
        scores.set(docId, (scores.get(docId) ?? 0) + norm * idf * titleBoost * recency);
        hits.set(docId, (hits.get(docId) ?? 0) + 1);
      }
    }

    if (scores.size === 0) return [];

    const required = qTokens.length >= 2 ? Math.ceil(qTokens.length * 0.6) : 1;
    const results = [];
    for (const [docId, score] of scores) {
      if ((hits.get(docId) ?? 0) < required) continue;
      const fullText = opts.docs ? squash(`${opts.docs(docId)?.title ?? ''}\n${opts.docs(docId)?.text ?? ''}`) : '';
      results.push({
        id: docId,
        score: score * (1 + (hits.get(docId) ?? 0) / qTokens.length),
        snippet: buildSnippet(fullText || query, qTokens),
      });
    }
    results.sort((a, b) => b.score - a.score);
    return results.slice(0, limit);
  }
}

/**
 * Build a short snippet around the first query-token hit.
 * @param {string} text
 * @param {string[]} qTokens
 */
export function buildSnippet(text, qTokens) {
  const hay = squash(text);
  if (!hay) return '';
  let at = -1;
  let matched = '';
  const lower = hay.toLowerCase();
  for (const token of qTokens) {
    const idx = lower.indexOf(token);
    if (idx >= 0 && (at === -1 || idx < at)) {
      at = idx;
      matched = token;
    }
  }
  if (at === -1) return hay.slice(0, 140) + (hay.length > 140 ? '…' : '');
  const start = Math.max(0, at - 60);
  const end = Math.min(hay.length, at + 100);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < hay.length ? '…' : '';
  return prefix + hay.slice(start, end) + suffix;
}
