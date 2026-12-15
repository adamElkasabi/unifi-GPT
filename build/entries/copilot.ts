// Microsoft Copilot adapter for Unifi GPT.
// Framework adapted from Multi-AI Chat (MIT) — see NOTICE.
import { createContentScript } from '../mc-src/content/base';
import {
  createLoginDetector,
  createStopVisible,
  isVisible,
} from './helpers';

const INPUT_SELECTORS = [
  'textarea#userInput',
  'textarea[placeholder*="Ask"]',
  'textarea[placeholder*="message"]',
  'textarea',
  'div[contenteditable="true"][role="textbox"]',
];

const SEND_SELECTORS = [
  'button[aria-label="Submit"]',
  'button[aria-label="Send"]',
  'button[type="submit"]',
  'form button:has(svg)',
];

const STOP_SELECTORS = [
  'button[aria-label*="Stop" i]',
  'button[title*="Stop" i]',
  'button[class*="stop" i]',
];

const RESPONSE_SELECTORS = [
  '[data-content="ai-message"]',
  '[data-message-author-role="assistant"]',
  '.response-message-content',
  '.cib-message-main .text-message-content',
  '.ac-textBlock',
];

const USER_SELECTORS = [
  '[data-content="user-message"]',
  '.user-message-content',
];

function isAssistantResponse(el: Element): boolean {
  return !el.closest('[data-content="user-message"], .user-message-content, [class*="user-query"]');
}

createContentScript({
  provider: 'copilot' as never,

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
