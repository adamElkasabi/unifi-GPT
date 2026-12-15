// Unifi GPT — History view: searchable conversation & workflow-run archive.
import { renderMarkdown, escapeHtml } from './md.js';

export async function mountHistoryView(el, state, { req, toast, onState }) {
  let query = '';
  let typeFilter = '';
  let providerFilter = '';
  let detailId = null;
  let searchTimer = null;
  let disposed = false;

  el.innerHTML = `
    <div class="hist-wrap">
      <div class="hist-toolbar">
        <input id="hist-q" class="search" type="search" placeholder="Search all conversations & runs…" autocomplete="off" />
        <select id="hist-type">
          <option value="">All types</option>
          <option value="chat">Chats</option>
          <option value="run">Workflows</option>
        </select>
        <select id="hist-provider">
          <option value="">All providers</option>
          ${state.providers.map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join('')}
        </select>
      </div>
      <div id="hist-results" class="hist-results"></div>
    </div>`;

  const qEl = el.querySelector('#hist-q');
  const typeEl = el.querySelector('#hist-type');
  const providerEl = el.querySelector('#hist-provider');
  const resultsEl = el.querySelector('#hist-results');

  async function runSearch() {
    if (disposed) return;
    try {
      if (!query.trim()) {
        const res = await req({ t: 'convos' });
        renderList(res.convos.map((c) => ({
          id: c.id,
          title: c.title || '(untitled)',
          type: c.type,
          provider: c.provider ?? '',
          preset: c.preset ?? '',
          updatedAt: c.updatedAt,
          messageCount: c.messageCount,
          snippet: `${c.messageCount} message${c.messageCount === 1 ? '' : 's'}${c.preset ? ` · ${c.preset}` : ''}`,
        })), true);
      } else {
        const res = await req({
          t: 'search', q: query, type: typeFilter || undefined, provider: providerFilter || undefined,
        });
        renderList(res.results, false);
      }
    } catch (e) {
      resultsEl.innerHTML = `<div class="empty">Search failed: ${escapeHtml(e.message)}</div>`;
    }
  }

  function renderList(items, recentMode) {
    if (!items.length) {
      resultsEl.innerHTML = `<div class="empty">
        ${recentMode ? 'No saved conversations yet — send a prompt or run a workflow.' : `Nothing matches “${escapeHtml(query)}”.`}
      </div>`;
      return;
    }
    resultsEl.innerHTML = items.map((item) => {
      const badge = item.type === 'run'
        ? `<span class="tag run">⚙ ${escapeHtml(presetLabel(item.preset))}</span>`
        : `<span class="tag chat">💬 chat</span>`;
      const prov = item.provider
        ? `<span class="p-badge" style="--pc:${colorFor(item.provider)}">${escapeHtml(nameFor(item.provider))}</span>`
        : '';
      return `
        <button class="hist-item" data-id="${item.id}">
          <div class="hist-item-top">
            ${badge}${prov}
            <span class="hist-date">${formatDate(item.updatedAt)}</span>
          </div>
          <div class="hist-title">${escapeHtml(item.title || '(untitled)')}</div>
          ${item.snippet ? `<div class="hist-snippet">${highlight(item.snippet, query)}</div>` : ''}
        </button>`;
    }).join('');
    resultsEl.querySelectorAll('.hist-item').forEach((btn) => {
      btn.addEventListener('click', () => openDetail(btn.dataset.id));
    });
  }

  async function openDetail(id) {
    if (disposed) return;
    try {
      const res = await req({ t: 'convo', id });
      const convo = res.convo;
      detailId = id;
      const head = `
        <div class="detail-head">
          <button id="hist-back" class="ghost sm">◂ Back</button>
          <div class="detail-title">
            <span class="tag ${convo.type === 'run' ? 'run' : 'chat'}">${convo.type === 'run' ? '⚙ workflow' : '💬 chat'}</span>
            <b>${escapeHtml(convo.title || '(untitled)')}</b>
          </div>
          <div class="detail-actions">
            <button id="hist-copy" class="ghost sm" title="Copy transcript">⧉ Copy</button>
            <button id="hist-del" class="ghost sm danger-text" title="Delete">🗑</button>
          </div>
        </div>`;
      const messages = (convo.messages ?? []).map((m) => {
        if (m.role === 'user') {
          return `<div class="msg user"><div class="msg-head"><span class="p-badge you">You${convo.type === 'run' ? '' : ` → ${escapeHtml(nameFor(convo.provider))}`}</span></div><div class="bubble">${renderMarkdown(m.text)}</div></div>`;
        }
        if (m.role === 'error') {
          return `<div class="msg error"><div class="msg-head"><span class="p-badge" style="--pc:${colorFor(m.provider)}">${escapeHtml(m.label || nameFor(m.provider))}</span></div><div class="bubble err-bubble">${escapeHtml(m.text)}</div></div>`;
        }
        const label = m.label && m.label !== 'Ask' ? `${nameFor(m.provider)} · ${m.label}` : nameFor(m.provider);
        return `<div class="msg assistant"><div class="msg-head"><span class="p-badge" style="--pc:${colorFor(m.provider)}">${escapeHtml(label)}</span><span class="hist-date">${formatDate(m.ts)}</span></div><div class="bubble">${renderMarkdown(m.text)}</div></div>`;
      }).join('');
      resultsEl.innerHTML = `${head}<div class="detail-body">${messages || '<div class="empty">No messages.</div>'}</div>`;

      el.querySelector('#hist-back').addEventListener('click', () => {
        detailId = null;
        runSearch();
      });
      el.querySelector('#hist-del').addEventListener('click', async () => {
        if (!confirm('Delete this conversation?')) return;
        try {
          await req({ t: 'deleteConvo', id });
          toast('Deleted', 'info');
          detailId = null;
          runSearch();
        } catch (e) {
          toast(e.message, 'err');
        }
      });
      el.querySelector('#hist-copy').addEventListener('click', async () => {
        const text = (convo.messages ?? [])
          .map((m) => `${m.role === 'user' ? 'You' : (m.label && m.label !== 'Ask' ? `${nameFor(m.provider)} · ${m.label}` : nameFor(m.provider))}:\n${m.text}`)
          .join('\n\n');
        try {
          await navigator.clipboard.writeText(text);
          toast('Transcript copied');
        } catch {
          toast('Clipboard unavailable', 'warn');
        }
      });
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  qEl.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      query = qEl.value;
      detailId = null;
      runSearch();
    }, 180);
  });
  typeEl.addEventListener('change', () => {
    typeFilter = typeEl.value;
    detailId = null;
    runSearch();
  });
  providerEl.addEventListener('change', () => {
    providerFilter = providerEl.value;
    detailId = null;
    runSearch();
  });

  const off = onState((s, reason) => {
    if (reason !== 'hist' && reason !== 'state') return;
    if (!detailId) runSearch();
  });

  await runSearch();

  return () => {
    disposed = true;
    clearTimeout(searchTimer);
    off();
  };
}

