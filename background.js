// Unifi GPT — background service worker.
// Orchestrates provider tabs, prompt delivery, response collection, multi-model
// workflows, history and search. No APIs, no servers — everything drives the
// provider web pages through your existing logged-in sessions.
//
// Delivery/recovery logic adapted from Multi-AI Chat (MIT) — see NOTICE.

import { PROVIDERS, PROVIDER_BY_ID, providerForUrl } from './shared/providers.js';
import { SearchIndex } from './shared/search.js';
import {
  PRESETS,
  DEFAULT_ROLES,
  buildPresetRun,
  normalizeCustomWorkflow,
  renderTemplate,
} from './shared/workflows.js';
import { decodeProviderError, isErrorPayload } from './shared/errors.js';

// ---------------------------------------------------------------------------
// Constants & state
// ---------------------------------------------------------------------------

const UI_PORT = 'unifi-ui';
const RESPONSE_TIMEOUT_MS = 600_000; // 10 minutes — deep reasoning models are slow
const PARALLEL_DEMAND_MS = 20_000;  // min gap between parallel probes so tabs stay calm
const CONVO_CAP = 400;

const DEFAULT_SETTINGS = {
  actionBehavior: 'panel', // 'panel' | 'tab'
  autoRetry: true,
  enabled: Object.fromEntries(PROVIDERS.map((p) => [p.id, true])),
};

/** @type {{status: string, tabId?: number, loggedIn?: boolean|null}[]} */
const connections = Object.fromEntries(
  PROVIDERS.map((p) => [p.id, { status: 'no-tab' }]),
);

/** @type {Map<string, any>} requestId -> waiter */
const waiters = new Map();

/** @type {Set<chrome.runtime.Port>} */
const uiPorts = new Set();

/** @type {any} */
let activeRun = null;
let runChain = Promise.resolve();
let settings = { ...DEFAULT_SETTINGS };
let keepaliveTimer = null;
let initialized = null;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
const errText = (e) => (e instanceof Error ? e.message : String(e));
const nameOf = (id) => PROVIDER_BY_ID[id]?.name ?? id;

