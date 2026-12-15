// Mistral Le Chat adapter for Unifi GPT.
// Framework adapted from Multi-AI Chat (MIT) — see NOTICE.
import { createContentScript } from '../mc-src/content/base';
import {
  createLoginDetector,
  createStopVisible,
  isVisible,
} from './helpers';

const INPUT_SELECTORS = [
  'textarea[placeholder*="Ask"]',
  'textarea[placeholder*="message"]',
  'textarea',
  '.ProseMirror[contenteditable="true"]',
  'div[contenteditable="true"][role="textbox"]',
];

const SEND_SELECTORS = [
  'button[aria-label="Send"]',
  'button[aria-label="Send message"]',
  'button[type="submit"]',
  'form button:has(svg)',
];

const STOP_SELECTORS = [
  'button[aria-label*="Stop" i]',
  'button[title*="Stop" i]',
  'button[class*="stop" i]',
];

const RESPONSE_SELECTORS = [
  '[data-testid="message"]',
  '[class*="message-content"]',
  '.markdown-container',
  '[class*="assistant"] .prose',
];

const USER_SELECTORS = [
  '[data-testid="user-message"]',
  '[class*="user-message"]',
];

function isAssistantResponse(el: Element): boolean {
  return !el.closest('[class*="user"], [data-role="user"]');
}

createContentScript({
  provider: 'mistral' as never,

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
