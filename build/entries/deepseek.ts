// DeepSeek adapter for Unifi GPT.
// Framework adapted from Multi-AI Chat (MIT); selectors contributed by
// parallel-ai-extension (MIT) — see NOTICE.
import { createContentScript } from '../mc-src/content/base';
import {
  createLoginDetector,
  createStopVisible,
  isVisible,
} from './helpers';

const INPUT_SELECTORS = [
  'textarea[placeholder="How can I help you?"]',
  'textarea.ds-scroll-area',
  'textarea[class*="ds-"]',
  'textarea',
];

const SEND_SELECTORS = [
  'button[aria-label="Send"]',
  'button[aria-label="Send message"]',
  'button[type="submit"]',
  'form button:has(svg)',
];

const STOP_SELECTORS = [
  'button[aria-label="Stop generating"]',
  'button[aria-label="Stop"]',
  'button[aria-label*="stop" i]',
  'button[class*="stop" i]',
];

const RESPONSE_SELECTORS = [
  '[data-role="assistant"] .ds-markdown',
  '[class*="assistant"] .ds-markdown',
  '.ds-markdown',
];

const USER_SELECTORS = [
  '.ds-user-message',
  '[class*="user-message"]',
];

function isAssistantResponse(el: Element): boolean {
  return !el.closest('[class*="user"], [data-role="user"]');
}

createContentScript({
  provider: 'deepseek' as never,

  inputSelectors: INPUT_SELECTORS,
  requireVisibleInput: true,

  sendButtonSelectors: SEND_SELECTORS,
  sendButtonFilter: (el) => el.matches('button, [role="button"], form button[type="submit"]')
    && isVisible(el),

  userMessageSelectors: USER_SELECTORS,
  sendConfirmation: 'heuristic',

  responseSelectors: RESPONSE_SELECTORS,
  responseTracking: 'semantic-latest',
  responseFilter: isAssistantResponse,

  stopButtonSelectors: STOP_SELECTORS,

  loginDetector: createLoginDetector(INPUT_SELECTORS),
  loggedOutDetector: () => {
    const detector = createLoginDetector(INPUT_SELECTORS);
    return detector() === false;
  },

  isThinking: createStopVisible(STOP_SELECTORS),

  doneDelay: 4000,
  chunkDebounce: 600,
});
