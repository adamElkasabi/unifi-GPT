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
// Scripted SEND_MESSAGE acks: each entry overrides the default {ok:true}
// once (shift), letting tests simulate rejections such as the raw
// i18n error.response_in_progress the content script can throw.
const sendAckQueue = [];
const stored = new Map();

const fakeTabs = [
  { id: 7, url: 'https://chatgpt.com/c/abc', status: 'complete', windowId: 1, lastAccessed: Date.now() },
];

function makeTabState() {
  return [...fakeTabs];
}

// DOM snapshot returned to injected readProviderDom() calls — tests mutate
// this to simulate what the provider page looks like over time.
let domState = { busy: false, text: '', inputText: '', loggedOut: false, hasComposer: true };
let tabSeq = 100;
const createdTabIds = [];
const reloadedTabIds = [];
const groupedTabIds = [];
const groupUpdates = [];
let groupSeq = 0;

function fireTabEvent(tabId, changeInfo) {
  const tab = fakeTabs.find((t) => t.id === tabId);
  for (const fn of listeners.tabsUpdated) fn(tabId, changeInfo, tab ? { ...tab } : { id: tabId });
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
      if (message.action === 'SEND_MESSAGE') {
        if (sendAckQueue.length) return Promise.resolve(sendAckQueue.shift());
        return Promise.resolve({ ok: true });
      }
      if (message.action === 'STOP_GENERATION') return Promise.resolve({ ok: true });
      return Promise.resolve({ ok: true });
    },
    create: (props) => {
      const tab = {
        id: ++tabSeq, url: props.url, status: 'loading', windowId: 1, lastAccessed: Date.now(),
      };
      fakeTabs.push(tab);
      createdTabIds.push(tab.id);
      // Emulate Chrome: the new tab fires "loading" (while our state update is
      // already committed) and then "complete" shortly after.
      setTimeout(() => {
        fireTabEvent(tab.id, { status: 'loading' });
        setTimeout(() => {
          tab.status = 'complete';
          fireTabEvent(tab.id, { status: 'complete' });
        }, 60);
      }, 0);
      return Promise.resolve({ ...tab });
    },
    reload: (id) => {
      const tab = fakeTabs.find((t) => t.id === id);
      if (!tab) return Promise.reject(new Error('no tab'));
      reloadedTabIds.push(id);
      tab.discarded = false;
      tab.status = 'loading';
      setTimeout(() => {
        tab.status = 'complete';
        fireTabEvent(id, { status: 'complete' });
      }, 80);
      return Promise.resolve({ ...tab });
    },
    update: (id, props) => {
      const tab = fakeTabs.find((t) => t.id === id);
      if (!tab) return Promise.reject(new Error('no tab'));
      Object.assign(tab, props);
      return Promise.resolve({ ...tab });
    },
    group: (opts = {}) => {
      const groupId = opts.groupId ?? ++groupSeq;
      for (const id of opts.tabIds ?? []) groupedTabIds.push(id);
      return Promise.resolve(groupId);
    },
    onUpdated: { addListener: (fn) => listeners.tabsUpdated.push(fn) },
    onRemoved: { addListener: (fn) => listeners.tabsRemoved.push(fn) },
  },
  tabGroups: {
    get: (id) => Promise.resolve({ id, title: '', color: 'grey', collapsed: false }),
    update: (id, props) => {
      groupUpdates.push({ id, ...props });
      return Promise.resolve({ id, ...props });
    },
  },
  windows: {
    update: () => Promise.resolve({}),
  },
  scripting: {
    executeScript: (opts = {}) => {
      if (Array.isArray(opts.files)) {
        // content-script injection
        return Promise.resolve([{ frameId: 0, documentId: 'doc1', result: undefined }]);
      }
      // readProviderDom()-style func call: hand back the current page state
      return Promise.resolve([{ frameId: 0, result: { ...domState } }]);
    },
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(predicate, timeoutMs = 4000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
}

// Never let a failed test strand a "running" run: its keepalive interval
// would keep the test process alive forever.
test.after(async () => {
  try {
    await uiRequest({ t: 'stop' });
  } catch { /* no active run */ }
});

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

test('regression: creating a provider tab mid-send no longer kills the request', { timeout: 15000 }, async () => {
  // Gemini has no tab yet in this scenario — ensureTab creates one, which
  // fires a "loading" event. Previously that event rejected the just-registered
  // waiter with "Gemini tab reloaded" before the prompt was ever delivered.
  const res = await uiRequest({ t: 'send', provider: 'gemini', text: 'hello gemini' });
  const run = res.run;

  const delivered = await waitFor(() => sentToTabs.some(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  ));
  assert.ok(delivered, 'prompt should be delivered to the freshly created tab');
  await sleep(80); // allow the ack to mark the waiter delivered

  // Newly created provider tabs must land in a collapsed group.
  const createdGemini = createdTabIds[createdTabIds.length - 1];
  assert.ok(await waitFor(() => groupedTabIds.includes(createdGemini)),
    'new provider tab should join the Unifi GPT group');
  assert.ok(groupUpdates.some((u) => u.collapsed === true),
    'provider group should be collapsed');

  // The run must still be alive (no "tab reloaded" failure).
  let active = stored.get('activeRun');
  assert.equal(active.status, 'running', 'run must still be running after tab creation');
  assert.equal(active.steps[0].status, 'running');

  const sendMsg = sentToTabs.find(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  ).message;
  contentEvent({
    action: 'RESPONSE_DONE',
    provider: 'gemini',
    requestId: sendMsg.requestId,
    workflowId: run.id,
    payload: 'Hello from Gemini',
  });

  assert.ok(await waitFor(() => {
    const a = stored.get('activeRun');
    return a && a.id === run.id && a.status === 'done';
  }), 'run should finish');
  assert.equal(stored.get('activeRun').steps[0].output, 'Hello from Gemini');
});

test('regression: hard navigation mid-response is recovered from the page DOM', { timeout: 20000 }, async () => {
  const res = await uiRequest({ t: 'send', provider: 'chatgpt', text: 'survive the reload' });
  const run = res.run;
  assert.ok(await waitFor(() => sentToTabs.some(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  )));
  const sendMsg = sentToTabs.find(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  ).message;
  await sleep(80); // waiter marked delivered

  // The provider site hard-navigates (new conversation URL = real page load).
  const tab7 = fakeTabs.find((t) => t.id === 7);
  tab7.status = 'loading';
  domState = { busy: false, text: '', inputText: '', loggedOut: false, hasComposer: true };
  fireTabEvent(7, { status: 'loading' });

  await sleep(150);
  // Old behavior: the waiter would already be settled with "tab reloaded".
  let active = stored.get('activeRun');
  assert.equal(active.status, 'running', 'waiter must survive the navigation');
  assert.equal(active.steps[0].status, 'running');

  // New document loads…
  tab7.status = 'complete';
  fireTabEvent(7, { status: 'complete' });
  // …the model starts generating…
  setTimeout(() => {
    domState = { busy: true, text: '', inputText: '', loggedOut: false, hasComposer: true };
  }, 900);
  // …and finishes streaming its answer.
  setTimeout(() => {
    domState = { busy: false, text: 'Recovered answer after reload', inputText: '', loggedOut: false, hasComposer: true };
  }, 2200);

  assert.ok(await waitFor(() => {
    const a = stored.get('activeRun');
    return a && a.id === run.id && a.status === 'done';
  }, 15000), 'run should finish via DOM recovery');

  const finished = stored.get('activeRun');
  assert.equal(finished.steps[0].status, 'done');
  assert.equal(finished.steps[0].output, 'Recovered answer after reload');
  assert.equal(sendMsg.payload.text, 'survive the reload');
});

test('regression: a discarded provider tab is revived, not duplicated', { timeout: 15000 }, async () => {
  // Adopt a discarded DeepSeek tab as the provider's connection (DeepSeek has
  // not been used by any earlier test, so it starts with no tab at all).
  const dsTab = {
    id: 43, url: 'https://chat.deepseek.com/chat', status: 'complete', discarded: true,
    windowId: 1, lastAccessed: Date.now(),
  };
  fakeTabs.push(dsTab);
  fireTabEvent(43, { status: 'complete' });
  await sleep(80);

  const createsBefore = createdTabIds.length;
  const res = await uiRequest({ t: 'send', provider: 'deepseek', text: 'wake up deepseek' });
  const run = res.run;

  assert.ok(await waitFor(() => sentToTabs.some(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id && s.tabId === 43,
  )), 'prompt should go to the revived tab 43');
  assert.ok(reloadedTabIds.includes(43), 'discarded tab should be reloaded in place');
  assert.equal(createdTabIds.length, createsBefore, 'no duplicate DeepSeek tab may be created');

  const sendMsg = sentToTabs.find(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  ).message;
  contentEvent({
    action: 'RESPONSE_DONE',
    provider: 'deepseek',
    requestId: sendMsg.requestId,
    workflowId: run.id,
    payload: 'DeepSeek is awake',
  });

  assert.ok(await waitFor(() => {
    const a = stored.get('activeRun');
    return a && a.id === run.id && a.status === 'done';
  }), 'run should finish');
  assert.equal(stored.get('activeRun').steps[0].output, 'DeepSeek is awake');
});

test('background: full-tab UI requests (sender.tab set) still get a response', { timeout: 5000 }, async () => {
  await import('../background.js');

  // An extension page opened as a full tab has sender.tab set — it must be
  // routed to the UI handler, not the content-script path (which never
  // responds and surfaces as "The message port closed before a response
  // was received" in the full-tab UI).
  const handler = listeners.onMessage[0];
  const response = await new Promise((resolve, reject) => {
    const result = handler(
      { t: 'state' },
      { tab: { id: 77, url: 'chrome-extension://unifi/ui/app.html' } },
      resolve,
    );
    if (result !== true) reject(new Error('listener did not claim the channel'));
  });
  assert.equal(response.ok, true);
  assert.ok(response.providers.some((p) => p.id === 'chatgpt'));
});

test('regression: unconfirmed send with the draft still in the composer is retried', { timeout: 20000 }, async () => {
  await import('../background.js');
  domState = { busy: false, text: '', inputText: '', loggedOut: false, hasComposer: true };

  const res = await uiRequest({ t: 'send', provider: 'chatgpt', text: 'retry the unconfirmed send' });
  const run = res.run;
  assert.ok(await waitFor(() => sentToTabs.some(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  )));
  const first = sentToTabs.find(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  ).message;

  // The content script dispatched but never saw the provider accept it,
  // and the draft is still sitting in the composer → must not fail blind.
  domState = { busy: false, text: '', inputText: 'retry the unconfirmed send', loggedOut: false, hasComposer: true };
  contentEvent({
    action: 'RESPONSE_DONE',
    provider: 'chatgpt',
    requestId: first.requestId,
    workflowId: run.id,
    payload: '[Error: error.send_unconfirmed]',
  });

  // The DOM watcher detects the stuck draft (≈3s) and executeStep re-sends.
  assert.ok(await waitFor(() => sentToTabs.filter(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  ).length >= 2, 10000), 'step should retry the send');

  const sends = sentToTabs.filter(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  );
  const second = sends[sends.length - 1].message;
  domState = { busy: false, text: '', inputText: '', loggedOut: false, hasComposer: true };
  contentEvent({
    action: 'RESPONSE_DONE',
    provider: 'chatgpt',
    requestId: second.requestId,
    workflowId: run.id,
    payload: 'Second attempt landed',
  });

  assert.ok(await waitFor(() => {
    const a = stored.get('activeRun');
    return a && a.id === run.id && a.status === 'done';
  }, 10000), 'run should finish after the retry');
  assert.equal(stored.get('activeRun').steps[0].output, 'Second attempt landed');
});

test('regression: unconfirmed send that actually went through resolves from the page', { timeout: 20000 }, async () => {
  await import('../background.js');
  domState = { busy: false, text: '', inputText: '', loggedOut: false, hasComposer: true };

  const res = await uiRequest({ t: 'send', provider: 'claude', text: 'unconfirmed but delivered' });
  const run = res.run;
  assert.ok(await waitFor(() => sentToTabs.some(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  )));
  const sendMsg = sentToTabs.find(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  ).message;

  // Composer cleared (the prompt left) but confirmation never arrived;
  // the answer then renders in the page — the watcher must pick it up.
  domState = { busy: true, text: '', inputText: '', loggedOut: false, hasComposer: true };
  contentEvent({
    action: 'RESPONSE_DONE',
    provider: 'claude',
    requestId: sendMsg.requestId,
    workflowId: run.id,
    payload: '[Error: error.send_unconfirmed]',
  });
  setTimeout(() => {
    domState = { busy: false, text: 'Claude answered via DOM recovery', inputText: '', loggedOut: false, hasComposer: true };
  }, 1200);

  assert.ok(await waitFor(() => {
    const a = stored.get('activeRun');
    return a && a.id === run.id && a.status === 'done';
  }, 12000), 'run should finish via send recovery');
  assert.equal(stored.get('activeRun').steps[0].output, 'Claude answered via DOM recovery');
});

test('background: streams live response text to the UI while a step waits', { timeout: 15000 }, async () => {
  await import('../background.js');

  // Fake UI port: record everything the worker pushes.
  const received = [];
  const fakePort = {
    name: 'unifi-ui',
    onMessage: { addListener() {} },
    onDisconnect: { addListener() {} },
    postMessage: (m) => received.push(m),
  };
  for (const fn of listeners.onConnect) fn(fakePort);

  domState = { busy: false, text: '', inputText: '', loggedOut: false, hasComposer: true };
  const res = await uiRequest({ t: 'send', provider: 'chatgpt', text: 'stream me live' });
  const run = res.run;
  assert.ok(await waitFor(() => sentToTabs.some(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  )));

  // Let the live-stream poll capture its baseline (empty response area),
  // then start "typing" in the page.
  await sleep(1500);
  domState = { busy: true, text: 'Partial ans', inputText: '', loggedOut: false, hasComposer: true };
  assert.ok(await waitFor(() => received.some(
    (m) => m.t === 'chunk' && m.runId === run.id && m.text === 'Partial ans',
  ), 5000), 'live DOM text should be broadcast to the UI mid-generation');

  contentEvent({
    action: 'RESPONSE_DONE',
    provider: 'chatgpt',
    requestId: sentToTabs.find(
      (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
    ).message.requestId,
    workflowId: run.id,
    payload: 'Partial answer done',
  });
  assert.ok(await waitFor(() => {
    const a = stored.get('activeRun');
    return a && a.id === run.id && a.status === 'done';
  }, 5000), 'run should finish');
  assert.equal(stored.get('activeRun').steps[0].output, 'Partial answer done');
});

test('regression: an unconfirmed send the provider already accepted is never re-sent', { timeout: 20000 }, async () => {
  await import('../background.js');
  domState = { busy: false, text: '', inputText: '', loggedOut: false, hasComposer: true };

  const res = await uiRequest({ t: 'send', provider: 'grok', text: 'duplicate guard prompt' });
  const run = res.run;
  assert.ok(await waitFor(() => sentToTabs.some(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  )));
  const sendMsg = sentToTabs.find(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  ).message;
  const sendsBefore = sentToTabs.filter((s) => s.message.action === 'SEND_MESSAGE').length;

  // The composer still echoes the prompt, but the provider already rendered
  // it as a user message → the send went through; retrying would make Grok
  // answer the same prompt twice.
  domState = {
    busy: false, text: '', inputText: 'duplicate guard prompt',
    lastUserMessage: 'duplicate guard prompt', loggedOut: false, hasComposer: true,
  };
  contentEvent({
    action: 'RESPONSE_DONE',
    provider: 'grok',
    requestId: sendMsg.requestId,
    workflowId: run.id,
    payload: '[Error: error.send_unconfirmed]',
  });

  // Well past the draft-retry window (needs 2 sightings ≥3s apart).
  await sleep(6000);
  assert.equal(
    sentToTabs.filter((s) => s.message.action === 'SEND_MESSAGE').length,
    sendsBefore,
    'the prompt must not be re-sent when the provider already accepted it',
  );

  domState = {
    busy: false, text: 'Grok answered exactly once', inputText: '',
    lastUserMessage: 'duplicate guard prompt', loggedOut: false, hasComposer: true,
  };
  assert.ok(await waitFor(() => {
    const a = stored.get('activeRun');
    return a && a.id === run.id && a.status === 'done';
  }, 10000), 'run should finish with the single answer');
  assert.equal(stored.get('activeRun').steps[0].output, 'Grok answered exactly once');
});

test('background: live stream finishes when the provider goes idle — never on a timer', { timeout: 25000 }, async () => {
  await import('../background.js');
  domState = { busy: false, text: '', inputText: '', loggedOut: false, hasComposer: true };

  const res = await uiRequest({ t: 'send', provider: 'chatgpt', text: 'finish without done' });
  const run = res.run;
  assert.ok(await waitFor(() => sentToTabs.some(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  )));

  await sleep(1500); // let the live poll capture its baseline

  // Generation running: text sits still on screen but the provider is
  // still busy. Far longer than any stability window a timer would use —
  // the step must NOT finish while the provider is generating.
  domState = { busy: true, text: 'Typed so far', inputText: '', loggedOut: false, hasComposer: true };
  await sleep(7000);
  let a = stored.get('activeRun');
  assert.equal(a.status, 'running', 'a busy provider must never be finished by a timer');
  assert.equal(a.steps[0].status, 'running');

  // Provider goes idle → finish immediately (state transition, no
  // RESPONSE_DONE involved).
  domState = { busy: false, text: 'Typed and finished', inputText: '', loggedOut: false, hasComposer: true };
  assert.ok(await waitFor(() => {
    a = stored.get('activeRun');
    return a && a.id === run.id && a.status === 'done';
  }, 5000), 'run should finish the moment the provider goes idle');
  assert.equal(a.steps[0].output, 'Typed and finished');
});

test('background: stopping a run keeps the partial response', { timeout: 15000 }, async () => {
  await import('../background.js');
  domState = { busy: true, text: 'Half of the answer', inputText: '', loggedOut: false, hasComposer: true };

  const res = await uiRequest({ t: 'send', provider: 'chatgpt', text: 'partial answer please' });
  const run = res.run;
  assert.ok(await waitFor(() => sentToTabs.some(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  )));
  await sleep(100); // ack marks the waiter delivered

  const stopRes = await uiRequest({ t: 'stop' });
  assert.equal(stopRes.stopped, true);
  assert.ok(await waitFor(() => {
    const a = stored.get('activeRun');
    return a && a.status === 'cancelled';
  }, 5000), 'run should be cancelled');

  const cancelled = stored.get('activeRun');
  assert.equal(cancelled.steps[0].status, 'cancelled');
  assert.equal(cancelled.steps[0].output, 'Half of the answer',
    'the partial response must survive the stop');

  // …and it lands in history instead of vanishing.
  assert.ok(await waitFor(() => {
    const convos = stored.get('convos') ?? [];
    return convos.some((c) => (c.messages ?? []).some((m) => m.text === 'Half of the answer'));
  }, 5000), 'partial response must be persisted to history');

  // The stop must reach the content script UNSCOPED (ids make it a no-op).
  assert.ok(await waitFor(() => sentToTabs.some(
    (s) => s.message.action === 'STOP_GENERATION'
      && !s.message.workflowId && !s.message.requestId,
  ), 5000), 'STOP_GENERATION should be sent without scope ids');
});

test('background: a stuck composer (response_in_progress) is stopped and re-delivered', { timeout: 15000 }, async () => {
  await import('../background.js');
  domState = { busy: false, text: '', inputText: '', loggedOut: false, hasComposer: true };
  sendAckQueue.push({
    ok: false,
    error: 'i18n:{"key":"error.response_in_progress","params":{"provider":"chatgpt"}}',
  });

  const res = await uiRequest({ t: 'send', provider: 'chatgpt', text: 'unstick the composer' });
  const run = res.run;

  assert.ok(await waitFor(() => sentToTabs.some(
    (s) => s.message.action === 'STOP_GENERATION',
  ), 5000), 'the stuck generation should be stopped');
  assert.ok(await waitFor(() => sentToTabs.filter(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  ).length >= 2, 8000), 'prompt should be re-delivered after the stop');

  const sends = sentToTabs.filter(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  );
  contentEvent({
    action: 'RESPONSE_DONE',
    provider: 'chatgpt',
    requestId: sends[sends.length - 1].message.requestId,
    workflowId: run.id,
    payload: 'Unstuck and answered',
  });
  assert.ok(await waitFor(() => {
    const a = stored.get('activeRun');
    return a && a.id === run.id && a.status === 'done';
  }, 5000), 'run should finish after the unstick');
  assert.equal(stored.get('activeRun').steps[0].output, 'Unstuck and answered');
});

test('regression: a retry attaches to a prompt already on the page instead of re-sending', { timeout: 25000 }, async () => {
  await import('../background.js');
  const stuck = () => ({
    ok: false,
    error: 'i18n:{"key":"error.response_in_progress","params":{"provider":"chatgpt"}}',
  });
  // Attempt 1: first delivery AND the unstick re-delivery are both rejected.
  sendAckQueue.push(stuck(), stuck());
  domState = {
    busy: false, text: '', inputText: '', lastUserMessage: 'already on the page',
    loggedOut: false, hasComposer: true,
  };

  const res = await uiRequest({ t: 'send', provider: 'chatgpt', text: 'already on the page' });
  const run = res.run;

  assert.ok(await waitFor(() => sentToTabs.filter(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  ).length >= 2, 8000), 'attempt 1 should deliver twice (initial + unstick)');

  await sleep(3500); // attempt 1 fails → retry delay → attempt 2 attaches
  const sendsAfterRetry = sentToTabs.filter(
    (s) => s.message.action === 'SEND_MESSAGE' && s.message.workflowId === run.id,
  ).length;
  assert.equal(sendsAfterRetry, 2, 'attempt 2 must attach to the on-page prompt, not re-send it');

  // The answer appears while the provider is still generating…
  domState = {
    busy: true, text: 'Attached answer', inputText: '', lastUserMessage: 'already on the page',
    loggedOut: false, hasComposer: true,
  };
  await sleep(1600); // live stream observes the busy state
  // …then the provider goes idle → finish, no content-script event involved.
  domState = {
    busy: false, text: 'Attached answer', inputText: '', lastUserMessage: 'already on the page',
    loggedOut: false, hasComposer: true,
  };
  assert.ok(await waitFor(() => {
    const a = stored.get('activeRun');
    return a && a.id === run.id && a.status === 'done';
  }, 8000), 'the attached run should finish');
  assert.equal(stored.get('activeRun').steps[0].output, 'Attached answer');
});
