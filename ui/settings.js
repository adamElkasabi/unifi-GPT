// Unifi GPT — Settings view: behavior, provider toggles, data management.
import { escapeHtml } from './md.js';

export async function mountSettingsView(el, state, { req, toast, onState }) {
  let disposed = false;

  function render() {
    if (disposed) return;
    const s = state.settings;
    el.innerHTML = `
      <div class="set-wrap">
        <section class="set-card">
          <h3>Toolbar behavior</h3>
          <p class="dim small">Choose what the Unifi GPT toolbar button does. <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>U</kbd> does the same.</p>
          <div class="radio-row">
            <label class="radio">
              <input type="radio" name="behavior" value="panel" ${s.actionBehavior !== 'tab' ? 'checked' : ''} />
              <span><b>Side panel</b><span class="dim small">Dock the UI as a sidebar next to your page</span></span>
            </label>
            <label class="radio">
              <input type="radio" name="behavior" value="tab" ${s.actionBehavior === 'tab' ? 'checked' : ''} />
              <span><b>Dashboard tab</b><span class="dim small">Open the full-screen dashboard in its own tab</span></span>
            </label>
          </div>
          <div class="btn-row">
            <button id="set-open-panel" class="ghost sm">◧ Open side panel now</button>
            <button id="set-open-tab" class="ghost sm">⊞ Open dashboard tab</button>
          </div>
        </section>

        <section class="set-card">
          <h3>Providers</h3>
          <p class="dim small">Disabled providers are hidden from chat targets and broadcasts.</p>
          <div class="set-providers">
            ${state.providers.map((p) => `
              <label class="toggle-row">
                <span class="p-badge" style="--pc:${p.color}">${escapeHtml(p.name)}</span>
                <input type="checkbox" data-provider="${p.id}" ${s.enabled?.[p.id] !== false ? 'checked' : ''} />
              </label>`).join('')}
          </div>
        </section>

        <section class="set-card">
          <h3>Reliability</h3>
          <label class="toggle-row">
            <span>Auto-retry failed deliveries once<span class="dim small">Retries prompts that never reached the provider (not timeouts)</span></span>
            <input type="checkbox" id="set-retry" ${s.autoRetry !== false ? 'checked' : ''} />
          </label>
        </section>

        <section class="set-card">
          <h3>Your data</h3>
          <p class="dim small">Everything lives in Chrome local storage — no servers, no telemetry. Export includes conversations, settings and custom workflows.</p>
          <div class="btn-row">
            <button id="set-export" class="ghost sm">⤓ Export JSON</button>
            <button id="set-import" class="ghost sm">⤒ Import JSON</button>
            <input type="file" id="set-import-file" accept="application/json,.json" hidden />
            <button id="set-clear" class="ghost sm danger-text">Clear all history</button>
          </div>
        </section>

        <section class="set-card">
          <h3>About</h3>
          <p class="dim small">
            <b>Unifi GPT</b> v1.0.0 — drives the official web UIs of your AI providers through your own
            logged-in browser sessions. No API keys, no middleman servers.
          </p>
          <p class="dim small">
            Built on code from
            <a href="https://github.com/TED-H-com/multi-ai-chat" target="_blank" rel="noopener">Multi-AI Chat</a>
            and
            <a href="https://github.com/ParkerCai/parallel-ai-extension" target="_blank" rel="noopener">parallel-ai-extension</a>
            (both MIT). Provider DOM automation can break when sites redesign — update the extension when that happens.
          </p>
        </section>
      </div>`;

    bind();
  }

  function bind() {
    el.querySelectorAll('input[name="behavior"]').forEach((radio) => {
      radio.addEventListener('change', async () => {
        try {
          const res = await req({ t: 'setSettings', patch: { actionBehavior: radio.value } });
          state.settings = res.settings;
          toast(radio.value === 'panel' ? 'Toolbar opens the side panel' : 'Toolbar opens the dashboard tab');
        } catch (e) {
          toast(e.message, 'err');
        }
      });
    });

    el.querySelector('#set-open-panel').addEventListener('click', async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.id !== undefined) await chrome.sidePanel.open({ tabId: tab.id });
        else toast('No active tab found', 'warn');
      } catch (e) {
        toast(e.message, 'err');
      }
    });

    el.querySelector('#set-open-tab').addEventListener('click', () => {
      chrome.tabs.create({ url: chrome.runtime.getURL('ui/app.html') });
    });

    el.querySelectorAll('input[data-provider]').forEach((cb) => {
      cb.addEventListener('change', async () => {
        try {
          const res = await req({
            t: 'setSettings',
            patch: { enabled: { ...(state.settings.enabled ?? {}), [cb.dataset.provider]: cb.checked } },
          });
          state.settings = res.settings;
        } catch (e) {
          toast(e.message, 'err');
        }
      });
    });

    el.querySelector('#set-retry').addEventListener('change', async (e) => {
      try {
        const res = await req({ t: 'setSettings', patch: { autoRetry: e.target.checked } });
        state.settings = res.settings;
      } catch (err) {
        toast(err.message, 'err');
      }
    });

    el.querySelector('#set-export').addEventListener('click', async () => {
      try {
        const res = await req({ t: 'export' });
        const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `unifi-gpt-export-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        toast('Export downloaded');
      } catch (e) {
        toast(e.message, 'err');
      }
    });

    el.querySelector('#set-import').addEventListener('click', () => {
      el.querySelector('#set-import-file').click();
    });
    el.querySelector('#set-import-file').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        const res = await req({ t: 'import', data });
        toast(`Imported ${res.imported} conversation(s)`);
        const stateRes = await req({ t: 'state' });
        state.settings = stateRes.settings;
        state.customWorkflows = stateRes.customWorkflows ?? [];
        render();
      } catch (err) {
        toast(`Import failed: ${err.message}`, 'err');
      }
    });

    el.querySelector('#set-clear').addEventListener('click', async () => {
      if (!confirm('Delete ALL saved conversations and runs? This cannot be undone.')) return;
      try {
        await req({ t: 'clearHistory' });
        toast('History cleared');
      } catch (e) {
        toast(e.message, 'err');
      }
    });
  }

  // Settings renders once on mount — live state events would clobber focus.
  render();
  return () => {
    disposed = true;
  };
}
