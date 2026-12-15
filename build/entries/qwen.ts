// Qwen (ChatQwen) adapter for Unifi GPT.
// Framework adapted from Multi-AI Chat (MIT); selectors contributed by
// parallel-ai-extension (MIT) — see NOTICE.
import { createContentScript } from '../mc-src/content/base';
import {
  createLoginDetector,
  createStopVisible,
  isVisible,
} from './helpers';

const INPUT_SELECTORS = [
  'textarea[placeholder*="Qwen"]',
  'textarea[placeholder*="Ask"]',
  'textarea[aria-label*="Ask"]',
  'textarea',
  '.ProseMirror[contenteditable="true"]',
  'div[contenteditable="true"][role="textbox"]',
];

const SEND_SELECTORS = [
  'button[class*="send" i]',
  'button[aria-label="Send"]',
  'button[aria-label="Send message"]',
  'button[aria-label*="send" i]',
  'button[title*="send" i]',
  'button[type="submit"]',
  '[role="button"][aria-label*="send" i]',
  'form button:has(svg)',
];

const STOP_SELECTORS = [
  'button[aria-label*="Stop" i]',
  'button[aria-label*="Cancel" i]',
  'button[title*="Stop" i]',
  'button[class*="stop" i]',
  'button[class*="pause" i]',
];

const RESPONSE_SELECTORS = [
  '[data-testid="message-content"]',
  '[class*="message-content"]',
  '[class*="assistant"] .markdown',
  '.markdown-body',
];

const USER_SELECTORS = [
  '[data-testid="user-message"]',
  '[class*="user-message"]',
];

function isAssistantResponse(el: Element): boolean {
  return !el.closest('[class*="user"], [data-role="user"]');
}

createContentScript({
  provider: 'qwen' as never,

  inputSelectors: INPUT_SELECTORS,
  requireVisibleInput: true,

  sendButtonSelectors: SEND_SELECTORS,
  sendButtonFilter: (el) => isVisible(el)
    && !el.matches('[disabled], [aria-disabled="true"]'),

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