function broadcast(message) {
  for (const port of uiPorts) {
    try {
      port.postMessage(message);
    } catch {
      uiPorts.delete(port);
    }
  }
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

async function loadSettings() {
  const stored = await chrome.storage.local.get('settings');
  settings = {
    ...DEFAULT_SETTINGS,
    ...(stored.settings ?? {}),
    enabled: { ...DEFAULT_SETTINGS.enabled, ...(stored.settings?.enabled ?? {}) },
  };
  return settings;
}

async function saveSettings(patch) {
  settings = { ...settings, ...patch };
  await chrome.storage.local.set({ settings });
  return settings;
}

async function loadActiveRun() {
  const stored = await chrome.storage.local.get('activeRun');
  const run = stored.activeRun ?? null;
  if (run && run.status === 'running') {
    // The worker died mid-run (browser restart or idle termination).
    run.status = 'interrupted';
    await chrome.storage.local.set({ activeRun: run });
    broadcast({ t: 'run', run });
  }
  activeRun = run;
  return activeRun;
}

async function persistRun(run) {
  // A cancelled run must not clobber a newer run that started meanwhile.
  if (activeRun && activeRun.id !== run.id && activeRun.status === 'running') return;
  activeRun = run;
  await chrome.storage.local.set({ activeRun: run });
  broadcast({ t: 'run', run });
}

async function loadConvos() {
  const stored = await chrome.storage.local.get('convos');
  return stored.convos ?? [];
}

async function saveConvos(convos) {
  // Cap history: drop the oldest finished conversations first.
  let kept = convos;
  if (kept.length > CONVO_CAP) {
    const sorted = [...kept].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    kept = sorted.slice(0, CONVO_CAP);
  }
  await chrome.storage.local.set({ convos: kept });
  indexDirty = true;
  broadcast({ t: 'hist' });
  return kept;
}

// ---------------------------------------------------------------------------
// Search index (lazy, invalidated on writes)
// ---------------------------------------------------------------------------

let searchIndex = null;
let indexDirty = true;

function convoSearchText(convo) {
  const parts = [convo.title ?? '', convo.input ?? ''];
  for (const m of convo.messages ?? []) {
    const who = m.label ?? (m.role === 'user' ? 'You' : PROVIDER_BY_ID[m.provider]?.name ?? '');
    parts.push(`${who}: ${m.text ?? ''}`);
  }
  return parts.join('\n');
}

async function getSearchIndex() {
  if (searchIndex && !indexDirty) return searchIndex;
  const convos = await loadConvos();
  searchIndex = new SearchIndex();
  for (const convo of convos) {
    searchIndex.add({
      id: convo.id,
      title: convo.title,
      provider: convo.provider ?? '',
      type: convo.type,
      ts: convo.updatedAt ?? convo.createdAt ?? 0,
      text: convoSearchText(convo),
    });
  }
  indexDirty = false;
  return searchIndex;
}

async function searchHistory(q, opts = {}) {
  const index = await getSearchIndex();
  const convos = await loadConvos();
  const byId = new Map(convos.map((c) => [c.id, c]));
  const hits = index.search(q, {
    provider: opts.provider || undefined,
    type: opts.type || undefined,
    limit: opts.limit ?? 50,
    docs: (id) => {
      const c = byId.get(id);
      return c ? { title: c.title, text: convoSearchText(c) } : null;
    },
  });
  return hits.map((h) => {
    const convo = byId.get(h.id);
    return {
      id: h.id,
      score: h.score,
      snippet: h.snippet,
      title: convo?.title ?? '',
      type: convo?.type ?? 'chat',
      provider: convo?.provider ?? '',
      preset: convo?.preset ?? '',
      updatedAt: convo?.updatedAt ?? 0,
      messageCount: convo?.messages?.length ?? 0,
    };
  });
}

// ---------------------------------------------------------------------------
// Connections — track one usable tab per provider
// ---------------------------------------------------------------------------

function isTabUsable(tab) {
  return Boolean(tab && !tab.discarded && !tab.frozen && tab.status !== 'loading');
}

async function refreshConnections() {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch {
    return;
  }
  const candidates = Object.fromEntries(PROVIDERS.map((p) => [p.id, []]));
  for (const tab of tabs) {
    const provider = providerForUrl(tab.url);
    if (!provider) continue;
    candidates[provider.id].push(tab);
  }
  for (const provider of PROVIDERS) {
    const list = candidates[provider.id].sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
    const current = connections[provider.id];
    // Prefer: our current tab if it is usable → any usable tab → our current
    // tab even if discarded (it gets revived on demand) → newest tab.
    const chosen = list.find((t) => t.id === current.tabId && isTabUsable(t))
      ?? list.find(isTabUsable)
      ?? list.find((t) => t.id === current.tabId)
      ?? list[0];
    if (!chosen) {
      if (current.status !== 'no-tab') {
        connections[provider.id] = { status: 'no-tab' };
        broadcast({ t: 'conn', connections });
      }
      continue;
    }
    if (current.tabId === chosen.id && current.status !== 'no-tab' && current.status !== 'loading') {
      continue; // keep known state; probes update it
    }
    const status = isTabUsable(chosen) ? (current.status === 'no-tab' || current.status === 'loading' ? 'loading' : current.status) : 'loading';
    connections[provider.id] = { status, tabId: chosen.id, loggedIn: current.loggedIn };
    broadcast({ t: 'conn', connections });
    if (isTabUsable(chosen)) void probeConnection(provider.id, chosen.id);
  }
}

function connectionForTabEvent(providerId, tab) {
  const current = connections[providerId];
  if (!tab) {
    connections[providerId] = { status: 'no-tab' };
  } else if (!isTabUsable(tab)) {
    connections[providerId] = { status: 'loading', tabId: tab.id };
  } else {
    connections[providerId] = { ...current, status: current.status === 'no-tab' ? 'loading' : current.status, tabId: tab.id };
  }
  broadcast({ t: 'conn', connections });
}

/** Ask the content script for a status report, then read the composer state
 *  directly so the rail shows an honest ready/login status even when the
 *  content script's own login detector cannot decide (returns null). */
async function probeConnection(providerId, tabId) {
  const provider = PROVIDER_BY_ID[providerId];
  if (!provider) return;
  try {
    await deliverToTab(providerId, tabId, { action: 'CHECK_STATUS', provider: providerId });
    let status = 'unknown';
    let loggedIn;
    try {
      const snap = await readProviderDom(tabId, provider.selectors);
      if (snap) {
        if (snap.loggedOut) {
          status = 'login';
          loggedIn = false;
        } else if (snap.hasComposer) {
          status = 'ready';
          loggedIn = true;
        }
      }
    } catch { /* keep unknown */ }
    const current = connections[providerId];
    if (current.tabId === tabId) {
      connections[providerId] = {
        ...current, tabId,
        status: current.status === 'login' && status === 'unknown' ? 'login' : status,
        loggedIn: loggedIn ?? current.loggedIn,
      };
      broadcast({ t: 'conn', connections });
    }
  } catch (error) {
    const current = connections[providerId];
    if (current.tabId === tabId) {
      connections[providerId] = { ...current, status: 'error' };
      broadcast({ t: 'conn', connections });
    }
  }
}

// ---------------------------------------------------------------------------
// Delivery — talk to the content script, re-injecting it when needed
// ---------------------------------------------------------------------------

async function deliverToTab(providerId, tabId, message) {
  const provider = PROVIDER_BY_ID[providerId];
  if (!provider) throw new Error(`Unknown provider ${providerId}`);
  const send = () => chrome.tabs.sendMessage(tabId, message);
  try {
    return await send();
  } catch (firstError) {
    if (!/Receiving end does not exist/i.test(errText(firstError))) throw firstError;
    // No listener: the tab predates install/reload. Inject the packaged script.
    const tab = await chrome.tabs.get(tabId);
    if (!tab?.url || providerForUrl(tab.url)?.id !== providerId || !isTabUsable(tab)) {
      throw new Error(`${provider.name} tab is not ready (reloading or closed)`);
    }
    await chrome.scripting.executeScript({ target: { tabId }, files: [provider.script] });
    await delay(200);
    return await send();
  }
}

/** Find (or open) the provider's tab and make sure it is ready. */
// Tabs the extension opens are collected into one collapsed group so fresh
// provider chats never litter the tab strip (and they open in the
// background — the user's current tab keeps focus).
let providerGroupId = null;
async function addToProviderGroup(tabId) {
  try {
    if (typeof chrome.tabs.group !== 'function' || !chrome.tabGroups
        || typeof chrome.tabGroups.update !== 'function') return;
    let groupId = providerGroupId;
    if (groupId != null) {
      const alive = await chrome.tabGroups.get(groupId).catch(() => null);
      if (!alive) groupId = null;
    }
    if (groupId == null) {
      groupId = await chrome.tabs.group({ tabIds: [tabId] });
      providerGroupId = groupId;
      await chrome.tabGroups.update(groupId, { collapsed: true, title: 'Unifi GPT', color: 'purple' });
    } else {
      await chrome.tabs.group({ groupId, tabIds: [tabId] });
      await chrome.tabGroups.update(groupId, { collapsed: true });
    }
  } catch { /* best effort — grouping must never break a send */ }
}

async function ensureTab(providerId, { createIfMissing = true } = {}) {
  const provider = PROVIDER_BY_ID[providerId];
  if (!provider) throw new Error(`Unknown provider ${providerId}`);
  const current = connections[providerId];
  if (current.tabId && isTabUsable(await chrome.tabs.get(current.tabId).catch(() => null))) {
    return current.tabId;
  }
  await refreshConnections();
  const again = connections[providerId];
  let existing = again.tabId ? await chrome.tabs.get(again.tabId).catch(() => null) : null;
  if (existing && isTabUsable(existing)) return existing.id;
  if (!createIfMissing) throw new Error(`No open tab for ${provider.name}`);

  // A discarded/frozen tab is revived in place — creating a duplicate tab
  // each send used to pile up provider tabs and race their load events.
  if (existing && (existing.discarded || existing.frozen)) {
    try {
      connections[providerId] = { status: 'loading', tabId: existing.id };
      broadcast({ t: 'conn', connections });
      await chrome.tabs.reload(existing.id);
      const ready = await waitForTabReady(providerId, existing.id, 30_000);
      if (ready) return existing.id;
    } catch { /* fall through and create a fresh tab */ }
  }

  const tab = await chrome.tabs.create({ url: provider.home, active: false });
  connections[providerId] = { status: 'loading', tabId: tab.id };
  broadcast({ t: 'conn', connections });
  void addToProviderGroup(tab.id);
  // Wait for load + content script.
  const ready = await waitForTabReady(providerId, tab.id, 30_000);
  if (!ready) throw new Error(`${provider.name} tab did not finish loading`);
  return tab.id;
}

function waitForTabReady(providerId, tabId, timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    const timer = setInterval(async () => {
      if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        resolve(false);
        return;
      }
      try {
        const tab = await chrome.tabs.get(tabId);
        if (!isTabUsable(tab)) return;
        await deliverToTab(providerId, tabId, { action: 'CHECK_STATUS', provider: providerId });
        clearInterval(timer);
        const current = connections[providerId];
        connections[providerId] = { ...current, status: current.loggedIn === false ? 'login' : 'unknown', tabId };
        broadcast({ t: 'conn', connections });
        resolve(true);
      } catch {
        /* keep waiting */
      }
    }, 700);
  });
}

// ---------------------------------------------------------------------------
// sendAndWait — one prompt to one provider, resolved with the final answer
// ---------------------------------------------------------------------------

function registerWaiter(requestId, providerId, runId, stepId, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (waiters.get(requestId)) {
        waiters.delete(requestId);
        reject(Object.assign(new Error(`${nameOf(providerId)} timed out`), { delivered: true, provider: providerId }));
      }
    }, timeoutMs);
    waiters.set(requestId, { requestId, providerId, runId, stepId, resolve, reject, timer, delivered: false });
  });
}

