// Shared helpers for Unifi GPT provider adapters.
// Adapter framework adapted from Multi-AI Chat (MIT) — see NOTICE.

export function isVisible(element: Element): boolean {
  if (!(element instanceof HTMLElement)) return true;
  const style = window.getComputedStyle(element);
  return style.display !== 'none' && style.visibility !== 'hidden'
    && !(style.opacity !== '' && Number(style.opacity) === 0)
    && element.getClientRects().length > 0;
}

export function queryAll(selectors: readonly string[]): Element[] {
  const list = Array.from(document.querySelectorAll(selectors.join(', ')));
  return list;
}

/** True when any element matching the selectors is visible. */
export function anyVisible(selectors: readonly string[]): boolean {
  return queryAll(selectors).some(isVisible);
}

/**
 * Generic logged-out detection: a visible control whose label says
 * sign in / log in / register (English or Chinese).
 */
const LOGGED_OUT_PATTERN = /^(sign\s?in|log\s?in|login|register|create (an )?account|登录|登入|注册|註冊|立即登录)$/i;

export function genericLoggedOutVisible(): boolean {
  const candidates = document.querySelectorAll(
    'a, button, [role="button"], [role="menuitem"]',
  );
  for (const candidate of candidates) {
    if (!(candidate instanceof HTMLElement) || !isVisible(candidate)) continue;
    const label = (candidate.textContent ?? '').trim().replace(/\s+/g, ' ');
    if (label.length > 0 && label.length <= 30 && LOGGED_OUT_PATTERN.test(label)) return true;
  }
  return false;
}

/**
 * Three-state login detector: false when an explicit sign-in control is
 * visible, true when a usable composer is present, null otherwise (unknown —
 * hydration in progress or unrecognized markup).
 */
export function createLoginDetector(inputSelectors: readonly string[], inputFilter?: (el: Element) => boolean) {
  return (): boolean | null => {
    if (genericLoggedOutVisible()) return false;
    const inputs = queryAll(inputSelectors).filter(isVisible);
    const usable = inputFilter ? inputs.some((el) => inputFilter(el)) : inputs.length > 0;
    return usable ? true : null;
  };
}

/** Stop/generation control visibility, used for isThinking(). */
export function createStopVisible(stopSelectors: readonly string[]) {
  return (): boolean => anyVisible(stopSelectors);
}

/** Resolve the first matching, visible, enabled element from a selector list. */
export function firstEnabled(selectors: readonly string[]): Element | null {
  for (const selector of selectors) {
    let matches: Element[];
    try {
      matches = Array.from(document.querySelectorAll(selector));
    } catch {
      continue;
    }
    for (const el of matches) {
      if (!isVisible(el)) continue;
      if (el instanceof HTMLButtonElement || el instanceof HTMLInputElement) {
        if (el.disabled) continue;
      }
      if (el.getAttribute('aria-disabled') === 'true') continue;
      return el;
    }
  }
  return null;
}
