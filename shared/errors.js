// Unifi GPT — decode the structured i18n errors emitted by the provider
// content scripts (adapted from Multi-AI Chat, MIT — see NOTICE).
// Content errors look like: [Error: i18n:{"key":"error.timeout","params":{...}}]

const MESSAGES = {
  'error.empty_message': 'Nothing to send — the prompt was empty.',
  'error.response_in_progress': '{provider} is still generating a response. Wait for it to finish or press Stop.',
  'error.not_ready': '{provider} is not ready — its chat composer was not found (site may be loading, logged out, or redesigned).',
  'error.timeout': '{provider} did not finish within {seconds} seconds.',
  'error.no_response_text': '{provider} returned an empty response.',
  'error.tab_closed': 'The {provider} tab was closed.',
  'error.reloaded': 'The {provider} tab reloaded mid-request.',
  'error.navigated_away': 'The {provider} tab navigated away mid-request.',
  'error.send_unconfirmed': 'Could not confirm delivery to {provider}.',
  'error.existing_draft': '{provider} already had a different draft in its composer.',
  'error.worker_stopped': 'The extension worker restarted mid-run.',
  'error.unstructured_provider_error': '{provider} reported an unknown error.',
  'error.not_logged_in': 'You are not logged in to {provider}.',
};

/**
 * Turn a raw error payload into a human message.
 * @param {string} raw  e.g. "[Error: i18n:{...}]" or "plain text"
 * @param {(id: string) => string} [nameOf] provider id -> display name
 * @returns {string}
 */
export function decodeProviderError(raw, nameOf) {
  let text = String(raw ?? '').trim();
  text = text.replace(/^\[Error:\s*/i, '').replace(/\]$/, '').replace(/^Error:\s*/i, '');
  const i18nAt = text.indexOf('i18n:');
  if (i18nAt >= 0) {
    try {
      const json = text.slice(i18nAt + 5);
      const parsed = JSON.parse(json);
      const template = MESSAGES[parsed.key];
      if (template) {
        const params = parsed.params ?? {};
        const resolved = { ...params };
        if (resolved.provider && nameOf) resolved.provider = nameOf(resolved.provider) ?? resolved.provider;
        return template.replace(/\{(\w+)\}/g, (m, k) => (resolved[k] !== undefined ? String(resolved[k]) : m));
      }
      return parsed.key;
    } catch {
      /* fall through to raw text */
    }
  }
  return text || 'Unknown error';
}

/** True when a RESPONSE_DONE payload encodes a failure rather than an answer. */
export function isErrorPayload(payload) {
  const text = String(payload ?? '').trim();
  return /^\[?Error[:\s]/i.test(text) || text.startsWith('i18n:');
}