function settleWaiter(requestId, error, payload) {
  const waiter = waiters.get(requestId);
  if (!waiter) return;
  clearTimeout(waiter.timer);
  if (waiter.poll) clearInterval(waiter.poll);
  waiters.delete(requestId);
  if (error) waiter.reject(error);
  else waiter.resolve(payload);
}

async function sendAndWait(providerId, text, { runId, stepId, serial = false, timeoutMs = RESPONSE_TIMEOUT_MS, attempt = 1 }) {
  // Resolve the tab FIRST. Registering the waiter before our own tab creation
  // used to let the creation's "loading" event kill the waiter immediately
  // ("X tab reloaded") before the prompt was ever delivered.
  let tabId;
  try {
    tabId = await ensureTab(providerId);
  } catch (error) {
    throw Object.assign(error instanceof Error ? error : new Error(errText(error)), {
      delivered: false, provider: providerId,
    });
  }

  const requestId = `${runId}:${stepId}:${uuid()}`;
  const pending = registerWaiter(requestId, providerId, runId, stepId, timeoutMs);
  pending.catch(() => {}); // avoid unhandled rejection before delivery settles
  const waiter = waiters.get(requestId);
  if (!waiter) return pending; // stopped synchronously (defensive)
  waiter.tabId = tabId;
  waiter.promptText = text;

  // Note: sends never steal focus — the prompt is dispatched to the
  // provider tab in the background so the user stays where they are.

  // A RETRY whose prompt already reached the page (the first attempt's ack
  // was lost, or its rejection raced the actual send) must ATTACH to the
  // in-flight turn instead of sending the prompt a second time — that is
  // how providers ended up answering the same prompt twice.
  if (attempt > 1) {
    const selectors = PROVIDER_BY_ID[providerId]?.selectors;
    const promptCore = text.trim().slice(0, 80);
    if (selectors && promptCore) {
      try {
        const snap = await readProviderDom(tabId, selectors);
        if (snap && (snap.lastUserMessage ?? '').includes(promptCore)) {
          startLiveStream(waiter, tabId);
          return pending;
        }
      } catch { /* fall through to a normal delivery */ }
    }
  }

  const sendPayload = {
    action: 'SEND_MESSAGE',
    provider: providerId,
    requestId,
    workflowId: runId,
    payload: { text },
  };

  try {
    let result = await deliverToTab(providerId, tabId, sendPayload);
    // A previous generation still holds the composer (raw i18n
    // error.response_in_progress — typically after a stop that did not
    // reach the content script). Stop it — an unscoped STOP_GENERATION
    // always matches — and deliver once more instead of failing with a
    // raw error string.
    if (result && typeof result === 'object' && result.ok === false
        && String(result.error ?? '').includes('response_in_progress')) {
      try {
        await deliverToTab(providerId, tabId, { action: 'STOP_GENERATION', provider: providerId });
      } catch { /* best effort */ }
      await delay(1500);
      result = await deliverToTab(providerId, tabId, sendPayload);
    }
    if (result && typeof result === 'object' && result.ok === true) {
      const w = waiters.get(requestId);
      if (w) {
        w.delivered = true;
        startLiveStream(w, tabId);
      }
    } else if (result && typeof result === 'object' && result.ok === false) {
      settleWaiter(requestId, Object.assign(
        new Error(decodeProviderError(result.error || `Delivery rejected by ${nameOf(providerId)}`, nameOf)),
        { delivered: false, provider: providerId },
      ));
    } else {
      settleWaiter(requestId, Object.assign(new Error(`No acknowledgement from ${nameOf(providerId)}`), {
        delivered: false, provider: providerId,
      }));
    }
  } catch (error) {
    settleWaiter(requestId, Object.assign(new Error(errText(error)), { delivered: false, provider: providerId }));
  }
  return pending;
}

async function stopProvider(providerId, runId) {
  const current = connections[providerId];
  if (!current?.tabId) return;
  try {
    // UNSCOPED on purpose: the content script only stops when no requestId /
    // workflowId is given (scoped stops must match the active request id
    // exactly, which our run-scoped id never did — the composer stayed
    // stuck and every following send failed with error.response_in_progress).
    await deliverToTab(providerId, current.tabId, { action: 'STOP_GENERATION', provider: providerId });
  } catch { /* best effort */ }
}

// ---------------------------------------------------------------------------
// Navigation recovery — collect the answer straight from the page DOM when a
// provider hard-navigates mid-request (common: ChatGPT/Gemini switch to the
// conversation URL with a real page load after the first send, which destroys
// the content script's in-memory request state).
// ---------------------------------------------------------------------------

const RECOVERY_POLL_MS = 1500;
const RECOVERY_STABLE_MS = 3000;
const RECOVERY_LOST_PROMPT_MS = 20_000;
const RECOVERY_GIVEUP_MS = 120_000;
const LIVE_STREAM_MS = 1000;
const LIVE_DONE_MS = 6000;

/** Read busy/response/composer state from a provider page (no content script
 *  needed — a plain injected function with per-provider selectors). */
async function readProviderDom(tabId, selectors) {
  if (!selectors) return null;
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: (sel) => {
      const visible = (el) => {
        try {
          const s = getComputedStyle(el);
          return s.display !== 'none' && s.visibility !== 'hidden' && el.getClientRects().length > 0;
        } catch { return false; }
      };
      const q = (list) => {
        const out = [];
        for (const s of list ?? []) {
          try { document.querySelectorAll(s).forEach((e) => out.push(e)); } catch { /* invalid selector */ }
        }
        return out;
      };
      let busy = false;
      for (const s of sel.stop ?? []) {
        const el = q([s]).find(visible);
        if (el && !el.disabled && el.getAttribute('aria-disabled') !== 'true') { busy = true; break; }
      }
      const responses = q(sel.response).filter(visible);
      let text = '';
      for (let i = responses.length - 1; i >= 0; i -= 1) {
        const t = (responses[i].innerText ?? '').trim();
        if (t) { text = t; break; }
      }
      const inputs = q(sel.input).filter(visible);
      let inputText = '';
      if (inputs.length) {
        const el = inputs[inputs.length - 1];
        inputText = (el.innerText ?? el.value ?? '').trim();
      }
      // Most recent user-message bubble — positive evidence that a prompt
      // was actually accepted by the provider.
      let lastUserMessage = '';
      const userMsgs = q(sel.userMessage ?? []).filter(visible);
      for (let i = userMsgs.length - 1; i >= 0; i -= 1) {
        const t = (userMsgs[i].innerText ?? '').trim();
        if (t) { lastUserMessage = t; break; }
      }
      const signInPattern = /^(sign\s?in|log\s?in|login|登录|登入)$/i;
      let loggedOut = false;
      for (const el of document.querySelectorAll('a, button, [role="button"]')) {
        if (!(el instanceof HTMLElement) || !visible(el)) continue;
        const label = (el.textContent ?? '').trim().replace(/\s+/g, ' ');
        if (label && label.length <= 24 && signInPattern.test(label)) { loggedOut = true; break; }
      }
      return { busy, text, inputText, lastUserMessage, loggedOut, hasComposer: inputs.length > 0 };
    },
    args: [selectors],
  });
  const first = results?.[0];
  return first && typeof first.result === 'object' ? first.result : null;
}

