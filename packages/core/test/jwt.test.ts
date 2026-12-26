import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { checkToken, importKeys, pickKey, type KeySource, type TokenRules } from '@stackpose/core';
import { audience, base64Url, claims, hmacToken, issuer, now, signer, type Signer } from './tokens.ts';

const rules: TokenRules = { issuer, audience, algorithms: ['RS256', 'PS256', 'ES256', 'EdDSA'], leeway: 60_000, now };

/** A key source over a fixed set of keys, as the issuer's key set would give. */
async function source(jwks: readonly unknown[], algorithms = rules.algorithms): Promise<KeySource> {
  const keys = await importKeys({ keys: jwks }, algorithms);
  return async (kid, alg) => {
    const key = pickKey(keys, kid, alg);
    return key === undefined ? { ok: false, reason: 'unknown_key' } : { ok: true, key };
  };
}

let rs: Signer;
let ps: Signer;
let es: Signer;
let ed: Signer;
before(async () => {
  [rs, ps, es, ed] = await Promise.all([signer('RS256'), signer('PS256'), signer('ES256'), signer('EdDSA')]);
});

test('a token signed with each allowed algorithm gives its claims back', async () => {
  const keys = await source([rs.jwk, ps.jwk, es.jwk, ed.jwk]);
  for (const each of [rs, ps, es, ed]) {
    const result = await checkToken(await each.sign(claims({ alg: each.alg })), keys, rules);
    assert.deepEqual(result, { ok: true, claims: claims({ alg: each.alg }) }, each.alg);
  }
});

test("a token that isn't three base64url parts of JSON is malformed", async () => {
  const keys = await source([rs.jwk]);
  const good = await rs.sign(claims());
  const [head, body, sig] = good.split('.') as [string, string, string];
  for (const text of ['', 'a.b', `${head}.${body}`, `${head}.${body}.${sig}.x`, `${head}.${body}.`, `${head}.${body}.${sig}=`, `${head}.bm90IGpzb24.${sig}`, `${head}.${base64Url('[1]')}.${sig}`, `e30.${body}.${sig}`]) {
    assert.deepEqual(await checkToken(text, keys, rules), { ok: false, reason: text.startsWith('e30') ? 'algorithm' : 'malformed' }, text);
  }
});

test('a token with a critical extension is refused, since stackpose knows none', async () => {
  const keys = await source([rs.jwk]);
  assert.deepEqual(await checkToken(await rs.sign(claims(), { alg: 'RS256', kid: rs.jwk.kid, crit: ['exp'] }), keys, rules), { ok: false, reason: 'malformed' });
});

test('alg none, an HMAC token keyed with the public key, and an algorithm not allowed are each refused before any key is used', async () => {
  let asked = 0;
  const keys = await source([rs.jwk]);
  const counting: KeySource = (kid, alg) => (asked++, keys(kid, alg));
  const unsigned = `${base64Url(JSON.stringify({ alg: 'none' }))}.${base64Url(JSON.stringify(claims()))}.`;
  assert.equal((await checkToken(unsigned, counting, rules)).ok, false);
  assert.deepEqual(await checkToken(`${unsigned}c2ln`, counting, rules), { ok: false, reason: 'algorithm' });
  const confused = await hmacToken(new TextEncoder().encode(JSON.stringify(rs.jwk)), claims(), { alg: 'HS256', kid: rs.jwk.kid });
  assert.deepEqual(await checkToken(confused, counting, rules), { ok: false, reason: 'algorithm' });
  const onlyEs = { ...rules, algorithms: ['ES256'] as const };
  assert.deepEqual(await checkToken(await rs.sign(claims()), counting, onlyEs), { ok: false, reason: 'algorithm' });
  assert.equal(asked, 0);
});

test('EdDSA keys and tokens may also name their algorithm Ed25519, as RFC 9864 does', async () => {
  const keys = await source([{ ...ed.jwk, alg: 'EdDSA' }]);
  assert.equal((await checkToken(await ed.sign(claims(), { alg: 'Ed25519', kid: ed.jwk.kid }), keys, rules)).ok, true);
  assert.equal((await checkToken(await ed.sign(claims(), { alg: 'EdDSA', kid: ed.jwk.kid }), await source([{ ...ed.jwk, alg: 'Ed25519' }]), rules)).ok, true);
});

test('a token whose kid no key has, or with no kid where several keys fit, names an unknown key; one fitting key needs no kid', async () => {
  const other = await signer('RS256', 'rs256-2');
  const keys = await source([rs.jwk, other.jwk]);
  assert.deepEqual(await checkToken(await rs.sign(claims(), { alg: 'RS256', kid: 'nope' }), keys, rules), { ok: false, reason: 'unknown_key' });
  assert.deepEqual(await checkToken(await rs.sign(claims(), { alg: 'RS256' }), keys, rules), { ok: false, reason: 'unknown_key' });
  assert.equal((await checkToken(await rs.sign(claims(), { alg: 'RS256' }), await source([rs.jwk]), rules)).ok, true);
});

