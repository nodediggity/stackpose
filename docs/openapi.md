# OpenAPI for typed clients

`stackpose build --openapi openapi.json` writes an OpenAPI 3.1 document for the routes the config serves, beside the build:

```sh
npx stackpose build --openapi openapi.json
npx stackpose build --openapi openapi-4.9.json --app-version 4.9.0   # what app version 4.9.0 gets
```

Most of each answer's shape comes from `respond`: `$count` is a whole number, `$date` a date-time, `$map` a list, a literal its own value, and `$request.params.id` a string. A key is required only when it's always sent, since a key whose value is missing is left out. What an upstream's fields hold isn't known, so give the route an `example` of an answer, and its values fill in those types:

```yaml
openapi: { title: Shop app, version: 2.1.0, servers: [https://bff.example.com] }

routes:
  - path: /users/:id
    steps:
      user: { upstream: api, path: "/users/${request.params.id}" }
    respond: { name: $user.name, joined: { $date: $user.created } }
    example: { name: Ada, joined: "2026-01-02T03:04:05.000Z" }
```

`stackpose validate` checks the example against `respond`: it can't leave out a key `respond` always sends, add one it never sends, or have the wrong type where `respond` is sure. A versioned route takes an `example` on each version.

The document also has the path parameters, the query values and headers the route reads, a JSON body for a route that reads `request.body`, the version header for a versioned route (with its versions' answers as `oneOf`, or only the answering one with `--app-version`), `_errors` on a route with a partial step, a bearer or API key scheme for each `auth: forward` header, a `bearerAuth` scheme and a `401` answer when the config checks [the app's token](tokens.md#openapi), and one `Error` schema for every `4XX` and `5XX`. Service credentials never appear. The output is sorted, so it diffs cleanly when committed.

To make a client, give the document to a generator: [Swift OpenAPI Generator](https://github.com/apple/swift-openapi-generator) for Swift, or [OpenAPI Generator](https://openapi-generator.tech) for Kotlin, as in `openapi-generator-cli generate -i openapi.json -g kotlin -o client`. Check that your generator's version reads OpenAPI 3.1.
