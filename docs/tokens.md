# Checking the app's token

With a `tokens` block, stackpose checks the app's sign-in token on every request before anything else happens: before the version is picked, before the cache is read and before any step runs. A request without a valid token gets a 401 and costs your upstreams nothing. Steps and `respond` can then read the token's claims, such as `${request.claims.sub}`.

```yaml
tokens:
  issuer: https://auth.example.com/
  audience: my-app
  jwks: https://auth.example.com/.well-known/jwks.json

routes:
  - path: /me
    steps:
      profile: { upstream: api, path: "/users/${request.claims.sub}" }
    respond: "$profile"
  - path: /config
    token: none
    steps:
      config: { upstream: api, path: /config }
    respond: "$config"
```

| Key | What it is |
|---|---|
| `issuer` | The `iss` every token must have, exactly as your identity provider writes it, trailing slash and all. |
| `audience` | The `aud` a token must have, or list. Usually your API's identifier or the app's client id. |
| `jwks` | Where your identity provider publishes its public keys, its JSON Web Key Set. `https` only, or `http` on `localhost`. |
| `algorithms` | The signing algorithms accepted: `RS256`, `PS256`, `ES256` and `EdDSA` unless set. |
| `header` | The header the token comes in, as `Bearer <token>`: `authorization` unless set. |
| `leeway` | How far apart the clocks may be when reading `exp`, `nbf` and `iat`: `60s` unless set, at most `5m`. |

Auth0, Amazon Cognito, Firebase Authentication, Clerk, Okta, Microsoft Entra ID and Supabase (with asymmetric keys) all publish a key set. Their docs give the issuer and the `jwks` URL.

## Which routes check

Once `tokens` is set, every route requires a valid token unless it says otherwise:

| `token` | What happens |
|---|---|
| `required` | The default. No token, or a bad one, answers 401. |
| `optional` | No token runs the route without claims, so `${request.claims.sub}` has no value. A bad token still answers 401. |
| `none` | Nothing is checked, and the route can't read `request.claims`. |

The default is strict so that a route you forget to mark is protected, not open. A public route is a `token: none` line that someone reviewing the config can see and question.

`token` belongs to the route, not to a version. Anyone can send any app version, so a version can't be a way past the check. Without `tokens`, nothing is checked, and a route that sets `token` is refused.

## What is checked

A token is accepted only when all of these hold:

- **It's a signed JWT** of at most 8 KB, in the header as `Bearer <token>`.
- **Its algorithm is one allowed.** `none` and HMAC (`HS256` and the like) are always refused, whatever `algorithms` says, so a token signed with the public key as an HMAC secret gets nowhere.
- **Its signature checks out** against the issuer's key with its `kid`, or against the only key when the set has one. RSA keys must be at least 2048 bits. Keys meant for encryption, and keys whose own `alg` differs, are never used.
- **`exp` is in the future,** and `nbf` and `iat`, when present, aren't, each give or take the leeway. A token without `exp` is refused.
- **`iss` is the `issuer`** and **`aud` is the `audience`** or lists it.

Header members that point somewhere else for a key, `jku`, `x5u` and `jwk`, are never followed.

Every refusal answers the same, so the app, or anyone probing, learns nothing about why:

```json
{ "error": { "code": "invalid_token", "message": "the request's token isn't valid" } }
```

with status 401 and `www-authenticate: Bearer`. The reason goes only to the log line and metrics, as a code such as `expired`, `wrong_audience` or `bad_signature`. See [Timing, metrics and logs](observability.md).

## The issuer's keys

The keys are fetched when a token first needs them, then kept for as long as the key set's `cache-control: max-age` says, between 5 minutes and a day, or an hour when it doesn't say. On Workers they're kept per isolate, so each isolate fetches them once.

- **Rotation:** a token whose `kid` isn't among the kept keys fetches the set again, so a new key works at once. This happens at most once every 30 seconds, so tokens with made-up `kid`s can't make every request call your identity provider.
- **Outages:** if a fetch fails, the kept keys go on being used for up to a day past their life.
- **No keys at all:** if the keys have never been fetched, or are more than a day past their life, a route that checks answers 503 `token_keys_unavailable` and logs `token keys unavailable`.

The fetch never follows a redirect, takes at most 5 seconds and reads at most 5 MB.

## Reading claims

`${request.claims.<name>}` reads a claim of the checked token, or a path inside one such as `${request.claims.org.id}`, in a step's `path`, `query`, `headers` and `body`, and `$request.claims.<name>` in `respond`. A claim the token doesn't have has no value, as a missing query parameter does.

An upstream's own `headers` can't read claims, because they're sent on every route, including `token: none` ones.

A claim is only as trustworthy as your identity provider makes it. `sub` is the usual one to call upstreams with. Be careful with claims a user can set themselves, such as a display name or email in some providers.

## Caching

The token is checked before the cache, so a request without a valid one never gets a kept answer.

When a cached route reads claims, the values of the claims it reads become part of its cache key, so each user's answer is kept apart. A cached route that reads claims must require a token: with `token: optional`, signed-out requests and signed-in ones would need telling apart, and `validate` refuses it. A cached route that doesn't read claims keeps one answer for everyone who sends a valid token. See [Caching](caching.md).

## OpenAPI

The document gets a `bearerAuth` scheme as its default security. A route with `token: optional` lists it or nothing, a `token: none` route lists nothing, and each route that checks a token lists a `401` answer. See [OpenAPI](openapi.md).

## Calling upstreams as the user

Checking the token and sending it on are separate. To pass the same token to an upstream, give that upstream `auth: { type: forward, header: authorization }`. See [Signing in to upstreams](upstream-auth.md). Often you won't need to: with the token checked, a step can call an internal API with its own key and the user's `${request.claims.sub}`.