function startNavigationRecovery(waiter, tabId) {
  if (waiter.recoveryStarted) return;
  waiter.recoveryStarted = true;
  if (waiter.poll) clearInterval(waiter.poll); // live-stream poll hands over
  const { requestId, providerId } = waiter;
  const selectors = PROVIDER_BY_ID[providerId]?.selectors;
  if (!selectors) {
    settleWaiter(requestId, Object.assign(new Error(`${nameOf(providerId)} tab reloaded`), {
      delivered: true, provider: providerId,
    }));
    return;
  }

  const giveUp = (message, delivered) => {
    settleWaiter(requestId, Object.assign(new Error(message), { delivered, provider: providerId }));
  };

  (async () => {
    // 1. Wait for the provider tab to finish its navigation (max 30s).
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (!waiters.has(requestId)) return;
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (tab && isTabUsable(tab) && tab.status === 'complete') break;
      await delay(500);
    }
    if (!waiters.has(requestId)) return;
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || !isTabUsable(tab)) {
      giveUp(`${nameOf(providerId)} tab reloaded`, true);
      return;
    }

    // 2. Baseline: what the page shows right now (usually the prompt or an
    //    older answer). Anything different later counts as the new response.
    let baseline;
    try {
      baseline = await readProviderDom(tabId, selectors);
    } catch { baseline = null; }
    if (!waiters.has(requestId)) return;
    if (!baseline) {
      giveUp(`${nameOf(providerId)} tab reloaded`, true);
      return;
    }

    const startedAt = Date.now();
    let sawNewText = false;
    let sawBusy = false;
    let lastText = null;
    let lastChange = Date.now();

    const poll = setInterval(async () => {
      if (!waiters.has(requestId)) { clearInterval(poll); return; }
      let snap;
      try {
        snap = await readProviderDom(tabId, selectors);
      } catch { return; } // transient (tab mid-load) — keep polling
      if (!waiters.has(requestId)) { clearInterval(poll); return; }
      if (!snap) return;

      if (snap.busy) sawBusy = true;
      const candidate = (snap.text ?? '').trim();
      if (candidate && candidate !== (baseline.text ?? '').trim()) sawNewText = true;
      if (candidate !== lastText) {
        lastText = candidate;
        lastChange = Date.now();
      }

      const elapsed = Date.now() - startedAt;

      // 2a. The navigation happened before the prompt was actually submitted:
      //     the composer still holds our text → safe to retry the send.
      if (!sawBusy && !sawNewText && elapsed > RECOVERY_LOST_PROMPT_MS) {
        const prompt = (waiter.promptText ?? '').trim().slice(0, 120);
        const draftStillThere = prompt && (snap.inputText ?? '').includes(prompt.slice(0, 80));
        if (draftStillThere) {
          clearInterval(poll);
          settleWaiter(requestId, Object.assign(
            new Error(`${nameOf(providerId)} reloaded before the prompt was sent`),
            { delivered: false, provider: providerId },
          ));
          return;
        }
      }

      // 2b. Nothing ever happened after the reload → give up early (the
      //     original 10-minute timeout still backs everything up).
      if (!sawBusy && !sawNewText && elapsed > RECOVERY_GIVEUP_MS) {
        clearInterval(poll);
        giveUp(`Response lost after ${nameOf(providerId)} reloaded`, true);
        return;
      }

      // 2c. New text finished streaming (no busy signal, stable for a few
      //     seconds) → resolve the waiter with the recovered answer.
      if (sawNewText && !snap.busy && lastText && Date.now() - lastChange >= RECOVERY_STABLE_MS) {
        clearInterval(poll);
        settleWaiter(requestId, null, lastText);
      }
    }, RECOVERY_POLL_MS);
    waiter.poll = poll;
  })().catch((error) => {
    giveUp(errText(error), true);
  });
}

// While a delivered prompt waits for RESPONSE_DONE, mirror the provider's
// response area into the UI every second. Content-script chunk emission is
// suppressed during provider "thinking" states, which made the run panel
// look frozen until the full answer landed. The first snapshot is a
// baseline (it may hold the previous turn's answer); only later changes
// are broadcast.
function startLiveStream(waiter, tabId) {
  const { requestId, providerId } = waiter;
  const selectors = PROVIDER_BY_ID[providerId]?.selectors;
  if (!selectors) return;
  if (waiter.poll) clearInterval(waiter.poll);
  let baseline = null;
  let lastText = null;
  let lastSent = null;
  let lastChange = Date.now();
  let sawChange = false;
  let inFlight = false;
  const poll = setInterval(async () => {
    if (inFlight) return;
    if (!waiters.has(requestId)) { clearInterval(poll); return; }
    inFlight = true;
    try {
      const snap = await readProviderDom(tabId, selectors);
      if (!waiters.has(requestId)) { clearInterval(poll); return; }
      if (!snap) return;
      const text = (snap.text ?? '').trim();
      if (baseline === null) {
        baseline = text;
        lastText = text;
        lastSent = text;
        lastChange = Date.now();
        return;
      }
      if (text !== lastText) {
        lastText = text;
        lastChange = Date.now();
      }
      if (text && text !== baseline) sawChange = true;
      if (text && text !== lastSent) {
        lastSent = text;
        broadcast({
          t: 'chunk', runId: waiter.runId, requestId,
          provider: providerId, stepId: waiter.stepId, text,
        });
      }
      // Finish detection: the answer stopped changing while the provider is
      // idle → treat it as complete even when the content script never
      // reports RESPONSE_DONE (its tracking can die after hard navigations
      // or an unconfirmed send).
      if (sawChange && lastText && !snap.busy
          && Date.now() - lastChange >= LIVE_DONE_MS) {
        clearInterval(poll);
        settleWaiter(requestId, null, lastText);
      }
    } catch { /* tab busy or navigating — retry next tick */ }
    finally { inFlight = false; }
  }, LIVE_STREAM_MS);
  waiter.poll = poll;
}

