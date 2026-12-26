import type { TokenAlgorithm } from './config.ts';

/** Why a token was refused. Logs and metrics may say it; the app is only ever told its token isn't valid. */
export type TokenRefusal =
  | 'missing'
  | 'malformed'
  | 'too_large'
  | 'algorithm'
  | 'unknown_key'
  | 'bad_signature'
  | 'no_expiry'
  | 'expired'
  | 'not_yet_valid'
  | 'issued_in_future'
  | 'wrong_issuer'
  | 'wrong_audience';

/** A token's claims, once its signature and claims have been checked. */
export type Claims = { readonly [name: string]: unknown };

export type TokenCheck =
  | { readonly ok: true; readonly claims: Claims }
  | { readonly ok: false; readonly reason: TokenRefusal }
  /** The issuer's keys couldn't be had, and none were kept: no token can be checked. */
  | { readonly ok: false; readonly reason: 'keys_unavailable' };

/** A public key from a JSON Web Key Set, as published: only the members stackpose reads. */
export type PublicJwk = {
  readonly kty?: unknown;
  readonly kid?: unknown;
  readonly use?: unknown;
  readonly alg?: unknown;
  readonly key_ops?: unknown;
  readonly crv?: unknown;
  readonly n?: unknown;
  readonly e?: unknown;
  readonly x?: unknown;
  readonly y?: unknown;
};

/** Where a token's key comes from: the key for its `kid` and algorithm, or why there is none. */
export type KeySource = (kid: string | undefined, alg: TokenAlgorithm) => Promise<{ readonly ok: true; readonly key: CryptoKey } | { readonly ok: false; readonly reason: 'unknown_key' | 'keys_unavailable' }>;

export type TokenRules = {
  readonly issuer: string;
  readonly audience: string;
  readonly algorithms: readonly TokenAlgorithm[];
  /** Milliseconds. */
  readonly leeway: number;
  /** Milliseconds since 1970. */
  readonly now: number;
};

/** The longest token read, in bytes: real ones are a few hundred to a couple of thousand. */
export const maxTokenBytes = 8192;

export const tokenAlgorithms: readonly TokenAlgorithm[] = ['RS256', 'PS256', 'ES256', 'EdDSA'];

/** How each algorithm's key is imported and its signature checked, and the key type it needs. */
const algorithms: {
  readonly [alg in TokenAlgorithm]: {
    readonly kty: string;
    readonly crv?: string;
    readonly importAs: RsaHashedImportParams | EcKeyImportParams | Algorithm;
    readonly verifyAs: AlgorithmIdentifier | RsaPssParams | EcdsaParams;
  };
} = {
  RS256: { kty: 'RSA', importAs: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, verifyAs: { name: 'RSASSA-PKCS1-v1_5' } },
  PS256: { kty: 'RSA', importAs: { name: 'RSA-PSS', hash: 'SHA-256' }, verifyAs: { name: 'RSA-PSS', saltLength: 32 } },
  ES256: { kty: 'EC', crv: 'P-256', importAs: { name: 'ECDSA', namedCurve: 'P-256' }, verifyAs: { name: 'ECDSA', hash: 'SHA-256' } },
  EdDSA: { kty: 'OKP', crv: 'Ed25519', importAs: { name: 'Ed25519' }, verifyAs: { name: 'Ed25519' } },
};

/** The fewest bytes an RSA key's modulus may have: 2048 bits. */
const minRsaBytes = 256;

type Parsed = {
  readonly alg: TokenAlgorithm;
  readonly kid?: string;
  readonly payload: unknown;
  readonly signed: Uint8Array<ArrayBuffer>;
  readonly signature: Uint8Array<ArrayBuffer>;
};

/**
 * Checks a compact JWS (RFC 7515) as an access token: its size, its header's algorithm, which must be one allowed and
 * never `none` or HMAC, its signature against the key the source gives, then its claims (RFC 7519): `exp` is required,
 * `nbf` and `iat` are checked when present, and `iss` and `aud` must match exactly. Header members that point
 * elsewhere for a key (`jku`, `x5u`, `jwk`) are never followed.
 */
export async function checkToken(text: string, keys: KeySource, rules: TokenRules): Promise<TokenCheck> {
  if (new TextEncoder().encode(text).length > maxTokenBytes) return refused('too_large');
  const parsed = parse(text, rules.algorithms);
  if ('reason' in parsed) return refused(parsed.reason);
  const found = await keys(parsed.kid, parsed.alg);
  if (!found.ok) return { ok: false, reason: found.reason };
  const { verifyAs } = algorithms[parsed.alg];
  let valid: boolean;
  try {
    valid = await crypto.subtle.verify(verifyAs, found.key, parsed.signature, parsed.signed);
  } catch {
    valid = false;
  }
  if (!valid) return refused('bad_signature');
  const reason = checkClaims(parsed.payload, rules);
  return reason === undefined ? { ok: true, claims: parsed.payload as Claims } : refused(reason);
}

/**
 * Imports the keys of a JSON Web Key Set that can check signatures with an allowed algorithm, each once per algorithm it
 * fits. A key that is private, too small, meant for encryption, or unusable is left out, never an error.
 */
