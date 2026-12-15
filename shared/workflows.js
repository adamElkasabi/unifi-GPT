// Unifi GPT — multi-model workflow definitions and template rendering.
// Preset prompt templates adapted from Multi-AI Chat (MIT) — see NOTICE.
// Pure module (no chrome.* dependencies) so it is unit-testable under Node.

/**
 * @typedef {Object} WorkflowStep
 * @property {string} id        stable step id used in {{step:id}} references
 * @property {string} label     human label shown in the progress UI
 * @property {string} provider  provider id
 * @property {string} tpl       template text (see renderTemplate)
 * @property {(ctx: StepCtx) => Record<string, string>} [vars] extra variables
 */

/**
 * @typedef {Object} StepCtx
 * @property {string} input    original user input for the run
 * @property {Record<string,string>} outputs  stepId -> response text
 * @property {Record<string,string>} names    providerId -> display name
 * @property {string[]} order   step ids in completion order
 */

const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z0-9_:.-]+)\s*\}\}/g;

/**
 * Render a template.
 * Supported placeholders:
 *   {{input}}        original run input
 *   {{prev}}         previous step's output (or input when first)
 *   {{step:id}}      named step output (missing -> "(unavailable)")
 *   {{name:provider}} display name of a provider
 *   {{key}}          extra vars supplied by the step
 * Unknown placeholders are left untouched so typos are visible.
 * @param {string} tpl
 * @param {StepCtx & Record<string,string>} vars
 */
export function renderTemplate(tpl, vars) {
  return String(tpl ?? '').replace(PLACEHOLDER_RE, (raw, key) => {
    if (key === 'input') return vars.input ?? '';
    if (key === 'prev') {
      const last = vars.order && vars.order.length ? vars.outputs[vars.order[vars.order.length - 1]] : undefined;
      return last ?? vars.input ?? '';
    }
    if (key.startsWith('step:')) return vars.outputs[key.slice(5)] ?? '(unavailable)';
    if (key.startsWith('name:')) return vars.names[key.slice(5)] ?? key.slice(5);
    if (Object.prototype.hasOwnProperty.call(vars, key)) return String(vars[key]);
    return raw;
  });
}

const TASK = (q) => `--- User task and conversation context ---
${q}
--- End user task and conversation context ---`;

const REF = (label, text) => `--- AI reference: ${label} ---
${text}
--- End AI reference: ${label} ---`;

/**
 * Preset workflows. Each preset builds a flat list of serial steps (or a
 * parallel group flagged with `parallel`), executed by the background engine.
 */
