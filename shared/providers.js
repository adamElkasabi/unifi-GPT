// Unifi GPT — provider registry (shared between background and UI).

/**
 * @typedef {Object} ProviderDef
 * @property {string} id          stable id, also the content-script file name
 * @property {string} name        display name
 * @property {string} color       brand-ish accent color
 * @property {string[]} hosts     hostnames owned by this provider
 * @property {string} home        URL used to open/focus the provider
 * @property {string} newChat     URL that starts a fresh chat
 * @property {string} script      content script path (relative to extension root)
 */

/** @type {ProviderDef[]} */
export const PROVIDERS = [
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    color: '#10a37f',
    hosts: ['chatgpt.com', 'chat.openai.com'],
    home: 'https://chatgpt.com/',
    newChat: 'https://chatgpt.com/',
    script: 'content/chatgpt.js',
    selectors: {
      input: ['#prompt-textarea', '.ProseMirror[contenteditable="true"][data-composer-markdown]'],
      response: ['[data-message-author-role="assistant"]', '[data-testid="assistant-message"]', '[data-testid^="conversation-turn-"]'],
      stop: ['button[data-testid="stop-button"]', '[data-testid="composer-stop-button"]', 'button[aria-label*="Stop" i]'],
      userMessage: ["[data-message-author-role=\"user\"]", "[data-user-message-bubble] [data-search-result-target]"],
    },
  },
  {
    id: 'claude',
    name: 'Claude',
    color: '#d97706',
    hosts: ['claude.ai'],
    home: 'https://claude.ai/',
    newChat: 'https://claude.ai/new',
    script: 'content/claude.js',
    selectors: {
      input: ['.ProseMirror[contenteditable="true"]', 'div[contenteditable="true"].ProseMirror'],
      response: ['[data-testid="assistant-message"] [data-transcript-engine-root]', '[data-testid="assistant-message"] [data-perf-reply-text]', '.font-claude-response', '.font-claude-message'],
      stop: ['button[aria-label="Stop response"]', 'button[aria-label*="Stop" i]'],
      userMessage: ["[data-testid=\"user-message\"]"],
    },
  },
  {
    id: 'gemini',
    name: 'Gemini',
    color: '#4285f4',
    hosts: ['gemini.google.com'],
    home: 'https://gemini.google.com/app',
    newChat: 'https://gemini.google.com/app',
    script: 'content/gemini.js',
    selectors: {
      input: ['.ql-editor'],
      response: ['.model-response-text .markdown', '.model-response-text', 'model-response .markdown', 'model-response message-content', '.response-content .markdown'],
      stop: ['button[aria-label="Stop response"]', 'button[mattooltip="Stop response"]', 'button[aria-label*="Stop" i]'],
      userMessage: ["user-query .query-text", "user-query .user-query-text", "user-query .query-content", "user-query .markdown", "user-query", "[data-test-id=\"user-query\"]"],
    },
  },
  {
    id: 'grok',
    name: 'Grok',
    color: '#e11d48',
    hosts: ['grok.com', 'x.ai'],
    home: 'https://grok.com/',
    newChat: 'https://grok.com/',
    script: 'content/grok.js',
    selectors: {
      input: ['.tiptap', '.ProseMirror', 'textarea'],
      response: ['[data-testid="assistant-message"]', '.response-content-markdown', '.message-bubble.assistant'],
      stop: ['button[aria-label="Stop generating"]', 'button[aria-label*="Stop" i]'],
      userMessage: ["[data-testid=\"user-message\"]"],
    },
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    color: '#4d6bfe',
    hosts: ['chat.deepseek.com'],
    home: 'https://chat.deepseek.com/',
    newChat: 'https://chat.deepseek.com/',
    script: 'content/deepseek.js',
    selectors: {
      input: ['textarea.ds-scroll-area', 'textarea[class*="ds-"]', 'textarea'],
      response: ['[data-role="assistant"] .ds-markdown', '[class*="assistant"] .ds-markdown', '.ds-markdown'],
      stop: ['button[aria-label="Stop generating"]', 'button[aria-label*="stop" i]'],
      userMessage: [".ds-user-message", "[class*=\"user-message\"]"],
    },
  },
  {
    id: 'kimi',
    name: 'Kimi',
    color: '#121212',
    hosts: ['kimi.com', 'kimi.moonshot.cn'],
    home: 'https://www.kimi.com/',
    newChat: 'https://www.kimi.com/',
    script: 'content/kimi.js',
    selectors: {
      input: ['.chat-input-editor', 'div[contenteditable="true"][role="textbox"]', 'textarea'],
      response: ['[data-role="assistant"]', '[class*="msg-content"]', '[class*="message-content"]'],
      stop: ['button[aria-label*="Stop" i]', 'div[role="button"][aria-label*="Stop" i]'],
      userMessage: ["[data-role=\"user\"]", "[class*=\"user-message\"]"],
    },
  },
  {
    id: 'qwen',
    name: 'Qwen',
    color: '#615ced',
    hosts: ['chat.qwen.ai'],
    home: 'https://chat.qwen.ai/',
    newChat: 'https://chat.qwen.ai/',
    script: 'content/qwen.js',
    selectors: {
      input: ['textarea[placeholder*="Qwen"]', 'textarea'],
      response: ['[data-testid="message-content"]', '[class*="message-content"]', '.markdown-body'],
      stop: ['button[aria-label*="Stop" i]', 'button[class*="stop" i]'],
      userMessage: ["[data-testid=\"user-message\"]", "[class*=\"user-message\"]"],
    },
  },
  {
    id: 'perplexity',
    name: 'Perplexity',
    color: '#20b8cd',
    hosts: ['perplexity.ai'],
    home: 'https://www.perplexity.ai/',
    newChat: 'https://www.perplexity.ai/',
    script: 'content/perplexity.js',
    selectors: {
      input: ['textarea[placeholder*="Ask"]', 'textarea'],
      response: ['[data-testid="markdown"]', '.answer-content .prose', '.prose'],
      stop: ['button[aria-label*="Stop" i]'],
      userMessage: ["[data-testid=\"user-query\"]", "[class*=\"query\"]"],
    },
  },
  {
    id: 'copilot',
    name: 'Copilot',
    color: '#0078d4',
    hosts: ['copilot.microsoft.com'],
    home: 'https://copilot.microsoft.com/',
    newChat: 'https://copilot.microsoft.com/',
    script: 'content/copilot.js',
    selectors: {
      input: ['textarea', 'div[contenteditable="true"][role="textbox"]'],
      response: ['[data-content="ai-message"]', '.response-message-content', '.ac-textBlock'],
      stop: ['button[aria-label*="Stop" i]'],
      userMessage: ["[data-content=\"user-message\"]", ".user-message-content"],
    },
  },
  {
    id: 'mistral',
    name: 'Mistral',
    color: '#ff7000',
    hosts: ['chat.mistral.ai'],
    home: 'https://chat.mistral.ai/',
    newChat: 'https://chat.mistral.ai/',
    script: 'content/mistral.js',
    selectors: {
      input: ['textarea', '.ProseMirror[contenteditable="true"]'],
      response: ['[data-testid="message"]', '[class*="message-content"]', '.markdown-container'],
      stop: ['button[aria-label*="Stop" i]'],
      userMessage: ["[data-testid=\"user-message\"]", "[class*=\"user-message\"]"],
    },
  },
];

export const PROVIDER_IDS = PROVIDERS.map((p) => p.id);

/** @type {Record<string, ProviderDef>} */
export const PROVIDER_BY_ID = Object.fromEntries(PROVIDERS.map((p) => [p.id, p]));

/**
 * Resolve a provider from a tab URL.
 * @param {string|undefined} url
 * @returns {ProviderDef|null}
 */
export function providerForUrl(url) {
  if (!url) return null;
  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  for (const provider of PROVIDERS) {
    if (provider.hosts.some((h) => host === h || host.endsWith(`.${h}`))) return provider;
  }
  return null;
}

/** Matches pattern list for the manifest content_scripts / host_permissions. */
export function providerUrlMatches() {
  return PROVIDERS.flatMap((p) => p.hosts.flatMap((h) => [`https://${h}/*`, `https://*.${h}/*`]));
}
