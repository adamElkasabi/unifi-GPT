// Unifi GPT — UI core: state, message port, router, provider rail, chat view.
import { PROVIDERS, PROVIDER_BY_ID } from '../shared/providers.js';
import { renderMarkdown, escapeHtml } from './md.js';
import { mountHistoryView } from './history.js';
import { mountWorkflowsView } from './workflows.js';
import { mountSettingsView } from './settings.js';

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

export const state = {
  connections: {},
  settings: {},
  run: null,
  providers: PROVIDERS,
  presets: [],
  defaults: {},
  customWorkflows: [],
  recent: [],
  view: 'chat',
  chunks: {}, // stepId -> latest streamed text
};

const viewEl = document.getElementById('view');
const toastsEl = document.getElementById('toasts');
const runBadge = document.getElementById('run-badge');

/** @type {Set<(s: typeof state, reason: string) => void>} */
const listeners = new Set();

export function onState(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notify(reason = 'state') {
  for (const fn of listeners) {
    try {
      fn(state, reason);
    } catch (e) {
      console.error(e);
    }
  }
}

// ---------------------------------------------------------------------------
// Helpers shared by all views
// ---------------------------------------------------------------------------

export function req(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!response || response.ok !== true) {
        reject(new Error(response?.error || 'Request failed'));
        return;
      }
      resolve(response);
    });
  });
}

export function esc(text) {
  return escapeHtml(text);
}

export function providerName(id) {
  return PROVIDER_BY_ID[id]?.name ?? id;
}

export function providerColor(id) {
  return PROVIDER_BY_ID[id]?.color ?? '#888';
}

export function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined });
}

export function statusDot(providerId) {
  const c = state.connections[providerId];
  const cls = !c || c.status === 'no-tab' ? 'off'
    : c.status === 'ready' ? 'on'
      : c.status === 'login' ? 'warn'
        : c.status === 'error' ? 'err'
          : 'busy';
  const title = !c || c.status === 'no-tab' ? 'No tab open'
    : c.status === 'ready' ? 'Ready'
      : c.status === 'login' ? 'Needs login'
        : c.status === 'error' ? 'Script error — reload the tab'
          : 'Loading / checking';
  return `<span class="dot ${cls}" title="${title}"></span>`;
}

export function toast(message, kind = 'info', ms = 3200) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  toastsEl.appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 350);
  }, ms);
}

export function applyMarkdown(el, text) {
  el.innerHTML = renderMarkdown(text);
}

// ---------------------------------------------------------------------------
// Port — live updates from the background worker
// ---------------------------------------------------------------------------

function connectPort() {
  const port = chrome.runtime.connect({ name: 'unifi-ui' });
  port.onMessage.addListener((msg) => {
    let reason = 'state';
    switch (msg.t) {
      case 'hello':
        state.connections = msg.connections ?? state.connections;
        state.settings = msg.settings ?? state.settings;
        state.run = msg.run ?? null;
        state.providers = msg.providers ?? state.providers;
        state.presets = msg.presets ?? state.presets;
        state.defaults = msg.defaults ?? state.defaults;
        state.customWorkflows = msg.customWorkflows ?? state.customWorkflows;
        state.recent = msg.recent ?? state.recent;
        state.chunks = {};
        reason = 'state';
        break;
      case 'conn':
        state.connections = msg.connections;
        reason = 'conn';
        break;
      case 'run':
        state.run = msg.run;
        if (msg.run && msg.run.status !== 'running') state.chunks = {};
        reason = 'run';
        break;
      case 'chunk':
        if (state.run && msg.runId === state.run.id) {
          state.chunks[msg.stepId] = msg.text;
        }
        reason = 'chunk';
        break;
      case 'settings':
        state.settings = msg.settings;
        reason = 'settings';
        break;
      case 'hist':
        reason = 'hist';
        break;
      default:
        reason = 'state';
        break;
    }
    updateRunBadge();
    notify(reason);
  });
  port.onDisconnect.addListener(() => {
    setTimeout(connectPort, 1500);
  });
}

function updateRunBadge() {
  const run = state.run;
  if (run && (run.status === 'running' || run.status === 'interrupted')) {
    runBadge.hidden = false;
    runBadge.textContent = run.status === 'running' ? `▶ ${run.name}` : `⏸ ${run.name} (interrupted)`;
    runBadge.className = `run-badge ${run.status}`;
  } else {
    runBadge.hidden = true;
  }
}

// ---------------------------------------------------------------------------
// Router / shell
// ---------------------------------------------------------------------------

const VIEWS = {
  chat: null, // mounted below
  history: mountHistoryView,
  workflows: mountWorkflowsView,
  settings: mountSettingsView,
};