// The content script reported error.send_unconfirmed: it dispatched the
// prompt but never observed the provider accept it. Two possibilities:
//   (a) the send actually went through — the answer is (or will be) in the
//       response area; resolve with it once it settles;
//   (b) the prompt never left the composer — fail with delivered:false so
//       executeStep re-sends instead of burning the whole step.
function startSendRecovery(waiter, tabId) {
  if (waiter.recoveryStarted) return;
  waiter.recoveryStarted = true;
  if (waiter.poll) clearInterval(waiter.poll); // live-stream poll hands over
  const { requestId, providerId } = waiter;
  const selectors = PROVIDER_BY_ID[providerId]?.selectors;
  if (!selectors) {
    settleWaiter(requestId, Object.assign(
      new Error(`${nameOf(providerId)} did not confirm the send`),
      { delivered: true, provider: providerId },
    ));
    return;
  }

  const giveUp = (message, delivered) => {
    settleWaiter(requestId, Object.assign(new Error(message), { delivered, provider: providerId }));
  };

  (async () => {
    let baseline;
    try {
      baseline = await readProviderDom(tabId, selectors);
    } catch { baseline = null; }
    if (!waiters.has(requestId)) return;
    if (!baseline) {
      giveUp(`${nameOf(providerId)} did not confirm the send`, true);
      return;
    }

    const startedAt = Date.now();
    const baselineText = (baseline.text ?? '').trim();
    const promptCore = (waiter.promptText ?? '').trim().slice(0, 80);
    let sawNewText = false;
    // The provider already rendered our prompt as a user message → the send
    // went through. Never auto-re-send after that (that is how Grok ended up
    // answering the same prompt twice).
    let sawSentEvidence = Boolean(promptCore && (baseline.lastUserMessage ?? '').includes(promptCore));
    let draftHits = 0;
    let lastText = baselineText;
    let lastChange = Date.now();

    const poll = setInterval(async () => {
      if (!waiters.has(requestId)) { clearInterval(poll); return; }
      let snap;
      try {
        snap = await readProviderDom(tabId, selectors);
      } catch { return; } // transient — keep polling
      if (!waiters.has(requestId)) { clearInterval(poll); return; }
      if (!snap) return;

      const candidate = (snap.text ?? '').trim();
      if (candidate && candidate !== baselineText) sawNewText = true;
      if (candidate !== lastText) {
        lastText = candidate;
        lastChange = Date.now();
      }
      const elapsed = Date.now() - startedAt;

      if (promptCore && (snap.lastUserMessage ?? '').includes(promptCore)) {
        sawSentEvidence = true;
      }

      // (b) Draft still in the composer — but only after repeated, consistent
      //     sightings with no busy signal and no submission evidence.
      if (!sawNewText && !sawSentEvidence && !snap.busy && elapsed >= 3000
          && promptCore && (snap.inputText ?? '').includes(promptCore)) {
        draftHits += 1;
        if (draftHits >= 2) {
          clearInterval(poll);
          settleWaiter(requestId, Object.assign(
            new Error(`${nameOf(providerId)} did not submit the prompt — it is still in the composer`),
            { delivered: false, provider: providerId },
          ));
          return;
        }
      } else {
        draftHits = 0;
      }

      // (a) New answer text arrived and finished settling → resolve.
      if (sawNewText && !snap.busy && lastText
          && Date.now() - lastChange >= RECOVERY_STABLE_MS) {
        clearInterval(poll);
        settleWaiter(requestId, null, lastText);
        return;
      }

      // Nothing at all happened → give up (the 10-minute waiter timeout
      // still backs everything up).
      if (elapsed > RECOVERY_GIVEUP_MS) {
        clearInterval(poll);
        giveUp(`Response never arrived after ${nameOf(providerId)} accepted the prompt`, true);
      }
    }, RECOVERY_POLL_MS);
    waiter.poll = poll;
  })().catch((error) => {
    giveUp(errText(error), true);
  });
}

// ---------------------------------------------------------------------------
// Conversations (history)
// ---------------------------------------------------------------------------

async function createConvo(fields) {
  const convos = await loadConvos();
  const convo = {
    id: uuid(),
    type: 'chat', // 'chat' | 'run'
    title: '',
    provider: null,
    preset: null,
    input: '',
    messages: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...fields,
  };
  convos.push(convo);
  await saveConvos(convos);
  return convo;
}

async function updateConvo(convoId, mutate) {
  const convos = await loadConvos();
  const convo = convos.find((c) => c.id === convoId);
  if (!convo) return null;
  mutate(convo);
  convo.updatedAt = Date.now();
  await saveConvos(convos);
  return convo;
}

async function deleteConvo(convoId) {
  const convos = await loadConvos();
  const next = convos.filter((c) => c.id !== convoId);
  await saveConvos(next);
  const stored = await chrome.storage.local.get('activeChat');
  const activeChat = stored.activeChat ?? {};
  for (const [pid, cid] of Object.entries(activeChat)) {
    if (cid === convoId) delete activeChat[pid];
  }
  await chrome.storage.local.set({ activeChat });
  return true;
}

function titleFrom(text) {
  const clean = String(text).replace(/\s+/g, ' ').trim();
  return clean.length > 70 ? `${clean.slice(0, 70)}…` : clean;
}

// ---------------------------------------------------------------------------
// Runs — chat, broadcast and workflow execution
// ---------------------------------------------------------------------------

function startKeepalive() {
  if (keepaliveTimer) return;
  // Any extension API call resets the MV3 idle timer; ping every 20s while a
  // run is active so long generations are not interrupted by worker idle kill.
  keepaliveTimer = setInterval(() => {
    try {
      chrome.runtime.getPlatformInfo(() => {});
    } catch { /* ignore */ }
  }, 20_000);
}

function stopKeepalive() {
  if (keepaliveTimer) clearInterval(keepaliveTimer);
  keepaliveTimer = null;
}

/**
 * Start a run. spec:
 *  {kind:'chat', provider, text}
 *  {kind:'broadcast', targets, text}
 *  {kind:'workflow', presetId?, custom?, input, targets?, roles?, rounds?}
 */
async function startRun(spec) {
  if (activeRun && activeRun.status === 'running') {
    throw new Error('A run is already in progress — stop it first.');
  }
  const runId = uuid();
  let run;

  if (spec.kind === 'chat') {
    const stored = await chrome.storage.local.get('activeChat');
    const activeChat = stored.activeChat ?? {};
    let convoId = activeChat[spec.provider];
    const convos = await loadConvos();
    if (!convoId || !convos.some((c) => c.id === convoId)) {
      const convo = await createConvo({ type: 'chat', provider: spec.provider, title: titleFrom(spec.text), input: spec.text });
      convoId = convo.id;
      activeChat[spec.provider] = convoId;
      await chrome.storage.local.set({ activeChat });
    } else {
      await updateConvo(convoId, (c) => {
        if (!c.title) c.title = titleFrom(spec.text);
        if (!c.input) c.input = spec.text;
      });
    }
    await updateConvo(convoId, (c) => {
      c.messages.push({ role: 'user', provider: spec.provider, text: spec.text, ts: Date.now() });
    });
    run = {
      id: runId, kind: 'chat', name: 'Chat', input: spec.text, convoId,
      steps: [{ id: 's1', label: 'Ask', provider: spec.provider, status: 'pending', output: '' }],
      status: 'running', startedAt: Date.now(),
    };
  } else if (spec.kind === 'broadcast') {
    const targets = spec.targets.filter((t) => PROVIDER_BY_ID[t]);
    if (!targets.length) throw new Error('Select at least one provider');
    const convo = await createConvo({
      type: 'run', preset: 'free', title: titleFrom(spec.text), input: spec.text,
      messages: [{ role: 'user', text: spec.text, ts: Date.now() }],
    });
    run = {
      id: runId, kind: 'broadcast', name: 'Broadcast', input: spec.text, convoId: convo.id,
      steps: targets.map((provider, i) => ({ id: `p${i + 1}`, label: 'Broadcast', provider, status: 'pending', output: '' })),
      parallel: true, status: 'running', startedAt: Date.now(),
    };
  } else {
    // workflow
    let built;
    if (spec.presetId) {
      built = buildPresetRun(spec.presetId, {
        input: spec.input,
        targets: spec.targets,
        roles: spec.roles,
        rounds: spec.rounds,
      });
    } else if (spec.custom) {
      const custom = normalizeCustomWorkflow(spec.custom);
      built = { presetId: 'custom', name: custom.name, input: spec.input, steps: custom.steps };
    } else {
      throw new Error('No workflow specified');
    }
    const convo = await createConvo({
      type: 'run', preset: built.presetId, title: titleFrom(built.input), input: built.input,
      messages: [{ role: 'user', text: built.input, ts: Date.now() }],
    });
    run = {
      id: runId, kind: 'workflow', presetId: built.presetId, name: built.name,
      input: built.input, convoId: convo.id,
      steps: built.steps.map((s) => ({ id: s.id, label: s.label, provider: s.provider, status: 'pending', output: '' })),
      spec, status: 'running', startedAt: Date.now(),
    };
  }

  await persistRun(run);
  startKeepalive();
  runChain = runChain.then(() => executeRun(run)).catch((e) => console.error('run failed', e));
  return run;
}

