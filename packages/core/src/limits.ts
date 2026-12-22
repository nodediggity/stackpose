/** The most a request's body may hold: 1 MB. */
export const defaultRequestBytes = 1_000_000;

/** The most an upstream's response body may hold: 5 MB. */
export const defaultUpstreamBytes = 5_000_000;

export type LimitedRead = { readonly ok: true; readonly text: string } | { readonly ok: false };

/**
 * Reads a body as UTF-8 text, refusing it when it holds more than `limit` bytes. A
 * `content-length` over the limit is refused before reading; otherwise the bytes are counted as
 * they arrive and the stream is cancelled once they pass the limit, so a body that lies about its
 * length, or gives none, can't be read whole. Errors reading the stream are thrown.
 */
export async function readLimited(message: Request | Response, limit: number): Promise<LimitedRead> {
  const length = message.headers.get('content-length');
  if (length !== null && Number(length) > limit) {
    await message.body?.cancel().catch(() => {});
    return { ok: false };
  }
  if (message.body === null) return { ok: true, text: '' };
  const reader = message.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { ok: true, text: text + decoder.decode() };
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      return { ok: false };
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** A byte count as whole megabytes when it is one, such as `1 MB`, else in bytes. */
export function megabytes(bytes: number): string {
  return bytes % 1_000_000 === 0 ? `${bytes / 1_000_000} MB` : `${bytes} bytes`;
}