let currentDispose = null;

async function setView(name) {
  if (!VIEWS[name]) name = 'chat';
  state.view = name;
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === name);
  });
  if (currentDispose) {
    try {
      currentDispose();
    } catch { /* ignore */ }
    currentDispose = null;
  }
  viewEl.innerHTML = '';
  const mount = VIEWS[name] ?? mountChatView;
  currentDispose = await mount(viewEl, state, { req, toast, onState });
}

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => setView(btn.dataset.view));
});

runBadge.addEventListener('click', () => setView('workflows'));

// ---------------------------------------------------------------------------
// Provider rail (wide layout)
// ---------------------------------------------------------------------------

function renderRail() {
  const list = document.getElementById('rail-provider-list');
  if (!list) return;
  list.innerHTML = state.providers.map((p) => `
    <div class="rail-provider" data-provider="${p.id}" title="Open ${esc(p.name)}">
      ${statusDot(p.id)}
      <span class="rp-name">${esc(p.name)}</span>
      <span class="rp-state">${railStateLabel(p.id)}</span>
    </div>`).join('');
  list.querySelectorAll('.rail-provider').forEach((el) => {
    el.addEventListener('click', async () => {
      try {
        await req({ t: 'open', provider: el.dataset.provider });
        toast(`Opening ${providerName(el.dataset.provider)}…`);
      } catch (e) {
        toast(e.message, 'err');
      }
    });
  });
}

function railStateLabel(id) {
  const c = state.connections[id];
  if (!c || c.status === 'no-tab') return 'closed';
  if (c.status === 'ready') return 'ready';
  if (c.status === 'login') return 'log in';
  if (c.status === 'error') return 'error';
  return 'open';
}

document.getElementById('btn-open-all')?.addEventListener('click', async () => {
  let opened = 0;
  for (const p of state.providers) {
    if (!state.settings.enabled?.[p.id]) continue;
    const c = state.connections[p.id];
    if (!c || c.status === 'no-tab') {
      try {
        await req({ t: 'open', provider: p.id });
        opened += 1;
      } catch { /* ignore */ }
    }
  }
  toast(opened ? `Opened ${opened} provider tab(s)` : 'All enabled providers already have tabs');
});

// ---------------------------------------------------------------------------
// Header quick actions
// ---------------------------------------------------------------------------

document.getElementById('btn-open-tab').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('ui/app.html') });
});

document.getElementById('btn-open-panel').addEventListener('click', async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id !== undefined) await chrome.sidePanel.open({ tabId: tab.id });
    else toast('Click the extension icon to open the panel', 'warn');
  } catch (e) {
    toast(`Could not open panel: ${e.message}`, 'err');
  }
});

// ---------------------------------------------------------------------------
// Chat view
// ---------------------------------------------------------------------------

const chatSel = new Set(); // selected target providers
let chatMessagesKey = ''; // rerender guard

function defaultTargets() {
  const enabled = state.providers.filter((p) => state.settings.enabled?.[p.id] !== false);
  const ready = enabled.filter((p) => state.connections[p.id]?.status === 'ready');
  return (ready.length ? ready : enabled).slice(0, 1).map((p) => p.id);
}