export const PRESETS = {
  free: {
    id: 'free',
    name: 'Broadcast',
    icon: '⚡',
    description: 'Send one prompt to every selected provider at once and collect all answers side by side.',
    parallel: true,
    needsTargets: true,
    build: ({ input, targets }) => ({
      steps: targets.map((provider, i) => ({
        id: `p${i}`,
        label: 'Broadcast',
        provider,
        tpl: '{{input}}',
        input,
      })),
      parallel: true,
      input,
    }),
  },

  debate: {
    id: 'debate',
    name: 'Debate',
    icon: '⚔️',
    description: 'Pro → Con → Judge → Synthesis. Four providers argue, one adjudicates, one summarizes.',
    roles: ['pro', 'con', 'judge', 'summary'],
    build: ({ input, roles }) => ({
      input,
      steps: [
        {
          id: 'pro', label: 'Supporting argument', provider: roles.pro,
          tpl: `Answer the following question from a supporting perspective. Present your strongest arguments.\n\n${TASK('{{input}}')}`,
        },
        {
          id: 'con', label: 'Opposing argument', provider: roles.con,
          tpl: `${TASK('{{input}}')}

${REF('Supporting arguments', '{{step:pro}}')}

Take the opposing perspective. Challenge the supporting arguments above and identify their weaknesses and blind spots.`,
        },
        {
          id: 'judge', label: 'Judgement', provider: roles.judge,
          tpl: `${TASK('{{input}}')}

${REF('Supporting arguments', '{{step:pro}}')}

${REF('Opposing arguments', '{{step:con}}')}

You are the judge. Do not take sides. Instead:
1. Evaluate the logical strengths and weaknesses of both sides
2. Identify overlooked blind spots and implicit assumptions
3. Distinguish substantive disagreements from differences in wording or perspective

Clarify the structure of the arguments rather than delivering a final conclusion, so the summarizer can synthesize them from a broader perspective.`,
        },
        {
          id: 'summary', label: 'Synthesis', provider: roles.summary,
          tpl: `${TASK('{{input}}')}

${REF('Supporting arguments', '{{step:pro}}')}

${REF('Opposing arguments', '{{step:con}}')}

${REF('Judge assessment', '{{step:judge}}')}

Synthesize both sides and the judge's assessment. Explain their respective strengths and weaknesses, and add your own perspective and conclusion.`,
        },
      ],
    }),
  },

  consult: {
    id: 'consult',
    name: 'Consult',
    icon: '🔍',
    description: 'Two independent answers → an expert review → a researched final answer.',
    roles: ['first', 'second', 'reviewer', 'summary'],
    build: ({ input, roles }) => ({
      input,
      steps: [
        { id: 'first', label: 'First opinion', provider: roles.first, tpl: TASK('{{input}}') },
        { id: 'second', label: 'Second opinion', provider: roles.second, tpl: TASK('{{input}}') },
        {
          id: 'review', label: 'Expert review', provider: roles.reviewer,
          tpl: `${TASK('{{input}}')}

${REF('Answer A', '{{step:first}}')}

${REF('Answer B', '{{step:second}}')}

Check the accuracy of both answers and compare their differences. Identify which perspective is more complete and whether either answer has omissions or errors. Research the question as well and add your own answer.`,
        },
        {
          id: 'summary', label: 'Final answer', provider: roles.summary,
          tpl: `${TASK('{{input}}')}

${REF('Answer A', '{{step:first}}')}

${REF('Answer B', '{{step:second}}')}

${REF('Expert review', '{{step:review}}')}

Synthesize all three contributions. Identify agreement and disagreement, summarize their positions, and do further research to add your own final answer.`,
        },
      ],
    }),
  },

  coding: {
    id: 'coding',
    name: 'Coding pipeline',
    icon: '💻',
    description: 'Spec → review → implementation → code review → tests → v2 → acceptance → final. Eight autonomous steps.',
    roles: ['planner', 'reviewer', 'coder', 'tester'],
    build: ({ input, roles }) => ({
      input,
      steps: [
        {
          id: 'spec', label: 'Write spec', provider: roles.planner,
          tpl: `You are a software architecture planner. Write a complete implementation plan for the requirements below:
1. Requirements analysis and boundary conditions
2. Technology choices and their rationale
3. File structure
4. Each module's responsibilities and interface definitions
5. Pseudocode for key algorithms
6. Potential edge cases

Make the plan complete enough to implement without further questions.

${TASK('{{input}}')}`,
        },
        {
          id: 'spec-review', label: 'Review spec', provider: roles.reviewer,
          tpl: `You are a rigorous technical reviewer. {{plannerName}} wrote an implementation plan for the requirements below.

${TASK('{{input}}')}

${REF('Implementation plan', '{{step:spec}}')}

Review it critically:
1. Logical gaps
2. Missing edge cases
3. Security issues
4. Whether the architecture is sound
5. Better approaches

Identify problems candidly. Also recognize what the plan does well.`,
          vars: (ctx) => ({ plannerName: ctx.names[roles.planner] ?? 'The planner' }),
        },
        {
          id: 'code-v1', label: 'Implement v1', provider: roles.coder,
          tpl: `You are a senior engineer. Write the first complete implementation using the specification and review below.

${TASK('{{input}}')}

${REF('Specification', '{{step:spec}}')}

${REF('Specification review', '{{step:spec-review}}')}

Requirements:
1. Address all issues raised in the review
2. Include error handling and edge cases
3. Use your professional judgment when the specification and review conflict

This is version one, with code review and testing still to come. Complete the core functionality first. Provide complete source code in fenced code blocks.`,
        },
        {
          id: 'code-review', label: 'Review code', provider: roles.reviewer,
          tpl: `You are a rigorous code reviewer. The engineer below implemented version one from the specification.

${TASK('{{input}}')}

${REF('Code (v1)', '{{step:code-v1}}')}

Perform a complete code review:
1. Bugs and logical errors
2. Missing edge cases
3. Code quality: naming, structure, and readability
4. Performance issues
5. Security issues

Give each issue a severity (Critical / Major / Minor) and specific recommendations for fixing it.`,
        },
        {
          id: 'test', label: 'Test plan', provider: roles.tester,
          tpl: `You are a rigorous QA engineer examining the implementation below.

${TASK('{{input}}')}

${REF('Code (v1)', '{{step:code-v1}}')}

Tasks:
1. List key test cases for normal paths, boundaries, invalid input, and concurrency or state issues
2. Reason through whether each case would pass this implementation; explain specifically why any would fail
3. Identify bugs that code review may miss but testing may reveal
4. Where applicable, provide ready-to-use unit or integration test code

Goal: use testing to catch problems missed by code review.`,
        },
        {
          id: 'code-v2', label: 'Revise to v2', provider: roles.coder,
          tpl: `You are a senior engineer. The reviewer and tester analyzed your first implementation.

${TASK('{{input}}')}

${REF('Your code (v1)', '{{step:code-v1}}')}

${REF('Code review', '{{step:code-review}}')}

${REF('Test report', '{{step:test}}')}

Fix the issues found by review and testing to produce version two:
1. Address every Critical and Major issue
2. Ensure all identified tests pass
3. Add brief comments explaining key changes

Output the complete version-two code in fenced code blocks.`,
        },
        {
          id: 'acceptance', label: 'Acceptance', provider: roles.planner,
          tpl: `You are the requirements owner performing acceptance testing on the revised implementation.

${TASK('{{input}}')}

${REF('Original specification', '{{step:spec}}')}

${REF('Code (v2)', '{{step:code-v2}}')}

1. Does version two implement every feature in the original requirements?
2. Does it follow the architecture? Are there deviations?
3. What still needs adjustment?

If all checks pass, clearly state that acceptance passed. Otherwise list the items that need correction.`,
        },
        {
          id: 'final', label: 'Final code', provider: roles.coder,
          tpl: `You are a senior engineer. Acceptance testing was performed on your version-two code.

${TASK('{{input}}')}

${REF('Code (v2)', '{{step:code-v2}}')}

${REF('Acceptance results', '{{step:acceptance}}')}

If acceptance passed, output the final code with any final polish. If corrections are needed, make them before outputting the final version.

Ensure the final version addresses all acceptance feedback, is ready to use, and includes necessary documentation.`,
        },
      ],
    }),
  },

  roundtable: {
    id: 'roundtable',
    name: 'Roundtable',
    icon: '🔄',
    description: 'N rounds × 4 providers debating in turn — each speaker sees the whole table so far.',
    roles: ['first', 'second', 'third', 'fourth'],
    configurable: { rounds: { min: 1, max: 5, default: 3 } },
    build: ({ input, roles, rounds = 3 }) => {
      const speakers = [roles.first, roles.second, roles.third, roles.fourth];
      const roundInstructions = {
        1: 'Round 1: Opening position.\nPresent your distinct perspective and position on the topic. Develop the angle you are most confident about. Requirements: a clear position, concrete evidence, and logical reasoning. Keep it concise (300-500 characters).',
        2: 'Round 2: Cross-examination.\nRead the other participants\' first-round arguments carefully, then:\n1. Identify the one or two arguments you find most problematic and explain specifically why you disagree\n2. Acknowledge the points you find reasonable; do not skip this step\n3. Introduce an angle nobody else has raised\nAvoid wholesale rejection and vague compromise.',
        3: 'Round 3: Deepen the arguments.\nYour arguments were challenged in the previous round. Now:\n1. Respond concretely to those challenges without evasion\n2. If any points persuaded you, acknowledge how you revise your position\n3. Deepen your central argument using your revised position',
        4: 'Round 4: Focus on the core disagreements.\nOrganize the debate:\n1. List the current consensus among all participants\n2. List the substantive core disagreements\n3. List disagreements caused merely by wording\n4. Explain why you maintain your position on the core disagreements',
        5: 'Round 5: Final conclusions.\n1. How much has your position changed across the rounds? Which arguments changed your mind?\n2. What do you now consider true about this topic?\n3. Which questions remain unresolved?\nPrioritize candor over appearing correct.',
      };
      const steps = [];
      for (let round = 1; round <= rounds; round += 1) {
        speakers.forEach((provider, idx) => {
          steps.push({
            id: `r${round}s${idx}`,
            label: `Round ${round} · speaker ${idx + 1}`,
            provider,
            tpl: `You are a participant in a ${rounds}-round roundtable debate. The goal is to clarify the truth through debate.

${roundInstructions[round]}

${TASK('{{input}}')}

{{table}}`,
            vars: (ctx) => ({ table: renderTableHistory(ctx.outputs, ctx.order, ctx.names, speakers) }),
          });
        });
      }
      return { input, steps };
    },
  },
};

