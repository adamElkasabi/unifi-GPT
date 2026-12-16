# ◈ Unifi GPT

A **standalone Chrome extension** that turns your existing, logged-in AI web
sessions — **ChatGPT, Claude, Gemini, Grok, DeepSeek, Kimi, Qwen, Perplexity,
Copilot, Mistral** — into one command center:

- 💬 **Send prompts to any / all providers** from one composer (single chat or
  side-by-side broadcast)
- ⚙️ **Autonomous multi-model workflows** — Debate, Consult, an 8-step Coding
  pipeline, Roundtables, and a custom chain builder that pipes outputs between
  providers (`{{prev}}`, `{{step:id}}`)
- 🗂 **Searchable history** — full-text search (English + CJK) over every
  conversation and workflow run, with filters, transcripts, export/import
- ◧ **Its own tab *and* a side panel** — pick what the toolbar button does
  (Settings → Toolbar behavior), open either one any time
- 🚫 **No APIs, no local server, no keys** — prompts are typed into the real
  provider websites through your own browser sessions; answers are read back
  out of the page

## Install (load unpacked)

1. Clone or download this repository.
2. Open `chrome://extensions/`, enable **Developer mode** (top right).
3. Click **Load unpacked** and select this folder (the one containing
   `manifest.json`).
4. Pin the **Unifi GPT** icon. Click it to open the **side panel**
   (or the **dashboard tab**, depending on your setting —
   `Ctrl/Cmd+Shift+U` works too).
5. Open each provider you want to use and **log in once** — the extension
   reuses those sessions.

> Provider tabs: the extension finds tabs you already have open, or opens new
> ones as needed. The rail shows live status per provider
> (● ready · ● needs login · ● loading · ○ closed).

## Using it

| Area | What it does |
| --- | --- |
| **Chat** | Pick one provider to chat, or several to broadcast the same prompt and compare answers. Streaming responses appear live. `Enter` sends, `Shift+Enter` newline. |
| **History** | Type to search everything you've ever sent (titles + full transcripts). Filter by type/provider, open a run to read the full transcript, copy or delete it. |
| **Workflows** | Give the task once, configure roles (who plays Pro/Con/Judge…), hit Run. The worker drives each provider tab serially or in parallel, feeds earlier answers into later prompts, and records every step. **Resume** survives worker restarts; **Stop** cancels. Custom workflows chain arbitrary steps. |
| **Settings** | Toolbar behavior (side panel vs dashboard tab), provider enable/disable, auto-retry, export/import/clear your local data. |

### Workflow presets

- **⚡ Broadcast** — one prompt → all selected providers in parallel
- **⚔️ Debate** — Pro → Con → Judge → Synthesis (4 different models)
- **🔍 Consult** — two independent answers → expert review → final answer
- **💻 Coding** — spec → spec review → code v1 → code review → tests →
  code v2 → acceptance → final (8 autonomous steps)
- **🔄 Roundtable** — N rounds × 4 models, each speaker sees the whole table
- **🛠 Custom** — any providers in any order, templates with `{{input}}`,
  `{{prev}}`, `{{step:id}}`

## Architecture

```
manifest.json            MV3: side panel + dashboard tab + content scripts
background.js            Service worker: tab ownership, prompt delivery,
                         response waiters, workflow engine, history, search
content/*.js             Per-provider page adapters (drive the real DOM)
  ├ chatgpt|claude|gemini|grok.js   (from Multi-AI Chat, MIT)
  └ deepseek|kimi|qwen|perplexity|copilot|mistral.js
                         (Multi-AI Chat framework + selector configs)
shared/                  Pure modules: provider registry, search index,
                         workflow templates, error decoding (unit-tested)
ui/                      Vanilla ES-module app — identical code serves the
                         side panel and the full dashboard tab
build/                   Adapter sources for `npm run build:bridge`
tests/                   Node test suite incl. a mocked end-to-end run
```

- **No build step is required to install** — `content/*.js` ships compiled.
- **Hard-navigation recovery:** some providers switch to the conversation URL
  with a real page load after the first send, destroying the content script's
  in-flight request. The worker notices the navigation, waits for the new
  document, and collects the finished answer straight from the page DOM —
  decided purely from page state (new response text present + provider
  idle), never from elapsed-time windows.
- **Unconfirmed-send recovery:** if a provider accepts the prompt but the
  page never confirms it, the worker checks the composer — a stuck draft
  triggers an automatic re-send, while a submitted prompt is watched on the
  page until the answer settles.
- **Live streaming with finish detection:** while a step waits for the
  answer, the worker mirrors the provider's response area into the run
  panel every second — answers appear as they type, and the step
  completes the moment the provider's busy/stop indicator disappears.
  Completion is decided purely from that page state, never from a
  stability timer, so a paused stream stays unfinished while the
  provider is still generating — even if the content script's own
  completion event never arrives.
- **Stops keep the partial answer:** cancelling a run preserves whatever
  the provider has rendered so far (in the run panel *and* history) and
  sends a real stop to the page; a composer stuck on
  "response in progress" is cleared automatically before the next send.
- **Retries attach, never duplicate:** if a retry finds its prompt
  already sitting on the page, it waits for that answer instead of
  sending the prompt a second time.
- **Sends never steal focus:** prompts are dispatched to provider tabs in
  the background, newly opened provider tabs do not activate, and they are
  collected into a single collapsed **Unifi GPT** tab group so the tab
  strip stays clean.
- **Development:** `npm test` (unit + mocked e2e), `npm run check`,
  `npm run build:bridge` (recompile adapters after editing `build/entries`).

## Privacy & limits

- Everything is stored in `chrome.storage.local` on your machine
  (conversations are capped at 400; export any time).
- Prompts go **directly** to the provider websites you select — same as
  typing them yourself. Nothing is sent anywhere else.
- Page automation can break when a provider redesigns its site; the adapters
  use layered selector fallbacks, but expect to update the extension after
  major redesigns. Automated use may be subject to each provider's terms —
  use accounts you're authorized to use.

## Credits

Built on code from **[Multi-AI Chat](https://github.com/TED-H-com/multi-ai-chat)**
and **[parallel-ai-extension](https://github.com/ParkerCai/parallel-ai-extension)**
(both MIT) — see [NOTICE](./NOTICE) for exactly what was reused.
