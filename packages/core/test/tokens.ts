/** Keys and tokens for tests: real key pairs, generated with WebCrypto, and tokens signed with them. */

type Alg = 'RS256' | 'PS256' | 'ES256' | 'EdDSA';

const generate: { readonly [alg in Alg]: RsaHashedKeyGenParams | EcKeyGenParams | Algorithm } = {
  RS256: { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  PS256: { name: 'RSA-PSS', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  ES256: { name: 'ECDSA', namedCurve: 'P-256' },
  EdDSA: { name: 'Ed25519' },
};

const signAs: { readonly [alg in Alg]: AlgorithmIdentifier | RsaPssParams | EcdsaParams } = {
  RS256: { name: 'RSASSA-PKCS1-v1_5' },
  PS256: { name: 'RSA-PSS', saltLength: 32 },
  ES256: { name: 'ECDSA', hash: 'SHA-256' },
  EdDSA: { name: 'Ed25519' },
};

export function base64Url(bytes: Uint8Array | string): string {
  const raw = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes;
  let binary = '';
  for (const byte of raw) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export type Signer = {
  readonly alg: Alg;
  /** The public key as a JWK, with its kid. */
  readonly jwk: JsonWebKey & { readonly kid: string };
  /** A token signed with this key: the header gets alg and kid unless given. */
  readonly sign: (payload: unknown, header?: Record<string, unknown>) => Promise<string>;
};

export async function signer(alg: Alg, kid = `${alg.toLowerCase()}-1`, options: { readonly modulusLength?: number } = {}): Promise<Signer> {
  const params = options.modulusLength === undefined ? generate[alg] : { ...generate[alg], modulusLength: options.modulusLength };
  const pair = (await crypto.subtle.generateKey(params, true, ['sign', 'verify'])) as CryptoKeyPair;
  const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid };
  delete jwk.key_ops;
  delete jwk.ext;
  return {
    alg,
    jwk,
    async sign(payload, header = { alg, kid }) {
      const signed = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(payload))}`;
      const signature = new Uint8Array(await crypto.subtle.sign(signAs[alg], pair.privateKey, new TextEncoder().encode(signed)));
      return `${signed}.${base64Url(signature)}`;
    },
  };
}

/** A token signed with HMAC-SHA256 under the given secret: what an algorithm-confusion attack sends. */
export async function hmacToken(secret: Uint8Array<ArrayBuffer>, payload: unknown, header: Record<string, unknown>): Promise<string> {
  const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signed = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(payload))}`;
  return `${signed}.${base64Url(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signed))))}`;
}

export const issuer = 'https://auth.example.com/';
export const audience = 'my-app';
/** 2026-12-26T12:00:00Z, in milliseconds. */
export const now = Date.UTC(2026, 11, 26, 12);

/** Claims that pass, for a token checked at `now`. */
export function claims(more: Record<string, unknown> = {}): Record<string, unknown> {
  return { iss: issuer, aud: audience, sub: 'user-1', iat: now / 1000 - 60, exp: now / 1000 + 3600, ...more };
}
