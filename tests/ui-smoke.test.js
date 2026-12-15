// UI smoke test: boots the real app modules against a jsdom document and a
// mocked chrome API, then exercises navigation, rendering and requests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'ui', 'app.html'), 'utf8');

const dom = new JSDOM(html, { url: 'chrome-extension://unifi-test/ui/app.html' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.location = dom.window.location;
globalThis.confirm = () => true;

// --- chrome mock -------------------------------------------------------------

const statePayload = {
  ok: true,
  connections: {
    chatgpt: { status: 'ready', tabId: 7, loggedIn: true },
    claude: { status: 'login', tabId: 8, loggedIn: false },
    gemini: { status: 'no-tab' },
  },
  settings: { actionBehavior: 'panel', autoRetry: true, enabled: { chatgpt: true } },
  run: null,
  providers: [
    { id: 'chatgpt', name: 'ChatGPT', color: '#10a37f', home: 'https://chatgpt.com/' },
    { id: 'claude', name: 'Claude', color: '#d97706', home: 'https://claude.ai/' },
    { id: 'gemini', name: 'Gemini', color: '#4285f4', home: 'https://gemini.google.com/app' },
  ],
  presets: [
    { id: 'free', name: 'Broadcast', icon: '⚡', description: 'Send to all', roles: null, configurable: null, needsTargets: true },
    { id: 'debate', name: 'Debate', icon: '⚔️', description: 'Pro → Con → Judge → Summary', roles: ['pro', 'con', 'judge', 'summary'], configurable: null, needsTargets: false },
    { id: 'roundtable', name: 'Roundtable', icon: '🔄', description: 'N rounds', roles: ['first', 'second', 'third', 'fourth'], configurable: { rounds: { min: 1, max: 5, default: 3 } }, needsTargets: false },
  ],
  defaults: { debate: { pro: 'chatgpt', con: 'claude', judge: 'gemini', summary: 'chatgpt' } },
  customWorkflows: [{ id: 'w1', name: 'My chain', steps: [{ id: 's1', label: 'A', provider: 'chatgpt', tpl: '{{input}}' }] }],
};

const requests = [];
const portListeners = [];

function respond(message) {
  switch (message.t) {
    case 'state':
      return { ...statePayload };
    case 'convos':
      return {
        convos: [{
          id: 'c1', type: 'run', title: 'Rate limiter debate', preset: 'debate',
          updatedAt: Date.now(), messageCount: 6, status: 'done',
        }],
      };
    case 'convo':
      return {
        convo: {
          id: 'c1', type: 'run', preset: 'debate', provider: null,
          title: 'Rate limiter debate',
          messages: [
            { role: 'user', text: 'Is Go better than Rust?', ts: Date.now() },
            { role: 'assistant', provider: 'chatgpt', label: 'Supporting argument', text: 'Go is **great** for servers.', ts: Date.now() },
            { role: 'assistant', provider: 'claude', label: 'Opposing argument', text: 'Rust prevents bugs at compile time.', ts: Date.now() },
          ],
        },
      };
    case 'search':
      return {
        results: message.q.includes('rate')
          ? [{ id: 'c1', title: 'Rate limiter debate', type: 'run', preset: 'debate', provider: '', updatedAt: Date.now(), messageCount: 6, snippet: 'the rate limiter discussion' }]
          : [],
      };
    case 'activeConvo':
      return { convo: null };
    case 'send':
      return { run: { id: 'r1', kind: 'chat', status: 'running', steps: [{ id: 's1', provider: 'chatgpt', status: 'running', output: '' }] } };
    default:
      return { ok: true };
  }
}

globalThis.chrome = {
  runtime: {
    id: 'unifi-test',
    sendMessage: (message, cb) => {
      requests.push(message);
      // emulate async response
      setTimeout(() => cb({ ok: true, ...respond(message) }), 0);
    },
    connect: ({ name }) => ({
      name,
      onMessage: { addListener: (fn) => portListeners.push(fn) },
      onDisconnect: { addListener: () => {} },
      postMessage: () => {},
    }),
    getURL: (p) => `chrome-extension://unifi-test/${p}`,
    lastError: null,
  },
  tabs: {
    create: () => Promise.resolve({ id: 1 }),
    query: () => Promise.resolve([{ id: 3, url: 'chrome-extension://unifi-test/ui/app.html' }]),
  },
  sidePanel: {
    open: () => Promise.resolve(),
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(selector, timeoutMs = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const el = document.querySelector(selector);
    if (el) return el;
    await sleep(15);
  }
  throw new Error(`timeout waiting for ${selector}`);
}

// --- tests -------------------------------------------------------------------

test('ui: boots chat view with provider chips and composer', { timeout: 10000 }, async () => {
  await import('../ui/app.js');

  const input = await waitFor('#chat-input');
  assert.ok(input, 'composer renders');

  const chips = await waitFor('#chat-targets .chip');
  assert.ok(chips, 'provider chips render');
  assert.equal(document.querySelectorAll('#chat-targets .chip').length, 3);
  // first ready provider preselected
  assert.ok(document.querySelector('#chat-targets .chip.sel'));
  assert.equal(document.querySelector('#chat-targets .chip.sel').dataset.provider, 'chatgpt');

  // rail shows provider states
  assert.equal(document.querySelectorAll('.rail-provider').length, 3);
  assert.match(document.querySelector('.rail-provider .rp-state').textContent, /ready|log in|closed/);
});

test('ui: port hello updates live state without breaking the view', { timeout: 5000 }, async () => {
  portListeners.forEach((fn) => fn({
    t: 'hello',
    connections: { ...statePayload.connections, gemini: { status: 'ready', tabId: 9, loggedIn: true } },
    settings: statePayload.settings,
    run: null,
    providers: statePayload.providers,
    presets: statePayload.presets,
    defaults: statePayload.defaults,
    customWorkflows: statePayload.customWorkflows,
    recent: [],
  }));
  await sleep(30);
  assert.ok(document.querySelector('#chat-input'), 'chat view still mounted');
});

test('ui: history view searches and opens a transcript', { timeout: 10000 }, async () => {
  document.querySelector('#bottombar .nav-btn[data-view="history"]').click();

  const search = await waitFor('#hist-q');
  assert.ok(search, 'search box renders');

  // recent list (empty query) shows the conversation
  await waitFor('.hist-item');
  assert.match(document.querySelector('.hist-title').textContent, /Rate limiter/);

  // typed search hits the search endpoint
  search.value = 'rate limiter';
  search.dispatchEvent(new window.Event('input'));
  await sleep(300); // debounce 180ms + async
  assert.ok(requests.some((r) => r.t === 'search' && r.q === 'rate limiter'));

  // open the detail view
  document.querySelector('.hist-item').click();
  await waitFor('.detail-head');
  const transcript = document.querySelector('.detail-body').textContent;
  assert.match(transcript, /Is Go better than Rust/);
  assert.match(transcript, /Go is/);
  // markdown rendered (strong tag present)
  assert.ok(document.querySelector('.detail-body strong, .detail-body b'));
});

test('ui: workflows view renders presets, roles and custom list', { timeout: 10000 }, async () => {
  document.querySelector('#bottombar .nav-btn[data-view="workflows"]').click();

  await waitFor('#wf-input');
  assert.equal(document.querySelectorAll('.wf-card').length, 2); // debate + roundtable (free excluded)
  assert.ok(document.querySelector('.wf-card[data-preset="debate"] select[data-role="pro"]'));
  assert.ok(document.querySelector('#wf-rounds'), 'roundtable rounds input');
  assert.match(document.querySelector('.wf-custom-list').textContent, /My chain/);

  // run without input warns (toast) and does not fire a request
  const before = requests.filter((r) => r.t === 'run').length;
  document.querySelector('.wf-card[data-preset="debate"] .wf-run').click();
  await sleep(30);
  assert.equal(requests.filter((r) => r.t === 'run').length, before);

  // with input it starts the workflow
  document.querySelector('#wf-input').value = 'Design a rate limiter';
  document.querySelector('.wf-card[data-preset="debate"] .wf-run').click();
  await sleep(50);
  const runReq = requests.find((r) => r.t === 'run');
  assert.ok(runReq, 'run request sent');
  assert.equal(runReq.presetId, 'debate');
  assert.equal(runReq.input, 'Design a rate limiter');
  assert.ok(runReq.roles.pro);
});

test('ui: settings view wires behavior switch and provider toggles', { timeout: 10000 }, async () => {
  document.querySelector('#bottombar .nav-btn[data-view="settings"]').click();

  await waitFor('.set-wrap');
  assert.ok(document.querySelector('input[name="behavior"][value="tab"]'));
  assert.equal(document.querySelectorAll('input[data-provider]').length, 3);

  const tabRadio = document.querySelector('input[name="behavior"][value="tab"]');
  tabRadio.checked = true;
  tabRadio.dispatchEvent(new window.Event('change'));
  await sleep(30);
  const setReq = requests.find((r) => r.t === 'setSettings' && r.patch?.actionBehavior === 'tab');
  assert.ok(setReq, 'settings patch sent');
});
