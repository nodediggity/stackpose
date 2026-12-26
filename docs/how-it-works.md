# How it works

`stackpose build` turns `stackpose.yaml` into JSON, and the Worker serves it. This page follows one request through the Worker, then lists what stackpose does to keep your users' data and your credentials safe.

## When the Worker starts

`createWorker` checks the config once, when Workers loads the module, and works out each route's plan: which steps read which, and so which can run together. An invalid config stops the Worker from starting, so a broken config never answers a request.

## One request

1. **Find the route.** The path is matched against every route's path. A fixed segment, such as `/users/me`, wins over a parameter, such as `/users/:id`. No match answers 404, and the right path with the wrong method answers 405.
2. **Check the app's token,** with `tokens` set and unless the route says `token: none`. No token, or a bad one, answers 401 here, so nothing below happens. See [Checking the app's token](tokens.md).
3. **Pick the version,** for a route with `versions`: the first range that matches the app's version header answers. See [App versions](app-versions.md).
4. **Check the cache,** for a route with `cache`. A kept answer is sent at once, and no step runs. See [Caching](caching.md).
5. **Read the request:** its path parameters, its query and, for a route that isn't `GET` or `HEAD`, its JSON body, up to 1 MB.
6. **Run the steps.** Each step starts as soon as the steps it reads have finished, so steps that don't read each other run in parallel. Each attempt has its own time limit, the whole request has a time limit, and failed `GET` steps can be retried. See [Failures and timeouts](failures.md).
7. **Shape the response** from `respond`, with only the fields it names. See [Responses](responses.md).
8. **Answer** with the JSON, `cache-control: no-store`, and a `Server-Timing` header saying how long each step took. Then report the request to `onMetrics`, and log any failure. See [Timing, metrics and logs](observability.md).

If the app gives up while this is happening, the steps still running are stopped.

## What stackpose never does

stackpose sits between your app and APIs that hold your users' data, with your credentials. So it's careful about what goes where:

- **Secrets only go in headers.** A `{ secret: NAME }` or `${env.NAME}` can't be put in a path, a query or a body, where it could end up in a log, and can't be read into the response.
- **The app's headers stay behind** unless `forwardHeaders` lists them, or an upstream's `auth: forward` names one. A forwarded token goes to that one upstream only.
- **Upstream answers aren't passed through.** The app gets only what `respond` names. An error never contains an upstream's body, so an error page with internal details doesn't reach the app.
- **A path can't be steered.** A value put into a step's path is encoded as one segment, so a parameter like `../admin` can't reach a different path on the upstream. A `/` in a value is sent as `%2F`. If your upstream decodes `%2F` before it routes, it would read that as a separator again, so give it `pathSlashes: refuse` and such a value fails the step instead. See [Upstreams](configuration.md#upstreams).
- **Redirects aren't followed.** An upstream's redirect fails the step, so a call never ends up somewhere the config didn't name, with your credentials.
- **Sizes are limited.** A request's body over 1 MB is refused, and an upstream's answer over 5 MB fails its step. A route's steps can run at the same time, so all of one request's upstream answers together may hold 16 MB, and the step that passes it fails. One request can't use up the Worker's memory, however many steps its route has.
- **Headers can't be split.** A header value with a line break fails the step before anything is sent.
- **Writes are sent once.** A step that writes is never retried, and a route can have only one.
- **Cache keys are hashed,** so no token or path is stored in the cache, and `validate` refuses a cache that could give one user's answer to another.
- **Logs hold no data.** Log lines and metrics hold route names, step names, codes and times, never bodies, headers, URLs or secrets.

`validate` refuses a config that would break these rules, such as a secret in a path, before it can be deployed.
