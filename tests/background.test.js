// End-to-end smoke test for the background service worker with a mocked
// `chrome.*` API: opens a provider tab, delivers a prompt, streams chunks,
// collects the final answer and persists the conversation.
import test from 'node:test';
import assert from 'node:assert/strict';

// --- chrome mock -------------------------------------------------------------

const listeners = {
  onMessage: [],
  onConnect: [],
  onInstalled: [],
  onStartup: [],
  tabsUpdated: [],
  tabsRemoved: [],
  actionClicked: [],
};

const sentToTabs = []; // {tabId, message}
const stored = new Map();

const fakeTabs = [
  { id: 7, url: 'https://chatgpt.com/c/abc', status: 'complete', windowId: 1, lastAccessed: Date.now() },
];

function makeTabState() {
  return [...fakeTabs];
}

const chromeMock = {
  runtime: {
    id: 'unifi-test',
    onMessage: { addListener: (fn) => listeners.onMessage.push(fn) },
    onConnect: { addListener: (fn) => listeners.onConnect.push(fn) },
    onInstalled: { addListener: (fn) => listeners.onInstalled.push(fn) },
    onStartup: { addListener: (fn) => listeners.onStartup.push(fn) },
    sendMessage: () => Promise.resolve(),
    getURL: (p) => `chrome-extension://unifi-test/${p}`,
    getPlatformInfo: (cb) => cb && cb({ os: 'linux' }),
  },
  action: {
    onClicked: { addListener: (fn) => listeners.actionClicked.push(fn) },
  },
  tabs: {
    query: () => Promise.resolve(makeTabState()),
    get: (id) => {
      const tab = fakeTabs.find((t) => t.id === id);
      return tab ? Promise.resolve({ ...tab }) : Promise.reject(new Error('no tab'));
    },
    sendMessage: (tabId, message) => {
      sentToTabs.push({ tabId, message });
      if (message.action === 'CHECK_STATUS') return Promise.resolve({ ok: true });
      if (message.action === 'SEND_MESSAGE') return Promise.resolve({ ok: true });
      if (message.action === 'STOP_GENERATION') return Promise.resolve({ ok: true });
      return Promise.resolve({ ok: true });
    },
    create: (props) => {
      const tab = { id: 99, url: props.url, status: 'complete', windowId: 1, lastAccessed: Date.now() };
      fakeTabs.push(tab);
      return Promise.resolve({ ...tab });
    },
    update: (id, props) => {
      const tab = fakeTabs.find((t) => t.id === id);
      if (!tab) return Promise.reject(new Error('no tab'));
      Object.assign(tab, props);
      return Promise.resolve({ ...tab });
    },
    onUpdated: { addListener: (fn) => listeners.tabsUpdated.push(fn) },
    onRemoved: { addListener: (fn) => listeners.tabsRemoved.push(fn) },
  },
  windows: {
    update: () => Promise.resolve({}),
  },
  scripting: {
    executeScript: () => Promise.resolve([{ frameId: 0, documentId: 'doc1', result: undefined }]),
  },
  sidePanel: {
    open: () => Promise.resolve(),
    setPanelBehavior: () => Promise.resolve(),
  },
  storage: {
    local: {
      get: (key) => {
        if (typeof key === 'string') return Promise.resolve({ [key]: stored.get(key) });
        if (Array.isArray(key)) {
          const out = {};
          for (const k of key) out[k] = stored.get(k);
          return Promise.resolve(out);
        }
        return Promise.resolve(Object.fromEntries(stored));
      },
      set: (obj) => {
        for (const [k, v] of Object.entries(obj)) stored.set(k, structuredClone(v));
        return Promise.resolve();
      },
      remove: (key) => {
        stored.delete(key);
        return Promise.resolve();
      },
    },
    session: {
      get: () => Promise.resolve({}),
      set: () => Promise.resolve(),
      remove: () => Promise.resolve(),
    },
  },
};

globalThis.chrome = chromeMock;

// --- helpers -----------------------------------------------------------------

function uiRequest(message) {
  return new Promise((resolve, reject) => {
    const handler = listeners.onMessage[0];
    const result = handler(message, { sender: undefined }, (response) => {
      if (response && response.ok === true) resolve(response);
      else reject(new Error(response?.error ?? 'failed'));
    });
    if (result !== true) reject(new Error('listener did not go async'));
  });
}

function contentEvent(message, tabId = 7) {
  const handler = listeners.onMessage[0];
  handler(message, {
    tab: { id: tabId, url: 'https://chatgpt.com/c/abc', status: 'complete' },
    frameId: 0,
  }, () => {});
}

