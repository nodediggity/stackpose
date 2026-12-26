# Failures and timeouts

Upstreams fail: they time out, answer with an error, or can't be reached. Each step says what should happen then, and each route has a time limit, so your app always gets an answer it can use, and gets it on time.

## When a step fails

A step fails when its upstream answers with a status outside 2xx, can't be reached, takes too long, or sends something that can't be read. `onError` says what happens next:

| `onError` | What the app gets |
|---|---|
| `fail` | The default. The whole request fails with an error. |
| `omit` | The step has no value, so the fields that read it are left out. |
| `default` | The step's value is `default` instead. |
| `partial` | The step's value is `null`, and the response says which steps failed. |

```yaml
version: 1

upstreams:
  api:
    baseUrl: https://api.example.com
  recommendations:
    baseUrl: https://recs.example.com
    timeout: 800ms

routes:
  - path: /home
    steps:
      profile:
        upstream: api
        path: /me
      offers:
        upstream: api
        path: /offers
        onError: default
        default: []
      picks:
        upstream: recommendations
        path: /picks
        onError: omit
    respond:
      name: $profile.name
      offers: $offers
      picks: $picks
```

Here the screen still shows the user's name if the offers or the picks can't be had. If `profile` fails, the request fails, because the screen can't work without it.

A step that reads a failed step fails too, with the same error, and then its own `onError` decides what happens. A step that took its `default` hasn't failed, so steps that read it carry on with that value.

**With `partial`**, a response whose steps all succeeded looks as usual. When one fails, the response has the header `x-stackpose-partial: true`, and if `respond` is a map it gains an `_errors` list naming each failed step:

```json
{
  "name": "Ada",
  "picks": null,
  "_errors": [{ "step": "picks", "code": "upstream_timeout" }]
}
```

## Timeouts

There are two limits, and they work together:

- **Each attempt** at a step may take the step's `timeout`, or its upstream's, or 5 seconds if neither sets one.
- **The whole request** may take the route's `timeout`, 10 seconds unless set. When it runs out, the steps still running are stopped, and the request fails with `budget_exceeded`, whatever their `onError` says.

When the app gives up on a request, its steps are stopped too, so nothing keeps calling upstreams for an answer nobody will read.

## Retries

`retry: { attempts: 2 }` tries a step up to twice more after the first attempt. It's only allowed on `GET` and `HEAD` steps, because sending a write twice could repeat it.

A step is retried only when trying again might work: when the upstream answers with a 5xx status, can't be reached, or times out. A 4xx answer isn't retried. Before each retry it waits for a random time that doubles each time, starting under 100 milliseconds, so many Workers retrying at once don't all arrive together. A retry that couldn't finish within the route's time limit isn't started.

## The errors the app gets

When a request fails, the app gets an error status and a body like this:

```json
{ "error": { "code": "upstream_status", "message": "the upstream answered 503", "step": "profile", "status": 503 } }
```

`code` is one of the codes below and `message` explains it in words. When a step failed, `step` names it, and `status` is what its upstream answered, if it answered. The body never contains the upstream's own answer, such as its error page, so nothing private leaks through to the app.

| Status | Code | Means |
|---|---|---|
| 400 | `invalid_request` | The request's path isn't valid percent-encoding. |
| 400 | `invalid_json` | The request's body isn't JSON. |
| 400 | `invalid_app_version`, `unsupported_app_version` | The app's version is missing or no version of the route serves it. |
| 401 | `invalid_token` | The route requires a token and the request has none, or has one that isn't valid. The answer is the same whatever the reason. See [Checking the app's token](tokens.md). |
| 404 | `not_found` | No route has this path. |
| 405 | `method_not_allowed` | The path exists, but not with this method. The `allow` header lists the methods it takes. |
| 413 | `request_too_large` | The app's body is over 1 MB. |
| 499 | `cancelled` | The app gave up on the request. |
| 500 | `internal` | Something unexpected went wrong in stackpose. |
| 502 | `upstream_status` | An upstream answered with a status outside 2xx. |
| 502 | `upstream_unreachable` | An upstream couldn't be reached. |
| 502 | `upstream_invalid_response` | An upstream's answer couldn't be read, such as text on a step without `parse: text`. |
| 502 | `upstream_too_large` | An upstream's answer is over 5 MB, or all of the request's upstream answers together are over 16 MB. |
| 502 | `upstream_auth_failed` | stackpose couldn't get an access token for an upstream. |
| 502 | `missing_value`, `invalid_value` | A value a step needs is missing, such as a field another step didn't send, or can't be sent, such as a header with a line break. |
| 502 | `empty_response` | `respond` gave nothing, because every value it reads is missing. |
| 503 | `token_keys_unavailable` | The route checks a token, and the issuer's keys couldn't be fetched and none are kept. |
| 504 | `upstream_timeout` | An attempt took longer than its timeout. |
| 504 | `budget_exceeded` | The whole request ran out of time. |

Every response to a route also has a `Server-Timing` header saying how long each step took, which shows in your browser's developer tools. Each failed step and failed request is also logged as one line of JSON. See [Timing, metrics and logs](observability.md).
