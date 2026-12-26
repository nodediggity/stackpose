# Configuration

A stackpose project is one file, `stackpose.yaml`. It lists the APIs you call, called upstreams, and the routes your app calls. Each route makes one or more calls to the upstreams, called steps, and says what to send back.

Here's a whole config with one route:

```yaml
version: 1

upstreams:
  api:
    baseUrl: https://api.example.com
    timeout: 2s

routes:
  - path: /users/:id/home
    steps:
      user:
        upstream: api
        path: "/users/${request.params.id}"
      orders:
        upstream: api
        path: /orders
        query: { customer: "${user.id}", status: open }
    respond:
      name: $user.name
      openOrders: { $count: $orders }
```

The starter that `stackpose init` makes begins with a line telling your editor where the config's JSON Schema is, so it completes keys and flags mistakes as you type. `npx stackpose validate` checks the whole file, and lists every problem with its line and column.

## The top level

| Key | What it is |
|---|---|
| `version` | Always `1`. |
| `upstreams` | The APIs that steps call, by name. |
| `routes` | The paths your app calls. |
| `forwardHeaders` | The app's request headers that steps may read. See [Reading the app's headers](#reading-the-apps-headers). |
| `versionHeader`, `missingVersion`, `defaultVersion` | How the app says which version it is. See [App versions](app-versions.md). |
| `tokens` | Whose sign-in tokens to accept: every route then requires one unless it opts out. See [Checking the app's token](tokens.md). |
| `shared` | Steps and responses that versions take with `extends`, by name. See [Sharing steps between versions](app-versions.md#sharing-steps-between-versions). |
| `openapi` | The title, version and servers for `stackpose build --openapi`. See [OpenAPI](openapi.md). |

Any other key is an error, and `validate` suggests the one you probably meant.

## Upstreams

Each upstream has a name, used by steps, and a `baseUrl` that each step's path is added to:

```yaml
upstreams:
  api:
    baseUrl: https://api.example.com/v2
    timeout: 3s
    headers:
      accept-language: en-GB
```

- **`baseUrl`** is `http` or `https`, with no query. A step's path goes after it, so `/users/1` on the upstream above calls `https://api.example.com/v2/users/1`.
- **`timeout`** is how long each attempt may take, unless a step sets its own. It's 5 seconds unless set.
- **`headers`** are sent on every call to this upstream. A value can read the app's forwarded headers or a secret, but not a route's parameters, because these headers apply to every route.
- **`auth`** says how stackpose signs in to the upstream: by passing on the app's own token, or with a key, a bearer token or OAuth2 client credentials. See [Signing in to upstreams](upstream-auth.md).
- **`pathSlashes`** says what happens to a `/` or `\` in a value put into a step's path. `encode`, the default, sends it as `%2F` or `%5C`, inside its one segment. `refuse` fails the step with `invalid_value` instead: use it for an upstream that decodes `%2F` before it routes, which would otherwise read the value as more than one segment.

Durations are written like `800ms`, `2s`, `1.5s`, `1m`, `1h` or `1d`, or as a number of milliseconds.

## Routes

A route has a `path`, the steps it makes, and what it responds with:

| Key | What it is |
|---|---|
| `path` | The path your app calls, such as `/users/:id`. A segment starting with `:` is a parameter. |
| `method` | `GET` unless set. `POST`, `PUT`, `PATCH`, `DELETE` and `HEAD` work too. |
| `steps` | The upstream calls, by name. |
| `respond` | The response. See [Responses](responses.md). |
| `timeout` | How long the whole request may take, 10 seconds unless set. See [Failures and timeouts](failures.md). |
| `cache` | Keeps a `GET` route's answer for a while. See [Caching](caching.md). |
| `token` | `required`, `optional` or `none`: whether the app must send a valid token, with `tokens` set. `required` unless set. See [Checking the app's token](tokens.md). |
| `versions` | Different steps and responses for different app versions, in place of `steps` and `respond`. See [App versions](app-versions.md). |
| `example` | An answer this route gives, for the OpenAPI document. See [OpenAPI](openapi.md). |

When two routes could match the same request, `validate` says so. A path with a fixed segment, such as `/users/me`, wins over one with a parameter there, such as `/users/:id`, so both can exist.

## Steps

A step is one call to an upstream. Its name, which you use to read its answer, is made of letters, digits and `_`. A route can have up to 20 steps.

| Key | What it is |
|---|---|
| `upstream` | The upstream to call. |
| `path` | Added to the upstream's `baseUrl`. |
| `method` | `GET` unless set. |
| `query` | Query parameters. |
| `headers` | Headers to send, on top of the upstream's. |
| `body` | Sent as JSON. Not allowed on `GET` or `HEAD`. |
| `parse` | `json`, the default, or `text` for an answer that isn't JSON. |
| `onError`, `default` | What happens when the step fails. See [Failures and timeouts](failures.md). |
| `timeout`, `retry` | How long each attempt may take, and how many times to try again. |

A route can have at most one step that writes, meaning one with a method other than `GET` or `HEAD`. That step is never retried, and its failure always fails the route, so a write is never silently lost or sent twice.

## Answers that aren't JSON

Each step reads its upstream's answer as JSON, whatever the content type says, so an API that sends JSON as `text/plain` works. An answer that isn't JSON, such as an HTML sign-in page sent with 200, fails the step with `upstream_invalid_response`, and its `onError` decides what the app gets. A step that wants the body as it is says `parse: text`:

```yaml
steps:
  terms:
    upstream: cms
    path: /terms.html
    parse: text      # the body is a string, sent with accept: */*
```

A text step is read whole, as `$terms` or `${terms}`; `stackpose validate` refuses `$terms.title`, because text has no fields. An empty answer is `""` under `text`, and no value under `json`.

## Reading values with `${...}`

A step's `path`, `query`, `headers` and `body` can read values with `${...}`:

| Reference | Reads |
|---|---|
| `${request.params.id}` | A parameter from the route's path. |
| `${request.query.page}` | A query parameter the app sent. If it sent the parameter twice, the first one. |
| `${request.headers.authorization}` | One of the app's headers, if `forwardHeaders` lists it. |
| `${request.claims.sub}` | A claim of the app's checked token, on a route that checks one. See [Checking the app's token](tokens.md). |
| `${request.body.title}` | A field of the app's JSON body, on a route that isn't `GET` or `HEAD`. |
| `${user.id}`, `${feed.items[0].id}` | A field of another step's answer. The step waits for `user` to finish. A list item is `[0]`. A plain number after a dot, as in `tags.0`, reads an item too, and reads a map key of that name, such as `2024`. |
| `${env.API_KEY}` | A Worker variable or secret. In headers only, so secrets never end up in a URL. |

**Steps run as soon as they can.** A step that reads another step's answer waits for it, and steps that don't read each other run in parallel. In the config at the top of this page, `orders` reads `${user.id}`, so it starts once `user` has finished. A step that reads itself, directly or through other steps, is an error.

**What a reference turns into depends on where it is.**
- **In a `path`,** each value is encoded, so a value like `a/b` stays one segment and can't reach a different path on the upstream. A value that's missing fails the step.
- **In a `query` or header,** a value that is only a reference, like `"${request.query.page}"`, leaves the parameter out when there's no value. Text around a reference joins it into a string.
- **In a `body`,** a value that is only a reference keeps its type, so `"${user.age}"` sends a number. A missing one is left out.

`validate` checks every reference: that a step it names exists, that a route parameter is in the path, and that each kind of reference is allowed where it's used.

## Reading the app's headers

Steps can't read the app's headers unless you list them, so a header the app sends can't reach an upstream by accident:

```yaml
version: 1

forwardHeaders: [accept-language]

upstreams:
  api:
    baseUrl: https://api.example.com

routes:
  - path: /products
    steps:
      products:
        upstream: api
        path: /products
        headers:
          accept-language: "${request.headers.accept-language}"
    respond: $products
```

To pass the app's sign-in token on to an upstream, use `auth: { type: forward, header: authorization }` instead. It sends the header to that one upstream only. See [Signing in to upstreams](upstream-auth.md).
