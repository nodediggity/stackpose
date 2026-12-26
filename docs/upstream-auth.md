# Signing in to upstreams

Most APIs want to know who's calling. An upstream's `auth` says how stackpose signs in to it, and secrets keep the credentials out of your config.

## Choosing a kind

| `auth` | Use it when |
|---|---|
| `{ type: forward, header: authorization }` | The API accepts the app's own token. The app's header is sent on, to this upstream only. Nothing is kept. |
| `{ type: bearer, token: { secret: API_TOKEN } }` | The API takes a fixed token, sent as `authorization: Bearer <token>`. |
| `{ type: api-key, in: header, name: x-api-key, value: { secret: API_KEY } }` | The API takes a key in a header, or in the query with `in: query`. |
| `{ type: oauth2-client-credentials, ... }` | The API only trusts your service, not the app's user. See [OAuth2 client credentials](#oauth2-client-credentials). |
| `{ type: none }` | The default: no sign-in. |

`forward` is for APIs that already know your users. The others are service credentials: the same for every request, whoever the user is.

## Secrets

Write a secret as `{ secret: NAME }`, in an upstream's `auth` or as a header's whole value, and set it with `npx wrangler secret put NAME`. A secret is never part of a text template, and never goes in a path, a body or the response. If it isn't set, the step fails with `missing_value`, naming the secret and never a value.

```yaml
version: 1

upstreams:
  weather:
    baseUrl: https://api.weather.example
    auth: { type: api-key, in: header, name: x-api-key, value: { secret: WEATHER_KEY } }

routes:
  - path: /weather/:city
    steps:
      today:
        upstream: weather
        path: "/today/${request.params.city}"
    respond:
      temperature: $today.temp
```

```sh
npx wrangler secret put WEATHER_KEY
```

`${env.NAME}` in a header reads the Worker's text variables, for values that aren't secret, such as a region.

Both read only the bindings that are text. Other bindings, such as KV or Analytics Engine, are never readable from the config: to the config they're missing, like an unset secret. `onMetrics` gets the whole `env`, bindings included.

## OAuth2 client credentials

An upstream that only trusts your service, not the app's user, can sign in with OAuth2 client credentials:

```yaml
upstreams:
  billing:
    baseUrl: https://billing.example.com
    auth:
      type: oauth2-client-credentials
      tokenUrl: https://auth.example.com/oauth/token
      clientId: { secret: BILLING_CLIENT_ID }
      clientSecret: { secret: BILLING_CLIENT_SECRET }
      scopes: [billing.read]   # optional
      audience: https://billing.example.com   # optional: the API the token is for
```

```sh
npx wrangler secret put BILLING_CLIENT_ID
npx wrangler secret put BILLING_CLIENT_SECRET
```

The Worker asks `tokenUrl` for an access token, signing in with HTTP Basic (or `clientAuth: body`), and sends it as `authorization: Bearer <token>`. `tokenUrl` must use https, except on `localhost`.

| Key | What it is |
|---|---|
| `tokenUrl` | Where the token is asked for. |
| `clientId`, `clientSecret` | The client's credentials, as secrets. |
| `scopes` | The scopes to ask for, sent as `scope`. Optional. |
| `audience` | The API the token is for, sent as `audience`. Optional, but some providers need it: Auth0 gives no token without it, unless the tenant has a default audience. |
| `clientAuth` | `basic` (the default) sends the credentials as HTTP Basic, `body` sends them in the form. Auth0 accepts both. |

For Auth0, `tokenUrl` is `https://<your tenant>/oauth/token`, and `audience` is the API's identifier, as set under Applications › APIs. The client must be a machine-to-machine application granted that API.

- **Tokens are kept** in each isolate until 60 seconds before they expire, or half their life for a short-lived token, or 5 minutes when the answer has no `expires_in`. Requests share one token request.
- **A 401 from the upstream** makes the next request fetch a new token.
- **A token request that fails** answers 502 `upstream_auth_failed`.