export async function importKeys(set: unknown, allowed: readonly TokenAlgorithm[]): Promise<readonly ImportedKey[]> {
  const listed = typeof set === 'object' && set !== null && Array.isArray((set as { keys?: unknown }).keys) ? ((set as { keys: unknown[] }).keys) : [];
  const imported: ImportedKey[] = [];
  for (const jwk of listed) {
    if (typeof jwk !== 'object' || jwk === null) continue;
    const key = jwk as PublicJwk;
    for (const alg of allowed) {
      if (!fits(key, alg)) continue;
      try {
        const cryptoKey = await crypto.subtle.importKey('jwk', publicPart(key), algorithms[alg].importAs, false, ['verify']);
        imported.push({ alg, ...(typeof key.kid === 'string' ? { kid: key.kid } : {}), key: cryptoKey });
      } catch {
        // A key WebCrypto can't read checks nothing.
      }
    }
  }
  return imported;
}

/** A key ready to check signatures with one algorithm. */
export type ImportedKey = { readonly alg: TokenAlgorithm; readonly kid?: string; readonly key: CryptoKey };

/**
 * The key for a token: the one with its `kid` and algorithm, or, for a token with no `kid`, the only key for its
 * algorithm. More than one, or none, is an unknown key.
 */
export function pickKey(keys: readonly ImportedKey[], kid: string | undefined, alg: TokenAlgorithm): CryptoKey | undefined {
  const fitting = keys.filter((key) => key.alg === alg && (kid === undefined || key.kid === kid));
  return fitting.length === 1 ? fitting[0]?.key : undefined;
}

function fits(key: PublicJwk, alg: TokenAlgorithm): boolean {
  const wanted = algorithms[alg];
  if (key.kty !== wanted.kty || (wanted.crv !== undefined && key.crv !== wanted.crv)) return false;
  if (key.alg !== undefined && key.alg !== alg && !(alg === 'EdDSA' && key.alg === 'Ed25519')) return false;
  if (key.use !== undefined && key.use !== 'sig') return false;
  if (key.key_ops !== undefined && !(Array.isArray(key.key_ops) && key.key_ops.includes('verify'))) return false;
  if (wanted.kty === 'RSA') {
    const modulus = typeof key.n === 'string' ? fromBase64Url(key.n) : undefined;
    if (modulus === undefined || significantBytes(modulus) < minRsaBytes || typeof key.e !== 'string') return false;
  }
  return true;
}

/** Only a key's public members, so a set that lists a private key by mistake never has one imported. */
function publicPart(key: PublicJwk): JsonWebKey {
  const part: Record<string, unknown> = { kty: key.kty };
  for (const name of ['crv', 'n', 'e', 'x', 'y'] as const) if (typeof key[name] === 'string') part[name] = key[name];
  return part as JsonWebKey;
}

function significantBytes(bytes: Uint8Array): number {
  let start = 0;
  while (start < bytes.length && bytes[start] === 0) start += 1;
  return bytes.length - start;
}

function parse(text: string, allowed: readonly TokenAlgorithm[]): Parsed | { readonly reason: TokenRefusal } {
  const parts = text.split('.');
  if (parts.length !== 3) return { reason: 'malformed' };
  const [head = '', body = '', sig = ''] = parts;
  const header = fromJson(head);
  const payload = fromJson(body);
  const signature = fromBase64Url(sig);
  if (!isObject(header) || !isObject(payload) || signature === undefined || signature.length === 0) return { reason: 'malformed' };
  // A critical extension stackpose doesn't know must be refused (RFC 7515 section 4.1.11), and it knows none.
  if (Object.hasOwn(header, 'crit')) return { reason: 'malformed' };
  const { kid } = header;
  // RFC 9864 names EdDSA over Ed25519 "Ed25519"; issuers may use either.
  const alg = header.alg === 'Ed25519' ? 'EdDSA' : header.alg;
  if (typeof alg !== 'string' || !(allowed as readonly string[]).includes(alg)) return { reason: 'algorithm' };
  if (kid !== undefined && typeof kid !== 'string') return { reason: 'malformed' };
  return {
    alg: alg as TokenAlgorithm,
    ...(kid === undefined ? {} : { kid }),
    payload,
    signed: new TextEncoder().encode(`${head}.${body}`),
    signature,
  };
}

function checkClaims(payload: unknown, rules: TokenRules): TokenRefusal | undefined {
  const claims = payload as { readonly [name: string]: unknown };
  const { exp, nbf, iat, iss, aud } = claims;
  if (typeof exp !== 'number' || !Number.isFinite(exp)) return 'no_expiry';
  if ((nbf !== undefined && typeof nbf !== 'number') || (iat !== undefined && typeof iat !== 'number')) return 'malformed';
  if (rules.now >= exp * 1000 + rules.leeway) return 'expired';
  if (typeof nbf === 'number' && rules.now + rules.leeway < nbf * 1000) return 'not_yet_valid';
  if (typeof iat === 'number' && iat * 1000 > rules.now + rules.leeway) return 'issued_in_future';
  if (iss !== rules.issuer) return 'wrong_issuer';
  const audiences = Array.isArray(aud) ? aud : [aud];
  if (!audiences.includes(rules.audience)) return 'wrong_audience';
  return undefined;
}

function refused(reason: TokenRefusal): TokenCheck {
  return { ok: false, reason };
}

function isObject(value: unknown): value is { readonly [name: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fromJson(part: string): unknown {
  const bytes = fromBase64Url(part);
  if (bytes === undefined) return undefined;
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
}

/** Unpadded base64url (RFC 7515 section 2), or `undefined` for anything else. */
export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return undefined;
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