// --- small local helpers -----------------------------------------------------

function nameFor(id) {
  const map = { chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', grok: 'Grok', deepseek: 'DeepSeek', kimi: 'Kimi', qwen: 'Qwen', perplexity: 'Perplexity', copilot: 'Copilot', mistral: 'Mistral' };
  return map[id] ?? id ?? '';
}

function colorFor(id) {
  const map = { chatgpt: '#10a37f', claude: '#d97706', gemini: '#4285f4', grok: '#e11d48', deepseek: '#4d6bfe', kimi: '#121212', qwen: '#615ced', perplexity: '#20b8cd', copilot: '#0078d4', mistral: '#ff7000' };
  return map[id] ?? '#888';
}

function presetLabel(id) {
  const map = { free: 'Broadcast', debate: 'Debate', consult: 'Consult', coding: 'Coding', roundtable: 'Roundtable', custom: 'Custom' };
  return map[id] ?? id ?? 'Workflow';
}

function formatDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function highlight(text, q) {
  const safe = escapeHtml(text);
  const terms = q.trim().split(/\s+/).filter((t) => t.length > 1).slice(0, 6);
  if (!terms.length) return safe;
  let out = safe;
  for (const term of terms) {
    const re = new RegExp(`(${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
    out = out.replace(re, '<mark>$1</mark>');
  }
  return out;
}
