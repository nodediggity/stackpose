/** Why a step failed, with the upstream's status when it answered. */
export type StepError = { readonly message: string; readonly status?: number };

export type StepRead = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: StepError };

/**
 * Reads what an upstream answered. A 2xx with a JSON content type is parsed, an empty body gives no value,
 * and other content gives its text. Any other status fails, and its body is cancelled unread.
 */
export async function readResponse(response: Response): Promise<StepRead> {
  const { status } = response;
  if (status < 200 || status > 299) {
    await response.body?.cancel().catch(() => {});
    return { ok: false, error: { message: `the upstream answered ${status}`, status } };
  }
  let text: string;
  try {
    text = await response.text();
  } catch {
    return { ok: false, error: { message: "the upstream's response couldn't be read", status } };
  }
  if (text === '') return { ok: true, value: undefined };
  if (!isJson(response.headers.get('content-type'))) return { ok: true, value: text };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, error: { message: 'the upstream sent invalid JSON', status } };
  }
}

function isJson(contentType: string | null): boolean {
  const type = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  return type === 'application/json' || type.endsWith('+json');
}