async function waitFor(predicate, timeoutMs = 4000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
}

// --- tests -------------------------------------------------------------------

test('background: full send → stream → collect → persist cycle', { timeout: 10000 }, async () => {
  await import('../background.js');

  // Give the module's init promise a moment to settle.
  assert.ok(await waitFor(() => listeners.onMessage.length > 0));

  // 1. State request returns provider metadata.
  const state = await uiRequest({ t: 'state' });
  assert.equal(state.ok, true);
  assert.ok(state.providers.some((p) => p.id === 'chatgpt'));
  assert.ok(state.presets.some((p) => p.id === 'debate'));
  assert.equal(state.connections.chatgpt.status !== 'no-tab', true);

  // 2. Send a chat prompt.
  const sendRes = await uiRequest({ t: 'send', provider: 'chatgpt', text: 'Hello unifi' });
  const run = sendRes.run;
  assert.equal(run.kind, 'chat');
  assert.equal(run.status, 'running');

  // 3. Background delivered SEND_MESSAGE to the provider tab.
  assert.ok(await waitFor(() => sentToTabs.some((s) => s.message.action === 'SEND_MESSAGE')));
  const sendMsg = sentToTabs.find((s) => s.message.action === 'SEND_MESSAGE').message;
  assert.equal(sendMsg.provider, 'chatgpt');
  assert.equal(sendMsg.payload.text, 'Hello unifi');
  assert.equal(sendMsg.workflowId, run.id);

  // 4. Stream a chunk, then finish.
  contentEvent({
    action: 'RESPONSE_CHUNK',
    provider: 'chatgpt',
    requestId: sendMsg.requestId,
    workflowId: run.id,
    payload: 'Hello',
  });
  contentEvent({
    action: 'RESPONSE_DONE',
    provider: 'chatgpt',
    requestId: sendMsg.requestId,
    workflowId: run.id,
    payload: 'Hello! How can I help?',
  });

  assert.ok(await waitFor(() => {
    const active = stored.get('activeRun');
    return active && active.status === 'done';
  }), 'run should finish');

  const finished = stored.get('activeRun');
  assert.equal(finished.steps[0].status, 'done');
  assert.equal(finished.steps[0].output, 'Hello! How can I help?');

  // 5. Conversation persisted with both messages.
  const convos = stored.get('convos') ?? [];
  assert.equal(convos.length, 1);
  assert.equal(convos[0].messages.length, 2);
  assert.equal(convos[0].messages[0].text, 'Hello unifi');
  assert.equal(convos[0].messages[1].text, 'Hello! How can I help?');
  assert.equal(convos[0].title, 'Hello unifi');

  // 6. Search finds the conversation.
  const search = await uiRequest({ t: 'search', q: 'unifi help' });
  assert.equal(search.results.length, 1);
  assert.equal(search.results[0].id, convos[0].id);

  // 7. STATUS_REPORT updates the connection to ready.
  contentEvent({ action: 'STATUS_REPORT', provider: 'chatgpt', payload: { loggedIn: true } });
  const after = await uiRequest({ t: 'state' });
  assert.equal(after.connections.chatgpt.status, 'ready');
  assert.equal(after.connections.chatgpt.loggedIn, true);
});

test('background: error payload fails the step with a readable message', { timeout: 10000 }, async () => {
  const sendRes = await uiRequest({ t: 'send', provider: 'chatgpt', text: 'second prompt' });
  const run = sendRes.run;
  assert.ok(await waitFor(() => sentToTabs.some(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  )));
  const sendMsg = sentToTabs.find(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  ).message;

  contentEvent({
    action: 'RESPONSE_DONE',
    provider: 'chatgpt',
    requestId: sendMsg.requestId,
    workflowId: run.id,
    payload: '[Error: i18n:{"key":"error.not_ready","params":{"provider":"chatgpt"}}]',
  });

  assert.ok(await waitFor(() => {
    const active = stored.get('activeRun');
    return active && active.id === run.id && active.status === 'failed';
  }), 'run should fail');

  const failed = stored.get('activeRun');
  assert.equal(failed.steps[0].status, 'failed');
  assert.match(failed.steps[0].error, /not ready/i);

  // autoRetry is on but the failure was already delivered → no second send
  const sendsForRun = sentToTabs.filter(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  );
  assert.equal(sendsForRun.length, 1);
});

