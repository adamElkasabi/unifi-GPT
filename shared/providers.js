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
  },
  {
    id: 'claude',
    name: 'Claude',
    color: '#d97706',
    hosts: ['claude.ai'],
    home: 'https://claude.ai/',
    newChat: 'https://claude.ai/new',
    script: 'content/claude.js',
  },
  {
    id: 'gemini',
    name: 'Gemini',
    color: '#4285f4',
    hosts: ['gemini.google.com'],
    home: 'https://gemini.google.com/app',
    newChat: 'https://gemini.google.com/app',
    script: 'content/gemini.js',
  },
  {
    id: 'grok',
    name: 'Grok',
    color: '#e11d48',
    hosts: ['grok.com', 'x.ai'],
    home: 'https://grok.com/',
    newChat: 'https://grok.com/',
    script: 'content/grok.js',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    color: '#4d6bfe',
    hosts: ['chat.deepseek.com'],
    home: 'https://chat.deepseek.com/',
    newChat: 'https://chat.deepseek.com/',
    script: 'content/deepseek.js',
  },
  {
    id: 'kimi',
    name: 'Kimi',
    color: '#121212',
    hosts: ['kimi.com', 'kimi.moonshot.cn'],
    home: 'https://www.kimi.com/',
    newChat: 'https://www.kimi.com/',
    script: 'content/kimi.js',
  },
  {
    id: 'qwen',
    name: 'Qwen',
    color: '#615ced',
    hosts: ['chat.qwen.ai'],
    home: 'https://chat.qwen.ai/',
    newChat: 'https://chat.qwen.ai/',
    script: 'content/qwen.js',
  },
  {
    id: 'perplexity',
    name: 'Perplexity',
    color: '#20b8cd',
    hosts: ['perplexity.ai'],
    home: 'https://www.perplexity.ai/',
    newChat: 'https://www.perplexity.ai/',
    script: 'content/perplexity.js',
  },
  {
    id: 'copilot',
    name: 'Copilot',
    color: '#0078d4',
    hosts: ['copilot.microsoft.com'],
    home: 'https://copilot.microsoft.com/',
    newChat: 'https://copilot.microsoft.com/',
    script: 'content/copilot.js',
  },
  {
    id: 'mistral',
    name: 'Mistral',
    color: '#ff7000',
    hosts: ['chat.mistral.ai'],
    home: 'https://chat.mistral.ai/',
    newChat: 'https://chat.mistral.ai/',
    script: 'content/mistral.js',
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
