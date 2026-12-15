// Unifi GPT — minimal, safe Markdown renderer for provider responses.
// All input is treated as untrusted text: HTML is escaped before any markup
// is applied, so provider output can never inject markup or scripts.

export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function inline(text) {
  let out = text;
  // inline code first (no other inline rules inside)
  out = out.replace(/`([^`\n]+)`/g, (_, c) => `<code>${c}</code>`);
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');
  out = out.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  out = out.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  return out;
}

/**
 * Render markdown to safe HTML.
 * @param {string} raw
 * @returns {string}
 */
export function renderMarkdown(raw) {
  const src = escapeHtml(raw);
  const lines = src.split('\n');
  const html = [];
  let paragraph = [];
  let listType = null; // 'ul' | 'ol'
  let codeBlock = null; // {lang, lines}
  let quote = [];

  const flushParagraph = () => {
    if (paragraph.length) {
      html.push(`<p>${inline(paragraph.join('\n')).replace(/\n/g, '<br>')}</p>`);
      paragraph = [];
    }
  };
  const flushList = () => {
    if (listType) {
      html.push(`</${listType}>`);
      listType = null;
    }
  };
  const flushQuote = () => {
    if (quote.length) {
      html.push(`<blockquote>${inline(quote.join('\n')).replace(/\n/g, '<br>')}</blockquote>`);
      quote = [];
    }
  };
  const flushAll = () => {
    flushParagraph();
    flushList();
    flushQuote();
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    // fenced code
    const fence = line.match(/^```(\w*)\s*$/);
    if (fence) {
      if (codeBlock) {
        html.push(`<pre><code${codeBlock.lang ? ` data-lang="${codeBlock.lang}"` : ''}>${codeBlock.lines.join('\n')}</code></pre>`);
        codeBlock = null;
      } else {
        flushAll();
        codeBlock = { lang: fence[1] || '', lines: [] };
      }
      continue;
    }
    if (codeBlock) {
      codeBlock.lines.push(line);
      continue;
    }

    if (!line.trim()) {
      flushAll();
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flushAll();
      const level = Math.min(6, heading[1].length + 2); // h3..h6 baseline (h1/h2 get +2)
      html.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      continue;
    }

    if (/^([-*_])\1{2,}\s*$/.test(line.trim())) {
      flushAll();
      html.push('<hr>');
      continue;
    }

    if (line.startsWith('&gt; ')) {
      flushParagraph();
      flushList();
      quote.push(line.slice(5));
      continue;
    }

    const ul = line.match(/^\s*[-*+]\s+(.*)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ul || ol) {
      flushParagraph();
      flushQuote();
      const want = ul ? 'ul' : 'ol';
      if (listType !== want) {
        flushList();
        listType = want;
        html.push(`<${want}>`);
      }
      html.push(`<li>${inline((ul || ol)[1])}</li>`);
      continue;
    }

    flushList();
    flushQuote();
    paragraph.push(line);
  }

  if (codeBlock) {
    html.push(`<pre><code>${codeBlock.lines.join('\n')}</code></pre>`);
  }
  flushAll();
  return html.join('\n');
}