test('a token whose signature fails is refused: changed claims, another key under the same kid, or an ES256 signature of the wrong length', async () => {
  const keys = await source([rs.jwk, es.jwk]);
  const [head, , sig] = (await rs.sign(claims())).split('.') as [string, string, string];
  assert.deepEqual(await checkToken(`${head}.${base64Url(JSON.stringify(claims({ sub: 'admin' })))}.${sig}`, keys, rules), { ok: false, reason: 'bad_signature' });
  const impostor = await signer('RS256', rs.jwk.kid);
  assert.deepEqual(await checkToken(await impostor.sign(claims()), keys, rules), { ok: false, reason: 'bad_signature' });
  const [esHead, esBody] = (await es.sign(claims())).split('.') as [string, string, string];
  assert.deepEqual(await checkToken(`${esHead}.${esBody}.${base64Url(new Uint8Array(70))}`, keys, rules), { ok: false, reason: 'bad_signature' });
});

test('exp is required, and a token past it, with the leeway, is expired', async () => {
  const keys = await source([es.jwk]);
  const check = async (more: Record<string, unknown>) => checkToken(await es.sign(claims(more)), keys, rules);
  assert.deepEqual(await check({ exp: undefined }), { ok: false, reason: 'no_expiry' });
  assert.deepEqual(await check({ exp: '9999999999' }), { ok: false, reason: 'no_expiry' });
  assert.deepEqual(await check({ exp: now / 1000 - 60 }), { ok: false, reason: 'expired' });
  assert.equal((await check({ exp: now / 1000 - 59 })).ok, true);
  assert.deepEqual(await checkToken(await es.sign(claims({ exp: now / 1000 - 1 })), keys, { ...rules, leeway: 0 }), { ok: false, reason: 'expired' });
});

test('nbf and iat, when present, must not be in the future past the leeway', async () => {
  const keys = await source([es.jwk]);
  const check = async (more: Record<string, unknown>) => checkToken(await es.sign(claims(more)), keys, rules);
  assert.deepEqual(await check({ nbf: now / 1000 + 61 }), { ok: false, reason: 'not_yet_valid' });
  assert.equal((await check({ nbf: now / 1000 + 60 })).ok, true);
  assert.deepEqual(await check({ iat: now / 1000 + 61 }), { ok: false, reason: 'issued_in_future' });
  assert.deepEqual(await check({ nbf: 'soon' }), { ok: false, reason: 'malformed' });
});

test('iss must match exactly, and aud must be the audience or list it', async () => {
  const keys = await source([es.jwk]);
  const check = async (more: Record<string, unknown>) => checkToken(await es.sign(claims(more)), keys, rules);
  assert.deepEqual(await check({ iss: 'https://auth.example.com' }), { ok: false, reason: 'wrong_issuer' });
  assert.deepEqual(await check({ iss: undefined }), { ok: false, reason: 'wrong_issuer' });
  assert.deepEqual(await check({ aud: 'other' }), { ok: false, reason: 'wrong_audience' });
  assert.deepEqual(await check({ aud: undefined }), { ok: false, reason: 'wrong_audience' });
  assert.equal((await check({ aud: ['other', audience] })).ok, true);
  assert.deepEqual(await check({ aud: ['other'] }), { ok: false, reason: 'wrong_audience' });
});

test('a token over 8 KB is refused before it is read', async () => {
  let asked = 0;
  const keys: KeySource = async () => (asked++, { ok: false, reason: 'unknown_key' });
  assert.deepEqual(await checkToken(await es.sign(claims({ pad: 'x'.repeat(8200) })), keys, rules), { ok: false, reason: 'too_large' });
  assert.equal(asked, 0);
});

test('only keys that can sign are imported: no small RSA keys, encryption keys, keys for another algorithm or curve, and only public parts', async () => {
  const small = await signer('RS256', 'small', { modulusLength: 1024 });
  const p384 = { ...es.jwk, kid: 'p384', crv: 'P-384' };
  const keys = await importKeys(
    { keys: [small.jwk, { ...rs.jwk, kid: 'enc', use: 'enc' }, { ...rs.jwk, kid: 'ps-only', alg: 'PS256' }, p384, { ...rs.jwk, kid: 'no-verify', key_ops: ['encrypt'] }, 'junk', null, { ...es.jwk, d: 'c2VjcmV0' }] },
    rules.algorithms,
  );
  assert.deepEqual(keys.map((key) => `${key.kid}:${key.alg}`), ['ps-only:PS256', `${es.jwk.kid}:ES256`]);
  assert.ok(keys.every((key) => key.key.type === 'public'));
  assert.deepEqual(await importKeys({ nokeys: [] }, rules.algorithms), []);
  assert.deepEqual(await importKeys('x', rules.algorithms), []);
});