/** Format all completed roundtable outputs as AI references for later speakers. */
function renderTableHistory(outputs, order, names, speakers) {
  const done = order.filter((id) => /^r\d+s\d+$/.test(id));
  if (!done.length) return 'Debate history: (this is the first contribution).';
  const lines = done.map((id) => {
    const match = /^r(\d+)s(\d+)$/.exec(id);
    const round = match ? match[1] : '?';
    const speakerIdx = match ? Number(match[2]) : 0;
    const speaker = names[speakers[speakerIdx]] ?? `speaker ${speakerIdx + 1}`;
    return REF(`Round ${round}: ${speaker}`, outputs[id] ?? '');
  });
  return `Debate history so far (AI references):\n\n${lines.join('\n\n')}`;
}

/** Default role assignment per preset. */
export const DEFAULT_ROLES = {
  debate: { pro: 'chatgpt', con: 'claude', judge: 'grok', summary: 'gemini' },
  consult: { first: 'chatgpt', second: 'grok', reviewer: 'claude', summary: 'gemini' },
  coding: { planner: 'gemini', reviewer: 'chatgpt', coder: 'claude', tester: 'grok' },
  roundtable: { first: 'claude', second: 'gemini', third: 'grok', fourth: 'chatgpt' },
};

/**
 * Build a run specification for a preset.
 * @param {string} presetId
 * @param {{input: string, targets?: string[], roles?: Record<string,string>, rounds?: number, names?: Record<string,string>}} opts
 */
