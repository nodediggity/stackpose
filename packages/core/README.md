# @stackpose/core

The engine behind [stackpose](https://stackpose.com): it validates a config and serves its routes. It uses only web-standard APIs (`fetch`, `Request`, `Response`, Web Crypto) and has no dependencies, so it runs anywhere they do.

Most projects don't use it directly. `npx stackpose init my-app` makes a project that runs on Cloudflare Workers through [`@stackpose/cloudflare`](https://www.npmjs.com/package/@stackpose/cloudflare). Use the engine to run stackpose on another platform, or to test a config.

## Serving a config

```ts
import { createHandler, validateConfig } from '@stackpose/core';

const result = validateConfig(config);
if (!result.ok) throw new Error(result.problems.map((problem) => problem.message).join('\n'));

const handle = createHandler(result.config, { fetch: (url, init) => fetch(url, init) });

// For each request. env holds the values the config reads as ${env.NAME}.
const response = await handle(request, { env: { REGION: 'eu' } });
```

`validateConfig` returns every problem at once, each with its path in the config, and never throws. `createHandler` answers each request with its route's shaped JSON, or a JSON error with its status.

## Also exported

- `jsonSchema`, the JSON Schema of the format; the file is also at `@stackpose/core/schema.json`, for editors.
- `openApi`, which writes a config's routes as an OpenAPI 3.1 document.
- The pieces the handler is made of, such as `runRoute`, `shape` and `routeTable`, with their types.

The full guide to the config is [the adapter's README](https://github.com/nodediggity/stackpose/blob/main/packages/cloudflare/README.md).

Needs Node 22.18 or later, or any runtime with web-standard `fetch`. [MIT](https://github.com/nodediggity/stackpose/blob/main/LICENSE).