async function mountChatView(el, s, { req: rq, toast: to, onState: on }) {
  if (chatSel.size === 0) for (const id of defaultTargets()) chatSel.add(id);

  el.innerHTML = `
    <div class="chat-wrap">
      <div class="chat-targets" id="chat-targets"></div>
      <div class="chat-scroll" id="chat-scroll"><div class="chat-empty" id="chat-empty"></div></div>
      <div class="composer">
        <div class="composer-box">
          <textarea id="chat-input" rows="2" placeholder="Ask anything — Shift+⏎ for a new line"></textarea>
          <div class="composer-actions">
            <span class="hint" id="composer-hint"></span>
            <button id="btn-new-chat" class="ghost sm" title="Start a new chat with the first selected provider">New chat</button>
            <button id="btn-send" class="primary">Send ▸</button>
            <button id="btn-stop" class="danger" hidden>■ Stop</button>
          </div>
        </div>
      </div>
    </div>`;

  const targetsEl = el.querySelector('#chat-targets');
  const scrollEl = el.querySelector('#chat-scroll');
  const emptyEl = el.querySelector('#chat-empty');
  const input = el.querySelector('#chat-input');
  const btnSend = el.querySelector('#btn-send');
  const btnStop = el.querySelector('#btn-stop');
  const btnNew = el.querySelector('#btn-new-chat');
  const hint = el.querySelector('#composer-hint');

  function renderTargets() {
    targetsEl.innerHTML = state.providers
      .filter((p) => state.settings.enabled?.[p.id] !== false)
      .map((p) => `
        <button class="chip ${chatSel.has(p.id) ? 'sel' : ''}" data-provider="${p.id}">
          ${statusDot(p.id)} ${esc(p.name)}
        </button>`).join('');
    targetsEl.querySelectorAll('.chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const id = chip.dataset.provider;
        if (chatSel.has(id)) {
          if (chatSel.size > 1) chatSel.delete(id);
        } else {
          chatSel.add(id);
        }
        renderTargets();
        renderMessages(true).catch(() => {});
        updateHint();
      });
    });
  }

  function updateHint() {
    const n = chatSel.size;
    hint.textContent = n > 1
      ? `→ ${n} providers (broadcast)`
      : `→ ${[...chatSel].map(providerName).join(', ') || 'pick a provider'}`;
    input.placeholder = n > 1
      ? 'Ask all selected providers at once — answers appear side by side'
      : 'Ask anything — Shift+⏎ for a new line';
  }

  async function activeConvoFor(providerId) {
    // The background owns the active-chat mapping per provider.
    try {
      const res = await rq({ t: 'activeConvo', provider: providerId });
      return res.convo ?? null;
    } catch {
      return null;
    }
  }

  async function renderMessages(force = false) {
    const run = s.run;
    const isRunForChat = run && run.kind === 'chat' && [...chatSel].includes(run.steps?.[0]?.provider);
    const provider = isRunForChat ? run.steps[0].provider : [...chatSel][0];
    if (!provider) return;

    // Live run takes precedence (streaming).
    if (isRunForChat && run.status === 'running') {
      renderLiveRun(run);
      return;
    }

    const convo = await activeConvoFor(provider);
    const key = `${provider}:${convo?.id ?? 'none'}:${convo?.updatedAt ?? 0}:${run?.status ?? ''}`;
    if (!force && key === chatMessagesKey) {
      renderLiveRun(run); // stream updates / finished-output catch-up
      return;
    }
    chatMessagesKey = key;

    if (!convo || convo.messages.length === 0) {
      const c = s.connections[provider];
      const statusHint = !c || c.status === 'no-tab'
        ? 'Open it from the rail (or just send — the tab will open automatically).'
        : c.status === 'login'
          ? `Log in to ${providerName(provider)} in the opened tab, then send.`
          : c.status === 'loading'
            ? 'Waiting for the provider tab to finish loading…'
            : c.status === 'error'
              ? 'The provider tab needs a reload to re-attach the extension.'
              : 'Select multiple providers above to broadcast the same prompt and compare answers side by side.';
      scrollEl.innerHTML = `<div class="chat-empty">
        <div class="big">◈</div>
        <p>Ask <b>${esc(providerName(provider))}</b> anything.</p>
        <p class="dim">${esc(statusHint)}</p>
      </div>`;
      return;
    }

    scrollEl.innerHTML = convo.messages.map((m) => {
      if (m.role === 'user') {
        return `<div class="msg user"><div class="bubble">${renderMarkdown(m.text)}</div></div>`;
      }
      if (m.role === 'error') {
        return `<div class="msg error" data-provider="${esc(m.provider ?? '')}">
          <div class="msg-head"><span class="p-badge" style="--pc:${providerColor(m.provider)}">${esc(m.label ?? providerName(m.provider))}</span></div>
          <div class="bubble err-bubble">${esc(m.text)}</div>
        </div>`;
      }
      return `<div class="msg assistant" data-provider="${esc(m.provider ?? '')}">
        <div class="msg-head"><span class="p-badge" style="--pc:${providerColor(m.provider)}">${esc(m.label && m.label !== 'Ask' ? `${providerName(m.provider)} · ${m.label}` : providerName(m.provider))}</span></div>
        <div class="bubble">${renderMarkdown(m.text)}</div>
      </div>`;
    }).join('');
    if (run && run.status !== 'running') renderLiveRun(run);
    scrollEl.scrollTop = scrollEl.scrollHeight;
  }

  /** Render the in-flight (or just-finished) run into the transcript. */
  function renderLiveRun(run) {
    if (!run || run.kind !== 'chat') return;
    const provider = run.steps?.[0]?.provider;
    if (!chatSel.has(provider)) return;
    const step = run.steps[0];
    const streaming = run.status === 'running';
    const liveText = s.chunks[step.id] ?? step.output ?? '';
    let bubble = scrollEl.querySelector(`[data-run-step="${step.id}"]`);

    if (streaming) {
      if (bubble) {
        const out = bubble.querySelector('.bubble');
        if (out) {
          if (liveText) applyMarkdown(out, liveText);
          else out.innerHTML = '<span class="pulse">▍</span>';
        }
      } else {
        const div = document.createElement('div');
        div.className = 'msg assistant streaming';
        div.dataset.runStep = step.id;
        div.innerHTML = `
          <div class="msg-head"><span class="p-badge" style="--pc:${providerColor(provider)}">${esc(providerName(provider))}</span><span class="streaming-tag">generating…</span></div>
          <div class="bubble">${liveText ? renderMarkdown(liveText) : '<span class="pulse">▍</span>'}</div>`;
        scrollEl.appendChild(div);
      }
      scrollEl.scrollTop = scrollEl.scrollHeight;
      return;
    }

    // Finished: append once — unless the transcript already shows this output
    // (the background also appends the final message to the conversation).
    if (!bubble && (step.output || step.error)) {
      const needle = (step.error || step.output).slice(0, 120);
      const already = [...scrollEl.querySelectorAll('.msg .bubble')]
        .some((b) => b.textContent.includes(needle));
      if (already) return;
      const div = document.createElement('div');
      div.className = `msg ${step.error ? 'error' : 'assistant'}`;
      div.dataset.runStep = step.id;
      div.innerHTML = step.error
        ? `<div class="msg-head"><span class="p-badge" style="--pc:${providerColor(provider)}">${esc(providerName(provider))}</span></div><div class="bubble err-bubble">${esc(step.error)}</div>`
        : `<div class="msg-head"><span class="p-badge" style="--pc:${providerColor(provider)}">${esc(providerName(provider))}</span></div><div class="bubble">${renderMarkdown(step.output)}</div>`;
      scrollEl.appendChild(div);
      scrollEl.scrollTop = scrollEl.scrollHeight;
    }
  }

  async function send() {
    const text = input.value.trim();
    if (!text) return;
    if (s.run?.status === 'running') {
      to('A run is already in progress — stop it first.', 'warn');
      return;
    }
    const targets = [...chatSel];
    input.value = '';
    input.style.height = 'auto';
    try {
      let res;
      if (targets.length === 1) {
        res = await rq({ t: 'send', provider: targets[0], text });
      } else {
        res = await rq({ t: 'broadcast', targets, text });
      }
      state.run = res.run;
      state.chunks = {};
      updateRunBadge();
      chatMessagesKey = '';
      notify('run');
      renderMessages(true).catch(() => {});
      // For broadcast runs, switch to a run-style view immediately.
      if (targets.length > 1) setView('workflows');
    } catch (e) {
      to(e.message, 'err');
      input.value = text; // give the draft back
    }
  }

  btnSend.addEventListener('click', send);
  btnStop.addEventListener('click', async () => {
    try {
      await rq({ t: 'stop' });
      to('Stopping…');
    } catch (e) {
      to(e.message, 'err');
    }
  });
  btnNew.addEventListener('click', async () => {
    const provider = [...chatSel][0];
    if (!provider) return;
    try {
      await rq({ t: 'newChat', provider });
      chatMessagesKey = '';
      to(`Started a new chat with ${providerName(provider)}`);
      setTimeout(() => renderMessages(true), 900);
    } catch (e) {
      to(e.message, 'err');
    }
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  });
  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(220, input.scrollHeight)}px`;
  });

  const off = on((st, reason) => {
    renderTargets();
    updateHint();
    const running = st.run?.status === 'running';
    btnSend.hidden = running;
    btnStop.hidden = !running;
    if (reason === 'conn') return; // status dots already refreshed; skip refetch
    renderMessages().catch(() => {});
  });

  renderTargets();
  updateHint();
  await renderMessages(true);
  return () => off();
}

VIEWS.chat = mountChatView;

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function boot() {
  try {
    const res = await req({ t: 'state' });
    state.connections = res.connections ?? {};
    state.settings = res.settings ?? {};
    state.run = res.run ?? null;
    state.providers = res.providers ?? state.providers;
    state.presets = res.presets ?? [];
    state.defaults = res.defaults ?? {};
    state.customWorkflows = res.customWorkflows ?? [];
  } catch (e) {
    console.error(e);
    toast(`Could not reach background: ${e.message}`, 'err');
  }
  connectPort();
  updateRunBadge();
  renderRail();
  onState((s, reason) => {
    if (reason === 'conn' || reason === 'state') renderRail();
  });
  const params = new URLSearchParams(location.search);
  await setView(params.get('view') || 'chat');
}

boot();

// Re-export for views that need shared utilities.
export { renderRail };
