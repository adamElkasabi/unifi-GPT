// Tests for workflow templates and presets (run with: npm test)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  renderTemplate,
  buildPresetRun,
  normalizeCustomWorkflow,
  PRESETS,
  DEFAULT_ROLES,
} from '../shared/workflows.js';

test('renderTemplate substitutes input, prev, step and name', () => {
  const out = renderTemplate('IN={{input}} PREV={{prev}} S={{step:a}} N={{name:claude}}', {
    input: 'task',
    outputs: { a: 'answer-a' },
    order: ['a'],
    names: { claude: 'Claude' },
  });
  assert.equal(out, 'IN=task PREV=answer-a S=answer-a N=Claude');
});

test('renderTemplate keeps unknown placeholders visible', () => {
  const out = renderTemplate('{{nope}} {{input}}', { input: 'x', outputs: {}, order: [], names: {} });
  assert.equal(out, '{{nope}} x');
});

test('renderTemplate prev falls back to input when no steps done', () => {
  const out = renderTemplate('{{prev}}', { input: 'first', outputs: {}, order: [], names: {} });
  assert.equal(out, 'first');
});

test('debate preset builds 4 serial steps with role providers', () => {
  const run = buildPresetRun('debate', {
    input: 'Is remote work better?',
    roles: { pro: 'chatgpt', con: 'claude', judge: 'grok', summary: 'gemini' },
  });
  assert.equal(run.steps.length, 4);
  assert.deepEqual(run.steps.map((s) => s.id), ['pro', 'con', 'judge', 'summary']);
  assert.equal(run.steps[0].provider, 'chatgpt');
  assert.ok(run.steps[1].tpl.includes('{{step:pro}}'));
  assert.ok(run.steps[3].tpl.includes('{{step:judge}}'));
});

test('debate steps render with earlier outputs', () => {
  const run = buildPresetRun('debate', { input: 'Q?', roles: DEFAULT_ROLES.debate });
  const rendered = renderTemplate(run.steps[1].tpl, {
    input: 'Q?',
    outputs: { pro: 'PRO-SAYS' },
    order: ['pro'],
    names: Object.fromEntries(Object.keys(DEFAULT_ROLES.debate).map((k) => [DEFAULT_ROLES.debate[k], k])),
  });
  assert.ok(rendered.includes('PRO-SAYS'));
  assert.ok(rendered.includes('Q?'));
});

test('consult preset wires first/second into the reviewer step', () => {
  const run = buildPresetRun('consult', { input: 'q', roles: DEFAULT_ROLES.consult });
  assert.equal(run.steps.length, 4);
  assert.ok(run.steps[2].tpl.includes('{{step:first}}'));
  assert.ok(run.steps[2].tpl.includes('{{step:second}}'));
});

test('coding preset has 8 steps and chains v1 into review', () => {
  const run = buildPresetRun('coding', { input: 'build a parser', roles: DEFAULT_ROLES.coding });
  assert.equal(run.steps.length, 8);
  assert.equal(run.steps[0].id, 'spec');
  assert.equal(run.steps[7].id, 'final');
  assert.ok(run.steps[3].tpl.includes('{{step:code-v1}}'));
  // spec-review injects the planner display name via step vars
  const ctx = {
    input: 'x',
    outputs: { spec: 'SPEC' },
    order: ['spec'],
    names: { gemini: 'Gemini', chatgpt: 'ChatGPT', claude: 'Claude', grok: 'Grok' },
  };
  const rendered = renderTemplate(run.steps[1].tpl, { ...ctx, ...run.steps[1].vars(ctx) });
  assert.ok(rendered.includes('Gemini'));
});

test('roundtable builds rounds × 4 steps', () => {
  const run = buildPresetRun('roundtable', {
    input: 'topic',
    roles: DEFAULT_ROLES.roundtable,
    rounds: 2,
  });
  assert.equal(run.steps.length, 8);
  assert.equal(run.steps[0].id, 'r1s0');
  assert.equal(run.steps[7].id, 'r2s3');
  // later speakers receive the table history variable
  const ctx = {
    input: 'topic',
    outputs: { r1s0: 'FIRST-SPEECH', r1s1: 'SECOND-SPEECH' },
    order: ['r1s0', 'r1s1'],
    names: { claude: 'Claude', gemini: 'Gemini', grok: 'Grok', chatgpt: 'ChatGPT' },
  };
  const rendered = renderTemplate(run.steps[4].tpl, { ...ctx, ...run.steps[4].vars(ctx) });
  assert.ok(rendered.includes('FIRST-SPEECH'));
  assert.ok(rendered.includes('Round 1: Claude'));
});

test('broadcast preset requires targets', () => {
  assert.throws(() => buildPresetRun('free', { input: 'x' }), /at least one provider/);
  const run = buildPresetRun('free', { input: 'x', targets: ['chatgpt', 'grok'] });
  assert.equal(run.steps.length, 2);
  assert.equal(run.parallel, true);
});

test('normalizeCustomWorkflow validates and assigns ids', () => {
  const wf = normalizeCustomWorkflow({
    name: 'Chain',
    steps: [
      { label: 'First', provider: 'chatgpt', tpl: '{{input}}' },
      { label: '', provider: 'claude', tpl: '   ' }, // dropped: empty tpl
    ],
  });
  assert.equal(wf.steps.length, 1);
  assert.equal(wf.steps[0].id, 's1');
  assert.throws(() => normalizeCustomWorkflow({ steps: [] }), /at least one step/);
});

test('every preset exposes display metadata', () => {
  for (const id of ['free', 'debate', 'consult', 'coding', 'roundtable']) {
    assert.ok(PRESETS[id].name, id);
    assert.ok(PRESETS[id].description, id);
    assert.ok(PRESETS[id].icon, id);
  }
});