async function executeRun(run) {
  try {
    if (run.parallel) {
      await Promise.all(run.steps.map((step) => executeStep(run, step)));
    } else {
      for (const step of run.steps) {
        if (run.status === 'cancelled') break;
        await executeStep(run, step);
      }
    }
    const failed = run.steps.filter((s) => s.status === 'failed').length;
    if (run.status !== 'cancelled') {
      run.status = failed === 0 ? 'done' : failed === run.steps.length ? 'failed' : 'partial';
    }
  } catch (error) {
    console.error('executeRun error', error);
    if (run.status === 'running') run.status = 'failed';
    run.error = errText(error);
  } finally {
    run.finishedAt = Date.now();
    await persistRun(run);
    builtRuns.delete(run.id);
    if (!activeRun || activeRun.status !== 'running') stopKeepalive();
    if (run.convoId) {
      await updateConvo(run.convoId, (c) => {
        c.status = run.status;
        c.runId = run.id;
      });
    }
  }
}

/** Build the render context for a step from already-completed outputs. */
function buildCtx(run, step, stepDef) {
  const outputs = {};
  const order = [];
  for (const s of run.steps) {
    if (s.status === 'done') {
      outputs[s.id] = s.output;
      order.push(s.id);
    }
  }
  const names = Object.fromEntries(PROVIDERS.map((p) => [p.id, p.name]));
  const ctx = { input: run.input, outputs, order, names, name: names[step.provider] ?? step.provider };
  if (stepDef?.vars) Object.assign(ctx, stepDef.vars(ctx));
  return ctx;
}

async function executeStep(run, step) {
  if (run.status === 'cancelled') return;
  let template;
  if (run.kind === 'chat' || run.kind === 'broadcast') {
    template = '{{input}}';
  } else {
    const def = findStepDef(run, step.id);
    template = def?.tpl ?? '{{input}}';
  }

  step.status = 'running';
  step.startedAt = Date.now();
  await persistRun(run);

  const attempts = settings.autoRetry ? 2 : 1;
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (run.status === 'cancelled') {
      step.status = 'cancelled';
      return;
    }
    try {
      const ctx = buildCtx(run, step, findStepDef(run, step.id));
      const text = renderTemplate(template, ctx);
      const response = await sendAndWait(step.provider, text, {
        runId: run.id, stepId: step.id, serial: !run.parallel, timeoutMs: RESPONSE_TIMEOUT_MS, attempt,
      });
      if (isErrorPayload(response)) throw Object.assign(new Error(decodeProviderError(response, nameOf)), { delivered: true });
      step.output = String(response);
      step.status = 'done';
      step.finishedAt = Date.now();
      await persistRun(run);
      if (run.convoId) {
        await updateConvo(run.convoId, (c) => {
          c.messages.push({
            role: 'assistant', provider: step.provider, label: step.label, text: step.output, ts: Date.now(),
          });
        });
      }
      return;
    } catch (error) {
      lastError = error;
      const delivered = Boolean(error.delivered);
      const retryable = !delivered && attempt < attempts && run.status !== 'cancelled';
      if (retryable) {
        step.status = 'retrying';
        await persistRun(run);
        await delay(1500);
        continue;
      }
      break;
    }
  }
  step.status = run.status === 'cancelled' ? 'cancelled' : 'failed';
  step.error = run.status === 'cancelled' ? undefined : errText(lastError);
  step.finishedAt = Date.now();
  await persistRun(run);
  // Keep partial answers: a stopped step with rendered output still goes
  // into history (a cancel used to discard the response entirely).
  if (run.convoId && (step.status === 'failed' || (step.status === 'cancelled' && step.output))) {
    await updateConvo(run.convoId, (c) => {
      c.messages.push({
        role: step.status === 'failed' ? 'error' : 'assistant',
        provider: step.provider, label: step.label,
        text: step.status === 'failed' ? step.error : step.output,
        ts: Date.now(),
      });
    });
  }
}

/** Built step definitions per run — kept OUT of run.spec so persisted runs
 *  never contain functions (chrome.storage cannot serialize them). */
const builtRuns = new Map();

function buildRunSteps(run) {
  if (run.kind !== 'workflow' || !run.spec) return null;
  const cached = builtRuns.get(run.id);
  if (cached) return cached;
  let built = null;
  try {
    const s = run.spec;
    if (s.presetId) {
      built = buildPresetRun(s.presetId, {
        input: s.input, targets: s.targets, roles: s.roles, rounds: s.rounds,
      });
    } else if (s.custom) {
      const custom = normalizeCustomWorkflow(s.custom);
      built = { steps: custom.steps };
    }
  } catch (e) {
    console.error('buildRunSteps', e);
  }
  if (built) builtRuns.set(run.id, built);
  return built;
}

/** Locate the original step definition for template rendering. */
function findStepDef(run, stepId) {
  const built = buildRunSteps(run);
  if (!built) return null;
  return built.steps.find((st) => st.id === stepId) ?? null;
}

