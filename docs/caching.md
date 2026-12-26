# Caching

A GET route can keep its answer for a while, so many requests for the same screen make one round of upstream calls:

```yaml
routes:
  - path: /products/:id
    cache:
      ttl: 5m                   # from 1s to 1d
      vary: [accept-language]   # headers whose values split what's kept
    steps:
      product: { upstream: catalog, path: "/products/${request.params.id}" }
    respond: { name: $product.name }
```

What's kept is split by the hostname, the route, its parameters, the query parameters the route reads (in any order), the version range that answered, each `vary` header's value, and the config, so a deploy with a changed config starts afresh. A query parameter the route never reads, in a step or in `respond`, changes nothing it sends or answers, so it doesn't split the cache: an app or a visitor can't skip the cache by adding one, such as `?_=1`. A path written another way, such as `/products/%31` for `/products/1`, reads the same answer. The key is one hash, so no token or path sits in the cache. Only a full answer is kept: errors and partial answers never are. The app can't skip the cache, and the answer to the app still says `cache-control: no-store`.

Every answer to a cached route carries `x-stackpose-cache: hit`, `miss` or, with `stale`, `stale`. A hit runs no steps, its `Server-Timing` is `cache;desc=hit`, and metrics say `cache: "hit"`.

## Answering stale while refreshing

With `stale`, an answer past its `ttl` is still served for that much longer, at once, while stackpose loads a fresh one after the response has gone:

```yaml
    cache:
      ttl: 5m       # fresh for 5 minutes
      stale: 1h     # then served for up to an hour more, while it refreshes
```

| Age of the kept answer | What the app gets | `x-stackpose-cache` |
|---|---|---|
| Under `ttl` | The kept answer | `hit` |
| From `ttl` to `ttl + stale` | The kept answer, at once, and a refresh starts after the response | `stale` |
| Past `ttl + stale`, or nothing kept | A fresh answer, after the steps run | `miss` |

`stale` is from 1s to 7d, and there's none unless it's set.

- **A refresh runs the route as the request did:** the same parameters, the query it reads, `vary` headers, forwarded credentials and version. A full answer replaces the kept one. An error or a partial answer changes nothing, so the old answer is still served until `ttl + stale`, and the next stale request tries again.
- **The app can hang up:** the refresh doesn't stop with the app's request. The route's own `timeout` bounds it, and on Workers it runs through `ctx.waitUntil`, which allows 30 seconds after the response.
- **One refresh at a time, per isolate:** while one refresh of an answer runs, other requests for it get the stale answer and start no other. Workers runs many isolates, in many data centres, so a busy route can still refresh in several at once: at most one round of upstream calls each.
- **Metrics and logs:** a stale answer reports `cache: "stale"`, with no steps. The refresh is reported separately, with `cache: "refresh"`, its steps, and the status the route would have answered, so your upstream calls are all counted. Filter it out where you count requests. A refresh's failed steps are logged as a request's are, with `"refresh": true`.
- **Answers kept by 1.3 or earlier** have no stale time, so they're never served stale: they're missed once their `ttl` passes, as before.

`stackpose validate` refuses a cache that could hand one user's answer to another: a cached route must list in `vary` every header from the app that reaches an upstream, through `auth: forward` or a `${request.headers.*}` template. Service credentials (`api-key`, `bearer`, `oauth2-client-credentials`) are the same for every user, so they need no `vary`. A route with a step that writes can't be cached, since a kept answer would skip the write.

Answers are kept in Workers' `caches.default`, which is per data centre. Cloudflare documents it as working on a custom domain; it may keep nothing on `*.workers.dev`, so check for `x-stackpose-cache: hit` on a second request after deploying.
