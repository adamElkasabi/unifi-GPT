// Kimi adapter for Unifi GPT.
// Framework adapted from Multi-AI Chat (MIT); selectors contributed by
// parallel-ai-extension (MIT) — see NOTICE.
import { createContentScript } from '../mc-src/content/base';
import {
  createLoginDetector,
  createStopVisible,
  isVisible,
} from './helpers';

const INPUT_SELECTORS = [
  '.chat-input-editor',
  'div[contenteditable="true"].chat-input-editor',
  'div.chat-input-editor[contenteditable]',
  'div[contenteditable="true"][role="textbox"]',
  'textarea',
];

const SEND_SELECTORS = [
  '.send-button-container:not(.disabled)',
  'button[aria-label*="Send"]',
  'button[aria-label*="发送"]',
  'button[type="submit"]',
  'form button:has(svg)',
];

const STOP_SELECTORS = [
  'button[aria-label*="Stop" i]',
  'button[aria-label*="Cancel" i]',
  'button[title*="Stop" i]',
  'div[role="button"][aria-label*="Stop" i]',
  '[class*="stop" i][role="button"]',
];

const RESPONSE_SELECTORS = [
  '[data-role="assistant"]',
  '[data-testid="message"][data-role="assistant"]',
  '[class*="msg-content"]',
  '[class*="message-content"]',
  '.markdown',
];

const USER_SELECTORS = [
  '[data-role="user"]',
  '[class*="user-message"]',
];

function isAssistantResponse(el: Element): boolean {
  return !el.closest('[data-role="user"], [class*="user-message"], [class*="user-input"]');
}

createContentScript({
  provider: 'kimi' as never,

  inputSelectors: INPUT_SELECTORS,
  requireVisibleInput: true,
  inputFilter: (el) => el.matches('.chat-input-editor, textarea, [contenteditable="true"]')
    && isVisible(el),

  sendButtonSelectors: SEND_SELECTORS,
  sendButtonFilter: (el) => isVisible(el)
    && !el.matches('[disabled], [aria-disabled="true"], .disabled')
    && !String(el.className).includes('disabled'),

  userMessageSelectors: USER_SELECTORS,
  sendConfirmation: 'heuristic',

  responseSelectors: RESPONSE_SELECTORS,
  responseTracking: 'semantic-latest',
  responseFilter: isAssistantResponse,

  stopButtonSelectors: STOP_SELECTORS,

  loginDetector: createLoginDetector(INPUT_SELECTORS),
  loggedOutDetector: () => createLoginDetector(INPUT_SELECTORS)() === false,

  isThinking: createStopVisible(STOP_SELECTORS),

  doneDelay: 4000,
  chunkDebounce: 600,
});