test('background: debate workflow chains four providers serially', { timeout: 15000 }, async () => {
  const res = await uiRequest({
    t: 'run',
    presetId: 'debate',
    input: 'Is cats > dogs?',
    roles: { pro: 'chatgpt', con: 'claude', judge: 'grok', summary: 'gemini' },
  });
  const run = res.run;
  assert.equal(run.steps.length, 4);

  const answers = ['PRO-ARGUMENT', 'CON-ARGUMENT', 'JUDGE-VERDICT', 'FINAL-SYNTHESIS'];

  for (let i = 0; i < 4; i += 1) {
    // Wait for this step's delivery.
    const ok = await waitFor(() => sentToTabs.some(
      (s) => s.message.action === 'SEND_MESSAGE'
        && s.message.workflowId === run.id
        && s.message.requestId.includes(`:${run.steps[i].id}:`),
    ));
    assert.ok(ok, `step ${i} should be delivered`);
    const sendMsg = sentToTabs.find(
      (s) => s.message.action === 'SEND_MESSAGE'
        && s.message.workflowId === run.id
        && s.message.requestId.includes(`:${run.steps[i].id}:`),
    ).message;

    // Later steps must embed earlier outputs (chain works).
    if (i === 1) {
      assert.ok(sendMsg.payload.text.includes('PRO-ARGUMENT'), 'con step sees pro output');
    }
    if (i === 3) {
      assert.ok(sendMsg.payload.text.includes('JUDGE-VERDICT'), 'summary step sees judge output');
      assert.ok(sendMsg.payload.text.includes('CON-ARGUMENT'), 'summary step sees con output');
    }

    contentEvent({
      action: 'RESPONSE_DONE',
      provider: sendMsg.provider,
      requestId: sendMsg.requestId,
      workflowId: run.id,
      payload: answers[i],
    });

    // Serial: the next step must not be delivered before this one finished.
    if (i < 3) {
      assert.ok(await waitFor(() => {
        const active = stored.get('activeRun');
        return active && active.steps[i].status === 'done';
      }), `step ${i} should complete`);
    }
  }

  assert.ok(await waitFor(() => {
    const active = stored.get('activeRun');
    return active && active.id === run.id && active.status === 'done';
  }), 'workflow should finish');

  const convos = stored.get('convos') ?? [];
  const runConvo = convos.find((c) => c.preset === 'debate');
  assert.ok(runConvo, 'debate conversation saved');
  const assistantMsgs = runConvo.messages.filter((m) => m.role === 'assistant');
  assert.equal(assistantMsgs.length, 4);
  assert.deepEqual(assistantMsgs.map((m) => m.text), answers);
  // Steps were routed to their assigned providers.
  const active = stored.get('activeRun');
  assert.deepEqual(active.steps.map((s) => s.provider), ['chatgpt', 'claude', 'grok', 'gemini']);
});

test('background: roundtable runs N×4 steps with table history (vars stay out of storage)', { timeout: 15000 }, async () => {
  const res = await uiRequest({
    t: 'run',
    presetId: 'roundtable',
    input: 'remote work',
    rounds: 1,
    roles: { first: 'claude', second: 'gemini', third: 'grok', fourth: 'chatgpt' },
  });
  const run = res.run;
  assert.equal(run.steps.length, 4); // 1 round × 4 speakers

  const speeches = ['SPEECH-ONE', 'SPEECH-TWO', 'SPEECH-THREE', 'SPEECH-FOUR'];
  for (let i = 0; i < 4; i += 1) {
    const ok = await waitFor(() => sentToTabs.some(
      (s) => s.message.action === 'SEND_MESSAGE'
        && s.message.workflowId === run.id
        && s.message.requestId.includes(`:${run.steps[i].id}:`),
    ));
    assert.ok(ok, `speaker ${i} delivered`);
    const sendMsg = sentToTabs.find(
      (s) => s.message.action === 'SEND_MESSAGE'
        && s.message.workflowId === run.id
        && s.message.requestId.includes(`:${run.steps[i].id}:`),
    ).message;
    if (i > 0) {
      // every later speaker sees the whole table so far
      for (let j = 0; j < i; j += 1) {
        assert.ok(sendMsg.payload.text.includes(speeches[j]), `speaker ${i} sees speech ${j}`);
      }
    }
    contentEvent({
      action: 'RESPONSE_DONE',
      provider: sendMsg.provider,
      requestId: sendMsg.requestId,
      workflowId: run.id,
      payload: speeches[i],
    });
  }

  assert.ok(await waitFor(() => {
    const active = stored.get('activeRun');
    return active && active.id === run.id && active.status === 'done';
  }), 'roundtable should finish');

  // Storage round-trip must not have contained functions (mock uses
  // structuredClone, which throws on functions — reaching 'done' proves it).
  const persisted = stored.get('activeRun');
  assert.equal(persisted.status, 'done');
  assert.equal(persisted.steps.every((s) => s.status === 'done'), true);
});
