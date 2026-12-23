import { defaultUpstreamBytes, megabytes, readLimited } from './limits.ts';

/** The ways a step can fail. */
export type StepErrorCode =
  | 'upstream_status'
  | 'upstream_timeout'
  | 'upstream_unreachable'
  | 'upstream_invalid_response'
  | 'upstream_too_large'
  | 'upstream_auth_failed'
  | 'missing_value'
  | 'invalid_value';

/** The ways a route can fail by itself, with no step to blame. */
export type RouteErrorCode = 'budget_exceeded' | 'cancelled' | 'empty_response';

/** Why a step failed, with the upstream's status when it answered. */
export type StepError = { readonly code: StepErrorCode; readonly message: string; readonly status?: number };

/** Why a route failed: a step's error, or one of the route's own. */
export type RouteError = StepError | { readonly code: RouteErrorCode; readonly message: string };

export type StepRead = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: StepError };

/**
 * Reads what an upstream answered. A 2xx with a JSON content type is parsed, an empty body gives no value,
 * and other content gives its text. Any other status fails, and its body is cancelled unread. A body
 * over `maxBytes` fails without being read whole.
 */
export async function readResponse(response: Response, maxBytes = defaultUpstreamBytes): Promise<StepRead> {
  const { status } = response;
  if (status < 200 || status > 299) {
    await response.body?.cancel().catch(() => {});
    return { ok: false, error: { code: 'upstream_status', message: `the upstream answered ${status}`, status } };
  }
  let text: string;
  try {
    const read = await readLimited(response, maxBytes);
    if (!read.ok) return { ok: false, error: { code: 'upstream_too_large', message: `the upstream's response is over ${megabytes(maxBytes)}`, status } };
    text = read.text;
  } catch {
    return { ok: false, error: { code: 'upstream_invalid_response', message: "the upstream's response couldn't be read", status } };
  }
  if (text === '') return { ok: true, value: undefined };
  if (!isJson(response.headers.get('content-type'))) return { ok: true, value: text };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, error: { code: 'upstream_invalid_response', message: 'the upstream sent invalid JSON', status } };
  }
}

export function isJson(contentType: string | null): boolean {
  const type = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  return type === 'application/json' || type.endsWith('+json');
}
