import type { ParseMode } from './config.ts';
import { defaultUpstreamBytes, megabytes, readLimited, type ByteBudget } from './limits.ts';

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

/**
 * The status the app gets for each failure. An upstream that failed gives 502, and running out
 * of time gives 504. 499 is for metrics only: the caller has gone, so no app sees it.
 */
export const failureStatus: { readonly [code in StepErrorCode | RouteErrorCode]: number } = {
  upstream_status: 502,
  upstream_unreachable: 502,
  upstream_invalid_response: 502,
  upstream_too_large: 502,
  upstream_auth_failed: 502,
  missing_value: 502,
  invalid_value: 502,
  empty_response: 502,
  upstream_timeout: 504,
  budget_exceeded: 504,
  cancelled: 499,
};

/** Why a step failed, with the upstream's status when it answered. */
export type StepError = { readonly code: StepErrorCode; readonly message: string; readonly status?: number };

/** Why a route failed: a step's error, or one of the route's own. */
export type RouteError = StepError | { readonly code: RouteErrorCode; readonly message: string };

export type StepRead = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: StepError };

/**
 * How to read an answer: as JSON (the default) or text, the most bytes it may hold, and the budget it shares with the
 * request's other upstream answers.
 */
export type ReadOptions = { readonly parse?: ParseMode; readonly maxBytes?: number; readonly budget?: ByteBudget };

/**
 * Reads what an upstream answered. Under `parse: json`, a 2xx body is parsed as JSON whatever its
 * content type, and an empty or blank body gives no value; a body that isn't JSON fails. Under `parse: text`,
 * the body is the value, as written. Any other status fails, and its body is cancelled unread. A body
 * over `maxBytes`, or over what is left of `budget`, fails without being read whole.
 */
export async function readResponse(response: Response, { parse = 'json', maxBytes = defaultUpstreamBytes, budget }: ReadOptions = {}): Promise<StepRead> {
  const { status } = response;
  if (status < 200 || status > 299) {
    await response.body?.cancel().catch(() => {});
    return { ok: false, error: { code: 'upstream_status', message: `the upstream answered ${status}`, status } };
  }
  let text: string;
  try {
    const read = await readLimited(response, maxBytes, budget);
    if (!read.ok) {
      const message = read.over === 'budget' && budget !== undefined
        ? `the upstreams' responses to this request are over ${megabytes(budget.total)} together`
        : `the upstream's response is over ${megabytes(maxBytes)}`;
      return { ok: false, error: { code: 'upstream_too_large', message, status } };
    }
    text = read.text;
  } catch {
    return { ok: false, error: { code: 'upstream_invalid_response', message: "the upstream's response couldn't be read", status } };
  }
  if (parse === 'text') return { ok: true, value: text };
  if (text.trim() === '') return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, error: { code: 'upstream_invalid_response', message: "the upstream didn't send JSON", status } };
  }
}

export function isJson(contentType: string | null): boolean {
  const type = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  return type === 'application/json' || type.endsWith('+json');
}
