import { defaultRequestBytes, readLimited } from './limits.ts';
import { isJson } from './response.ts';

/** What templates and `respond` read as `request`. */
export type IncomingRequest = {
  readonly params: { readonly [name: string]: string };
  readonly query: { readonly [name: string]: string };
  readonly headers: { readonly [name: string]: string };
  readonly body?: unknown;
};

export type IncomingRead =
  | { readonly ok: true; readonly value: IncomingRequest }
  | { readonly ok: false; readonly error: { readonly code: 'invalid_json' | 'request_too_large'; readonly message: string } };

/**
 * Builds `request` from an HTTP request: the route's parameters, each query parameter's first
 * value, the headers named in `forwardHeaders`, and a JSON body when one was sent. A body over
 * `maxBytes` is refused without being read whole.
 */
export async function readRequest(
  request: Request,
  params: { readonly [name: string]: string },
  forwardHeaders: readonly string[],
  maxBytes = defaultRequestBytes,
): Promise<IncomingRead> {
  const query: Record<string, string> = {};
  for (const [name, value] of new URL(request.url).searchParams) {
    if (!Object.hasOwn(query, name)) Object.defineProperty(query, name, { value, enumerable: true, writable: true, configurable: true });
  }
  const headers: Record<string, string> = {};
  for (const name of forwardHeaders) {
    const value = request.headers.get(name);
    if (value !== null) headers[name] = value;
  }
  const value = { params: { ...params }, query, headers };
  // GET and HEAD requests can't carry a body, so theirs reads as empty.
  if (!isJson(request.headers.get('content-type'))) return { ok: true, value };
  let body: unknown;
  try {
    const read = await readLimited(request, maxBytes);
    if (!read.ok) return { ok: false, error: { code: 'request_too_large', message: `the request's body is over ${megabytes(maxBytes)}` } };
    if (read.text === '') return { ok: true, value };
    body = JSON.parse(read.text);
  } catch {
    return { ok: false, error: { code: 'invalid_json', message: "the request's body is not valid JSON" } };
  }
  return { ok: true, value: { ...value, body } };
}

/** A byte count as whole megabytes when it is one, such as `1 MB`, else in bytes. */
export function megabytes(bytes: number): string {
  return bytes % 1_000_000 === 0 ? `${bytes / 1_000_000} MB` : `${bytes} bytes`;
}