async function stopRun() {
  const run = activeRun;
  if (!run || run.status !== 'running') return false;
  run.status = 'cancelled';
  // Fail pending waiters first so executeStep unwinds quickly — but keep
  // whatever the provider has already rendered: a stop used to throw the
  // partial answer away with the waiter.
  for (const [requestId, waiter] of [...waiters]) {
    if (waiter.runId === run.id) {
      if (waiter.delivered && waiter.stepId) {
        const step = run.steps.find((s) => s.id === waiter.stepId);
        if (step && !step.output) {
          try {
            const selectors = PROVIDER_BY_ID[waiter.providerId]?.selectors;
            const snap = selectors ? await readProviderDom(waiter.tabId, selectors) : null;
            const partial = String(snap?.text ?? '').trim();
            if (partial) step.output = partial;
          } catch { /* best effort */ }
        }
      }
      settleWaiter(requestId, Object.assign(new Error('Cancelled'), { cancelled: true }));
      void stopProvider(waiter.providerId, run.id);
    }
  }
  for (const step of run.steps) {
    if (step.status === 'pending' || step.status === 'running' || step.status === 'retrying') step.status = 'cancelled';
  }
  await persistRun(run);
  return true;
}

async function resumeRun() {
  const run = activeRun;
  if (!run || (run.status !== 'interrupted' && run.status !== 'partial' && run.status !== 'failed')) {
    throw new Error('Nothing to resume');
  }
  for (const step of run.steps) {
    if (step.status === 'failed' || step.status === 'interrupted' || step.status === 'cancelled') {
      step.status = 'pending';
      step.error = undefined;
    }
  }
  run.status = 'running';
  run.resumedAt = Date.now();
  await persistRun(run);
  startKeepalive();
  runChain = runChain.then(() => executeRun(run)).catch((e) => console.error('resume failed', e));
  return run;
}

// ---------------------------------------------------------------------------
// Provider actions
// ---------------------------------------------------------------------------

async function openProvider(providerId) {
  const provider = PROVIDER_BY_ID[providerId];
  if (!provider) throw new Error('Unknown provider');
  const current = connections[providerId];
  if (current.tabId) {
    try {
      const tab = await chrome.tabs.update(current.tabId, { active: true });
      if (tab?.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
      await probeConnection(providerId, current.tabId);
      return;
    } catch {
      connections[providerId] = { status: 'no-tab' };
    }
  }
  await ensureTab(providerId);
}

async function newProviderChat(providerId) {
  const provider = PROVIDER_BY_ID[providerId];
  if (!provider) throw new Error('Unknown provider');
  const stored = await chrome.storage.local.get('activeChat');
  const activeChat = stored.activeChat ?? {};
  delete activeChat[providerId];
  await chrome.storage.local.set({ activeChat });
  const tabId = await ensureTab(providerId);
  await chrome.tabs.update(tabId, { url: provider.newChat });
  connections[providerId] = { status: 'loading', tabId };
  broadcast({ t: 'conn', connections });
}

// ---------------------------------------------------------------------------
// Message routing
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Route by shape, NOT by sender.tab: an extension page opened as a full
  // tab also has sender.tab set, and must not be treated as a content
  // script — that path never responds, which surfaces in the full-tab UI
  // as "The message port closed before a response was received". UI
  // requests always carry `t`; content-script events carry `action`.
  if (message && typeof message === 'object' && 't' in message) {
    handleUiMessage(message, sender)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((error) => sendResponse({ ok: false, error: errText(error) }));
    return true; // async
  }
  if (sender && sender.tab) {
    handleContentMessage(message, sender).catch(() => {});
  }
  return false;
});

function handleContentMessage(message, sender) {
  switch (message.action) {
    case 'RESPONSE_DONE': {
      const waiter = waiters.get(message.requestId);
      if (!waiter) return Promise.resolve();
      if (isErrorPayload(message.payload)) {
        // The content script gave up waiting for send confirmation
        // (error.send_unconfirmed). The prompt may still have been
        // submitted — the answer could be streaming right now — or it may
        // never have left the composer. Watch the page and decide instead
        // of failing blind.
        if (String(message.payload).includes('send_unconfirmed')
            && waiter.delivered && waiter.promptText) {
          startSendRecovery(
            waiter,
            sender && sender.tab ? sender.tab.id : waiter.tabId,
          );
          return Promise.resolve();
        }
        settleWaiter(message.requestId, Object.assign(
          new Error(decodeProviderError(message.payload, nameOf)),
          { delivered: waiter.delivered, provider: waiter.providerId },
        ));
      } else {
        settleWaiter(message.requestId, null, String(message.payload ?? ''));
      }
      return Promise.resolve();
    }
    case 'RESPONSE_CHUNK': {
      const waiter = waiters.get(message.requestId);
      if (!waiter) return Promise.resolve();
      broadcast({
        t: 'chunk', runId: message.workflowId, requestId: message.requestId,
        provider: message.provider, stepId: waiter.stepId, text: String(message.payload ?? ''),
      });
      return Promise.resolve();
    }
    case 'STATUS_REPORT': {
      const providerId = message.provider;
      if (!connections[providerId] || !sender.tab) return Promise.resolve();
      const loggedIn = message.payload?.loggedIn;
      const current = connections[providerId];
      if (current.tabId !== undefined && current.tabId !== sender.tab.id) return Promise.resolve();
      let status = current.status;
      if (loggedIn === true) status = 'ready';
      else if (loggedIn === false) status = 'login';
      else if (status === 'no-tab' || status === 'loading' || status === 'error') status = 'unknown';
      const next = { ...current, tabId: sender.tab.id, loggedIn, status };
      if (JSON.stringify(next) !== JSON.stringify(current)) {
        connections[providerId] = next;
        broadcast({ t: 'conn', connections });
      }
      return Promise.resolve();
    }
    default:
      return Promise.resolve();
  }
}

/** Full UI state snapshot (used by 'state' requests and the port hello). */
async function buildState() {
  return {
    connections,
    settings,
    run: activeRun,
    providers: PROVIDERS.map((p) => ({ id: p.id, name: p.name, color: p.color, home: p.home })),
    presets: Object.values(PRESETS).map((p) => ({
      id: p.id, name: p.name, icon: p.icon, description: p.description,
      roles: p.roles ?? null, configurable: p.configurable ?? null, needsTargets: Boolean(p.needsTargets),
    })),
    defaults: DEFAULT_ROLES,
    customWorkflows: (await chrome.storage.local.get('customWorkflows')).customWorkflows ?? [],
  };
}

