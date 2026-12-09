import type { RequestInput } from '../lib/http.js';
import type { BeforeCreateRequestContext, Hooks } from './types.js';

function normalizeAttributionHeaders(
  _hookCtx: BeforeCreateRequestContext,
  input: RequestInput,
): RequestInput {
  const headers = new Headers(input.options?.headers);
  const legacyTitle = headers.get('X-Title');
  const legacyReferer = headers.get('HTTP-Referer');
  if (!headers.has('X-Melara-App-Name') && legacyTitle !== null) {
    headers.set('X-Melara-App-Name', legacyTitle);
  }
  if (!headers.has('X-Melara-App-Url') && legacyReferer !== null) {
    headers.set('X-Melara-App-Url', legacyReferer);
  }
  if (legacyTitle !== null) {
    headers.delete('X-Title');
  }
  if (legacyReferer !== null) {
    headers.delete('HTTP-Referer');
  }
  return {
    ...input,
    options: {
      ...input.options,
      headers,
    },
  };
}

export function initHooks(hooks: Hooks) {
  hooks.registerBeforeCreateRequestHook({
    beforeCreateRequest: normalizeAttributionHeaders,
  });
}
