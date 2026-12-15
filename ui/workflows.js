// Unifi GPT — Workflows view: preset cards, live run progress, custom builder.
import { escapeHtml } from './md.js';

const ROLE_KEYS = {
  debate: ['pro', 'con', 'judge', 'summary'],
  consult: ['first', 'second', 'reviewer', 'summary'],
  coding: ['planner', 'reviewer', 'coder', 'tester'],
  roundtable: ['first', 'second', 'third', 'fourth'],
};

const ROLE_HINTS = {
  pro: 'Pro', con: 'Con', judge: 'Judge', summary: 'Summariser',
  first: 'First', second: 'Second', reviewer: 'Reviewer',
  planner: 'Planner', coder: 'Coder', tester: 'Tester',
  third: 'Third', fourth: 'Fourth',
};

export async function mountWorkflowsView(el, state, { req, toast, onState }) {
  let disposed = false;
  let input = '';
  const roles = JSON.parse(JSON.stringify(state.defaults ?? {}));
  let rounds = 3;
  let editingCustom = null; // custom workflow being edited

  function render() {
    if (disposed) return;
    const run = state.run;
    el.innerHTML = `
      <div class="wf-wrap">
        ${run ? renderRunPanel(run) : ''}
        <div class="wf-input-row">
          <textarea id="wf-input" rows="3" placeholder="Task for the workflow — e.g. “Design a rate limiter in Go with tests”">${escapeHtml(input)}</textarea>
        </div>
        <div class="wf-grid">
          ${state.presets.filter((p) => p.id !== 'free').map((p) => renderPresetCard(p)).join('')}
        </div>
        <div class="wf-custom">
          <div class="section-head">
            <h3>Custom workflows</h3>
            <button id="wf-new" class="ghost sm">＋ New</button>
          </div>
          <div id="wf-custom-list" class="wf-custom-list">
            ${state.customWorkflows.length
              ? state.customWorkflows.map((w) => `
                <div class="wf-custom-item" data-id="${w.id}">
                  <div class="wf-custom-info">
                    <b>${escapeHtml(w.name)}</b>
                    <span class="dim">${w.steps.length} step${w.steps.length === 1 ? '' : 's'} · ${w.steps.map((s) => escapeHtml(s.provider)).join(' → ')}</span>
                  </div>
                  <div class="wf-custom-actions">
                    <button class="ghost sm act-run">▶ Run</button>
                    <button class="ghost sm act-edit">✎</button>
                    <button class="ghost sm danger-text act-del">🗑</button>
                  </div>
                </div>`).join('')
              : '<div class="dim small">Chain your own steps: any provider, any prompt template, {{prev}} between steps.</div>'}
          </div>
          <div id="wf-builder" class="wf-builder" ${editingCustom ? '' : 'hidden'}></div>
        </div>
      </div>`;

    bindRunPanel();
    bindPresetCards();
    bindCustom();
    bindBuilder();
  }

  // --- active run panel ------------------------------------------------------

  function renderRunPanel(run) {
    const statusIcon = { running: '▶', done: '✓', failed: '✕', partial: '◐', cancelled: '■', interrupted: '⏸' };
    const steps = run.steps.map((s) => {
      const live = (s.status === 'running' || s.status === 'retrying') ? state.chunks[s.id] : null;
      let body;
      if (live) {
        body = `<pre class="step-live">${escapeHtml(live)}${s.status === 'running' ? '▍' : ''}</pre>`;
      } else if (s.status === 'running') {
        body = `<pre class="step-live"><span class="dim">Waiting for ${escapeHtml(nameFor(s.provider))} to respond…</span></pre>`;
      } else if (s.output) {
        body = `<pre class="step-live done">${escapeHtml(s.output.slice(0, 400))}${s.output.length > 400 ? '…' : ''}</pre>`;
      } else {
        body = '';
      }
      return `
        <div class="step ${s.status}" data-step="${escapeHtml(s.id)}">
          <div class="step-head">
            <span class="step-ico">${statusIcon[s.status] ?? '·'}</span>
            <span class="p-badge" style="--pc:${colorFor(s.provider)}">${escapeHtml(nameFor(s.provider))}</span>
            <span class="step-label">${escapeHtml(s.label)}</span>
            <span class="step-status">${escapeHtml(s.status)}</span>
          </div>
          ${s.error ? `<div class="step-error">${escapeHtml(s.error)}</div>` : ''}
          ${body}
        </div>`;
    }).join('');
    const controls = run.status === 'running'
      ? '<button id="run-stop" class="danger sm">■ Stop</button>'
      : run.status === 'interrupted' || run.status === 'partial' || run.status === 'failed'
        ? '<button id="run-resume" class="primary sm">▶ Resume remaining steps</button>'
        : `<button id="run-open" class="ghost sm">View result in History ▸</button>`;
    return `
      <div class="run-panel ${run.status}">
        <div class="run-head">
          <span class="run-ico">${statusIcon[run.status] ?? '•'}</span>
          <b>${escapeHtml(run.name ?? 'Run')}</b>
          <span class="tag ${run.status}">${escapeHtml(run.status)}</span>
          <span class="dim small">${new Date(run.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
          <span class="spacer"></span>
          ${controls}
        </div>
        <div class="run-steps">${steps}</div>
      </div>`;
  }

  function bindRunPanel() {
    el.querySelector('#run-stop')?.addEventListener('click', async () => {
      try {
        await req({ t: 'stop' });
        toast('Stopping run…');
      } catch (e) {
        toast(e.message, 'err');
      }
    });
    el.querySelector('#run-resume')?.addEventListener('click', async () => {
      try {
        await req({ t: 'resume' });
        toast('Resuming…');
      } catch (e) {
        toast(e.message, 'err');
      }
    });
    el.querySelector('#run-open')?.addEventListener('click', () => {
      document.querySelector('.nav-btn[data-view="history"]')?.click();
    });
  }

  // --- preset cards ----------------------------------------------------------

  function renderPresetCard(preset) {
    const cfg = [];
    if (preset.roles) {
      const keys = ROLE_KEYS[preset.id] ?? preset.roles;
      cfg.push(`<div class="role-row">${keys.map((key) => `
        <label class="role">
          <span>${escapeHtml(ROLE_HINTS[key] ?? key)}</span>
          <select data-preset="${preset.id}" data-role="${key}">
            ${state.providers.map((p) => `<option value="${p.id}" ${roles[preset.id]?.[key] === p.id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}
          </select>
        </label>`).join('')}</div>`);
    }
    if (preset.configurable?.rounds) {
      cfg.push(`<div class="role-row"><label class="role"><span>Rounds</span>
        <input type="number" min="${preset.configurable.rounds.min}" max="${preset.configurable.rounds.max}" value="${rounds}" id="wf-rounds" />
      </label></div>`);
    }
    return `
      <div class="wf-card" data-preset="${preset.id}">
        <div class="wf-card-head">
          <span class="wf-icon">${preset.icon}</span>
          <div>
            <b>${escapeHtml(preset.name)}</b>
            <div class="dim small">${escapeHtml(preset.description)}</div>
          </div>
        </div>
        ${cfg.join('')}
        <button class="primary sm wf-run" ${state.run?.status === 'running' ? 'disabled' : ''}>▶ Run</button>
      </div>`;
  }

  function bindPresetCards() {
    el.querySelectorAll('.wf-card').forEach((card) => {
      const presetId = card.dataset.preset;
      card.querySelectorAll('select[data-role]').forEach((sel) => {
        sel.addEventListener('change', () => {
          roles[presetId] = roles[presetId] ?? {};
          roles[presetId][sel.dataset.role] = sel.value;
        });
      });
      card.querySelector('#wf-rounds')?.addEventListener('change', (e) => {
        rounds = Math.max(1, Math.min(5, Number(e.target.value) || 3));
      });
      card.querySelector('.wf-run')?.addEventListener('click', () => startPreset(presetId));
    });
  }

  async function startPreset(presetId) {
    input = el.querySelector('#wf-input')?.value.trim() ?? '';
    if (!input) {
      toast('Write a task first', 'warn');
      el.querySelector('#wf-input')?.focus();
      return;
    }
    try {
      const res = await req({
        t: 'run', presetId, input,
        roles: roles[presetId], rounds,
      });
      state.run = res.run;
      state.chunks = {};
      toast(`Started ${presetId} workflow`);
      render();
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  // --- custom workflows ------------------------------------------------------

  function bindCustom() {
    el.querySelector('#wf-new')?.addEventListener('click', () => {
      editingCustom = { name: '', steps: [{ label: 'Step 1', provider: 'chatgpt', tpl: '{{input}}' }] };
      render();
      el.querySelector('#wf-builder')?.scrollIntoView({ behavior: 'smooth' });
    });
    el.querySelectorAll('.wf-custom-item').forEach((item) => {
      const id = item.dataset.id;
      const wf = state.customWorkflows.find((w) => w.id === id);
      item.querySelector('.act-run')?.addEventListener('click', async () => {
        input = el.querySelector('#wf-input')?.value.trim() ?? '';
        if (!input) {
          toast('Write a task first', 'warn');
          return;
        }
        try {
          const res = await req({ t: 'run', custom: wf, input });
          state.run = res.run;
          state.chunks = {};
          toast(`Started “${wf.name}”`);
          render();
        } catch (e) {
          toast(e.message, 'err');
        }
      });
      item.querySelector('.act-edit')?.addEventListener('click', () => {
        editingCustom = JSON.parse(JSON.stringify(wf));
        render();
      });
      item.querySelector('.act-del')?.addEventListener('click', async () => {
        if (!confirm(`Delete “${wf.name}”?`)) return;
        try {
          await req({ t: 'deleteCustomWorkflow', id });
          toast('Deleted');
          const res = await req({ t: 'state' });
          state.customWorkflows = res.customWorkflows ?? [];
          render();
        } catch (e) {
          toast(e.message, 'err');
        }
      });
    });
  }

  // --- builder ---------------------------------------------------------------

  function bindBuilder() {
    const box = el.querySelector('#wf-builder');
    if (!box || !editingCustom) return;

    const renderBuilder = () => {
      box.innerHTML = `
        <div class="builder-head">
          <input id="b-name" class="search" placeholder="Workflow name" value="${escapeHtml(editingCustom.name)}" />
          <button id="b-cancel" class="ghost sm">Cancel</button>
          <button id="b-save" class="primary sm">Save</button>
        </div>
        <div class="dim small">Templates: {{input}} · {{prev}} · {{step:stepId}} — later steps see earlier outputs.</div>
        <div id="b-steps">
          ${editingCustom.steps.map((s, i) => `
            <div class="b-step" data-i="${i}">
              <div class="b-step-row">
                <span class="b-num">${i + 1}</span>
                <input class="b-label" placeholder="Label" value="${escapeHtml(s.label ?? '')}" />
                <select class="b-provider">
                  ${state.providers.map((p) => `<option value="${p.id}" ${s.provider === p.id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}
                </select>
                <button class="ghost sm b-up" title="Up">▴</button>
                <button class="ghost sm b-down" title="Down">▾</button>
                <button class="ghost sm danger-text b-del" title="Remove">✕</button>
              </div>
              <textarea class="b-tpl" rows="3" placeholder="Prompt template…">${escapeHtml(s.tpl ?? '')}</textarea>
            </div>`).join('')}
        </div>
        <button id="b-add" class="ghost sm">＋ Add step</button>`;

      const sync = () => {
        box.querySelectorAll('.b-step').forEach((stepEl) => {
          const i = Number(stepEl.dataset.i);
          const s = editingCustom.steps[i];
          if (!s) return;
          s.label = stepEl.querySelector('.b-label').value;
          s.provider = stepEl.querySelector('.b-provider').value;
          s.tpl = stepEl.querySelector('.b-tpl').value;
        });
      };

      box.querySelectorAll('.b-step').forEach((stepEl) => {
        const i = Number(stepEl.dataset.i);
        stepEl.querySelector('.b-del').addEventListener('click', () => {
          sync();
          editingCustom.steps.splice(i, 1);
          renderBuilder();
        });
        stepEl.querySelector('.b-up').addEventListener('click', () => {
          if (i === 0) return;
          sync();
          [editingCustom.steps[i - 1], editingCustom.steps[i]] = [editingCustom.steps[i], editingCustom.steps[i - 1]];
          renderBuilder();
        });
        stepEl.querySelector('.b-down').addEventListener('click', () => {
          if (i >= editingCustom.steps.length - 1) return;
          sync();
          [editingCustom.steps[i + 1], editingCustom.steps[i]] = [editingCustom.steps[i], editingCustom.steps[i + 1]];
          renderBuilder();
        });
      });

      box.querySelector('#b-add').addEventListener('click', () => {
        sync();
        editingCustom.steps.push({ label: `Step ${editingCustom.steps.length + 1}`, provider: 'chatgpt', tpl: '{{prev}}' });
        renderBuilder();
      });
      box.querySelector('#b-cancel').addEventListener('click', () => {
        editingCustom = null;
        render();
      });
      box.querySelector('#b-save').addEventListener('click', async () => {
        sync();
        editingCustom.name = box.querySelector('#b-name').value;
        try {
          await req({ t: 'saveCustomWorkflow', workflow: editingCustom });
          toast('Workflow saved');
          editingCustom = null;
          const res = await req({ t: 'state' });
          state.customWorkflows = res.customWorkflows ?? [];
          render();
        } catch (e) {
          toast(e.message, 'err');
        }
      });
    };

    renderBuilder();
  }

  // --- live updates ----------------------------------------------------------

  const off = onState((s, reason) => {
    if (reason === 'conn' || reason === 'settings' || reason === 'hist') return;
    if (reason === 'chunk') {
      // Patch only the run panel so typing/focus elsewhere is untouched.
      const panel = el.querySelector('.run-panel');
      if (panel && state.run) {
        const wrap = document.createElement('div');
        wrap.innerHTML = renderRunPanel(state.run);
        panel.replaceWith(wrap.firstElementChild);
        bindRunPanel();
      }
      return;
    }
    // Preserve the input text across full re-renders.
    const currentInput = el.querySelector('#wf-input');
    if (currentInput) input = currentInput.value;
    render();
  });

  render();
  return () => {
    disposed = true;
    off();
  };
}

// --- local helpers ------------------------------------------------------------

function nameFor(id) {
  const map = { chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', grok: 'Grok', deepseek: 'DeepSeek', kimi: 'Kimi', qwen: 'Qwen', perplexity: 'Perplexity', copilot: 'Copilot', mistral: 'Mistral' };
  return map[id] ?? id ?? '';
}

function colorFor(id) {
  const map = { chatgpt: '#10a37f', claude: '#d97706', gemini: '#4285f4', grok: '#e11d48', deepseek: '#4d6bfe', kimi: '#121212', qwen: '#615ced', perplexity: '#20b8cd', copilot: '#0078d4', mistral: '#ff7000' };
  return map[id] ?? '#888';
}