async function handleUiMessage(message) {
  await initialized;
  switch (message.t) {
    case 'state':
      return buildState();

    case 'send': {
      if (!message.text || !String(message.text).trim()) throw new Error('Empty prompt');
      if (!settings.enabled[message.provider]) throw new Error(`${nameOf(message.provider)} is disabled in settings`);
      const run = await startRun({ kind: 'chat', provider: message.provider, text: String(message.text) });
      return { run };
    }

    case 'broadcast': {
      const targets = (message.targets ?? []).filter((t) => settings.enabled[t]);
      if (!String(message.text ?? '').trim()) throw new Error('Empty prompt');
      const run = await startRun({ kind: 'broadcast', targets, text: String(message.text) });
      return { run };
    }

    case 'run': {
      if (!String(message.input ?? '').trim()) throw new Error('Empty input');
      const run = await startRun({
        kind: 'workflow',
        presetId: message.presetId,
        custom: message.custom,
        input: String(message.input),
        targets: message.targets,
        roles: message.roles,
        rounds: message.rounds,
      });
      return { run };
    }

    case 'stop':
      return { stopped: await stopRun() };

    case 'resume':
      return { run: await resumeRun() };

    case 'open':
      await openProvider(message.provider);
      return {};

    case 'newChat':
      await newProviderChat(message.provider);
      return {};

    case 'search': {
      const results = await searchHistory(message.q ?? '', message);
      return { results };
    }

    case 'convos': {
      const convos = await loadConvos();
      return {
        convos: convos
          .map((c) => ({
            id: c.id, type: c.type, title: c.title, provider: c.provider, preset: c.preset,
            status: c.status, updatedAt: c.updatedAt, createdAt: c.createdAt,
            messageCount: c.messages?.length ?? 0,
          }))
          .sort((a, b) => b.updatedAt - a.updatedAt),
      };
    }

    case 'convo': {
      const convos = await loadConvos();
      const convo = convos.find((c) => c.id === message.id);
      if (!convo) throw new Error('Conversation not found');
      return { convo };
    }

    case 'activeConvo': {
      const stored = await chrome.storage.local.get('activeChat');
      const convoId = (stored.activeChat ?? {})[message.provider];
      if (!convoId) return { convo: null };
      const convos = await loadConvos();
      return { convo: convos.find((c) => c.id === convoId) ?? null };
    }

    case 'deleteConvo':
      await deleteConvo(message.id);
      return {};

    case 'setSettings': {
      const next = await saveSettings(message.patch ?? {});
      broadcast({ t: 'settings', settings: next });
      return { settings: next };
    }

    case 'export': {
      const convos = await loadConvos();
      const customWorkflows = (await chrome.storage.local.get('customWorkflows')).customWorkflows ?? [];
      return { data: { version: 1, exportedAt: Date.now(), settings, convos, customWorkflows } };
    }

    case 'import': {
      const data = message.data ?? {};
      if (!Array.isArray(data.convos)) throw new Error('Invalid import file');
      await saveConvos(data.convos);
      if (Array.isArray(data.customWorkflows)) {
        await chrome.storage.local.set({ customWorkflows: data.customWorkflows });
      }
      if (data.settings) await saveSettings(data.settings);
      return { imported: data.convos.length };
    }

    case 'saveCustomWorkflow': {
      const custom = normalizeCustomWorkflow(message.workflow);
      const stored = await chrome.storage.local.get('customWorkflows');
      const list = stored.customWorkflows ?? [];
      const id = message.workflow.id ?? uuid();
      const idx = list.findIndex((w) => w.id === id);
      const record = { ...custom, id, updatedAt: Date.now() };
      if (idx >= 0) list[idx] = record;
      else list.push(record);
      await chrome.storage.local.set({ customWorkflows: list });
      return { workflow: record };
    }

    case 'deleteCustomWorkflow': {
      const stored = await chrome.storage.local.get('customWorkflows');
      const list = (stored.customWorkflows ?? []).filter((w) => w.id !== message.id);
      await chrome.storage.local.set({ customWorkflows: list });
      return {};
    }

    case 'clearHistory':
      await saveConvos([]);
      await chrome.storage.local.set({ activeChat: {} });
      return {};

    default:
      throw new Error(`Unknown message: ${message.t}`);
  }
}

// ---------------------------------------------------------------------------
// UI ports — live state pushes
// ---------------------------------------------------------------------------

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== UI_PORT) return;
  uiPorts.add(port);
  port.onDisconnect.addListener(() => uiPorts.delete(port));
  port.onMessage.addListener(() => {});
  void (async () => {
    try {
      const state = await buildState();
      const convos = await loadConvos();
      port.postMessage({
        t: 'hello',
        ...state,
        recent: convos
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .slice(0, 30)
          .map((c) => ({
            id: c.id, type: c.type, title: c.title, provider: c.provider, preset: c.preset,
            status: c.status, updatedAt: c.updatedAt, messageCount: c.messages?.length ?? 0,
          })),
      });
    } catch { /* port closed */ }
  })();
});

// ---------------------------------------------------------------------------
// Tab tracking
// ---------------------------------------------------------------------------

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const owner = PROVIDERS.find((p) => connections[p.id].tabId === tabId);
  if (changeInfo.status === 'loading' && owner) {
    connections[owner.id] = { status: 'loading', tabId };
    broadcast({ t: 'conn', connections });
    // A navigation used to mean instant death for every waiter ("X tab
    // reload"). Now: prompts that never left get a retryable failure, and
    // prompts already on the page are recovered by reading the response out
    // of the DOM after the new document loads.
    for (const waiter of [...waiters.values()]) {
      if (waiter.providerId !== owner.id || waiter.recoveryStarted) continue;
      if (!waiter.delivered) {
        settleWaiter(waiter.requestId, Object.assign(new Error(`${nameOf(waiter.providerId)} tab reloaded`), {
          delivered: false, provider: waiter.providerId,
        }));
      } else {
        startNavigationRecovery(waiter, tabId);
      }
    }
  }
  const provider = providerForUrl(changeInfo.url ?? tab.url);
  if (provider && changeInfo.status === 'complete') {
    const current = connections[provider.id];
    if (current.tabId === tabId || current.tabId === undefined) {
      connections[provider.id] = { ...current, tabId, status: 'unknown' };
      broadcast({ t: 'conn', connections });
      void probeConnection(provider.id, tabId);
    }
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  let changed = false;
  for (const p of PROVIDERS) {
    if (connections[p.id].tabId === tabId) {
      connections[p.id] = { status: 'no-tab' };
      changed = true;
    }
  }
  if (changed) broadcast({ t: 'conn', connections });
  for (const waiter of [...waiters.values()]) {
    if (waiter.tabId === tabId) {
      settleWaiter(waiter.requestId, Object.assign(new Error(`${nameOf(waiter.providerId)} tab closed`), {
        delivered: true, provider: waiter.providerId,
      }));
    }
  }
});

// ---------------------------------------------------------------------------
// Toolbar action — side panel or dashboard tab (user's choice)
// ---------------------------------------------------------------------------

chrome.action.onClicked.addListener(async (tab) => {
  try {
    await initialized;
    if (settings.actionBehavior === 'tab') {
      await chrome.tabs.create({ url: chrome.runtime.getURL('ui/app.html?view=dashboard') });
      return;
    }
    if (tab?.id !== undefined) {
      await chrome.sidePanel.open({ tabId: tab.id });
    } else {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    }
  } catch (error) {
    console.warn('sidePanel.open failed, falling back', error);
    try {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    } catch { /* ignore */ }
  }
});

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

chrome.runtime.onInstalled.addListener(() => {
  void refreshConnections();
});

chrome.runtime.onStartup.addListener(() => {
  void refreshConnections();
});

// First SW start of the session: load settings, detect interrupted runs,
// scan open provider tabs.
initialized = (async () => {
  await loadSettings();
  await loadActiveRun();
  await refreshConnections();
})().catch((error) => {
  console.error('background init failed', error);
});
