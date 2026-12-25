/** The most a request's body may hold: 1 MB. */
export const defaultRequestBytes = 1_000_000;

/** The most an upstream's response body may hold: 5 MB. */
export const defaultUpstreamBytes = 5_000_000;

/**
 * The most all of one request's upstream response bodies may hold together: 16 MB. A route can run up to 20 steps at
 * once, each allowed 5 MB, so without this one request could hold 100 MB, near a Workers isolate's whole memory.
 */
export const defaultTotalUpstreamBytes = 16_000_000;

/**
 * Bytes that several reads share, such as every upstream response of one request. Each read takes from it what it
 * reads, so the reads together can't pass `total`. Bytes stay taken after a read ends: the budget bounds what one
 * request reads in all, retries included.
 */
export type ByteBudget = { readonly total: number; remaining: number };

export function byteBudget(total: number): ByteBudget {
  return { total, remaining: total };
}

/** Which limit a refused body passed: its own, or the budget it shares with other reads. */
export type LimitedRead = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly over: 'limit' | 'budget' };

/**
 * Reads a body as UTF-8 text, refusing it when it holds more than `limit` bytes, or more than is left of `budget`.
 * A `content-length` over either is refused before reading; otherwise the bytes are counted as they arrive and the
 * stream is cancelled once they pass one, so a body that lies about its length, or gives none, can't be read whole.
 * Errors reading the stream are thrown.
 */
export async function readLimited(message: Request | Response, limit: number, budget?: ByteBudget): Promise<LimitedRead> {
  const length = message.headers.get('content-length');
  const declared = length === null ? NaN : Number(length);
  const refuse = async (over: 'limit' | 'budget', cancel: () => Promise<void>): Promise<LimitedRead> => {
    await cancel().catch(() => {});
    return { ok: false, over };
  };
  if (declared > limit) return refuse('limit', async () => message.body?.cancel());
  if (budget !== undefined && declared > budget.remaining) return refuse('budget', async () => message.body?.cancel());
  if (message.body === null) return { ok: true, text: '' };
  const reader = message.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { ok: true, text: text + decoder.decode() };
    total += value.byteLength;
    if (total > limit) return refuse('limit', () => reader.cancel());
    if (budget !== undefined) {
      budget.remaining -= value.byteLength;
      if (budget.remaining < 0) return refuse('budget', () => reader.cancel());
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** A byte count as whole megabytes when it is one, such as `1 MB`, else in bytes. */
export function megabytes(bytes: number): string {
  return bytes % 1_000_000 === 0 ? `${bytes / 1_000_000} MB` : `${bytes} bytes`;
}