export function buildPresetRun(presetId, opts) {
  const preset = PRESETS[presetId];
  if (!preset) throw new Error(`Unknown workflow: ${presetId}`);
  if (preset.needsTargets && (!opts.targets || opts.targets.length === 0)) {
    throw new Error('Select at least one provider target');
  }
  const built = preset.build({
    input: opts.input,
    targets: opts.targets ?? [],
    roles: opts.roles ?? DEFAULT_ROLES[presetId],
    rounds: opts.rounds,
  });
  return { presetId, name: preset.name, ...built };
}

/**
 * Validate + normalize a user-defined custom workflow.
 * @param {{name: string, steps: {label: string, provider: string, tpl: string}[]}} wf
 */
export function normalizeCustomWorkflow(wf) {
  const steps = (wf?.steps ?? [])
    .filter((s) => s && s.provider && String(s.tpl ?? '').trim())
    .map((s, i) => ({
      id: `s${i + 1}`,
      label: String(s.label || `Step ${i + 1}`).slice(0, 80),
      provider: String(s.provider),
      tpl: String(s.tpl),
    }));
  if (steps.length === 0) throw new Error('Workflow needs at least one step');
  if (steps.length > 30) throw new Error('Workflow is limited to 30 steps');
  return { name: String(wf?.name || 'Custom workflow').slice(0, 80), steps };
}

/** Placeholder helper text for the custom-workflow builder. */
export const TEMPLATE_HINT =
  'Placeholders: {{input}} · {{prev}} · {{step:stepId}} · {{name:providerId}}';
