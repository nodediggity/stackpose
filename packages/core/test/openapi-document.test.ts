import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openApi, validateConfig } from '@stackpose/core';

type Doc = Record<string, any>;

function documentOf(input: Record<string, unknown>, options: { appVersion?: string } = {}): Doc {
  const result = validateConfig({ version: 1, upstreams: { api: { baseUrl: 'https://api.example.com' } }, ...input });
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
  const made = openApi(result.config, options);
  assert.ok(made.ok, made.ok ? '' : made.message);
  return made.document as Doc;
}

const me = { upstream: 'api', path: '/me' };

test('the document is OpenAPI 3.1, titled from the config or by default', () => {
  const plain = documentOf({ routes: [{ path: '/home', steps: { me }, respond: { name: '$me.name' } }] });
  assert.equal(plain.openapi, '3.1.0');
  assert.deepEqual(plain.info, { title: 'stackpose', version: '0.0.0' });
  assert.equal(plain.servers, undefined);
  const named = documentOf({
    openapi: { title: 'Shop app', version: '2.1.0', servers: ['https://bff.example.com'] },
    routes: [{ path: '/home', steps: { me }, respond: { name: '$me.name' } }],
  });
  assert.deepEqual(named.info, { title: 'Shop app', version: '2.1.0' });
  assert.deepEqual(named.servers, [{ url: 'https://bff.example.com' }]);
});

test('each route is an operation, its path written with {name}, sorted by path and method', () => {
  const doc = documentOf({
    routes: [
      { path: '/users/:id/overview', steps: { me }, respond: { id: '$request.params.id' } },
      { path: '/posts/:postId/like', method: 'POST', steps: { like: { upstream: 'api', path: '/like', method: 'POST' } }, respond: null },
      { path: '/posts/:postId/like', method: 'DELETE', steps: { like: { upstream: 'api', path: '/like', method: 'DELETE' } }, respond: null },
      { path: '/', steps: { me }, respond: 'hi' },
    ],
  });
  assert.deepEqual(Object.keys(doc.paths), ['/', '/posts/{postId}/like', '/users/{id}/overview']);
  assert.deepEqual(Object.keys(doc.paths['/posts/{postId}/like']), ['delete', 'post']);
  assert.equal(doc.paths['/'].get.operationId, 'getRoot');
  assert.equal(doc.paths['/users/{id}/overview'].get.operationId, 'getUsersByIdOverview');
  assert.equal(doc.paths['/posts/{postId}/like'].post.operationId, 'postPostsByPostIdLike');
  assert.deepEqual(doc.paths['/users/{id}/overview'].get.parameters, [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }]);
});

test('operation ids turn other characters into words', () => {
  const doc = documentOf({ routes: [{ path: '/order-history/v2.json', steps: { me }, respond: 'x' }] });
  assert.equal(doc.paths['/order-history/v2.json'].get.operationId, 'getOrderHistoryV2Json');
});

test('the query values and headers a route reads are optional parameters', () => {
  const doc = documentOf({
    forwardHeaders: ['accept-language'],
    routes: [
      {
        path: '/search',
        steps: { hits: { upstream: 'api', path: '/search', query: { q: '${request.query.q}' }, headers: { 'accept-language': '${request.headers.accept-language}' } } },
        respond: { hits: '$hits', page: '$request.query.page' },
      },
    ],
  });
  assert.deepEqual(doc.paths['/search'].get.parameters, [
    { name: 'page', in: 'query', required: false, schema: { type: 'string' } },
    { name: 'q', in: 'query', required: false, schema: { type: 'string' } },
    { name: 'accept-language', in: 'header', required: false, schema: { type: 'string' } },
  ]);
});

test('a route that reads the request body takes a JSON body', () => {
  const doc = documentOf({
    routes: [
      { path: '/notes', method: 'POST', steps: { note: { upstream: 'api', path: '/notes', method: 'POST', body: { text: '${request.body.text}' } } }, respond: '$note' },
      { path: '/plain', method: 'POST', steps: { me }, respond: 'x' },
    ],
  });
  assert.deepEqual(doc.paths['/notes'].post.requestBody, { required: true, content: { 'application/json': { schema: {} } } });
  assert.equal(doc.paths['/plain'].post.requestBody, undefined);
});

test('the answer is the response schema, with the example, and errors share one schema', () => {
  const doc = documentOf({ routes: [{ path: '/home', steps: { me }, respond: { name: '$me.name' }, example: { name: 'Ada' } }] });
  const operation = doc.paths['/home'].get;
  assert.deepEqual(operation.responses['200'], {
    description: 'The answer.',
    content: { 'application/json': { schema: { type: 'object', properties: { name: { type: 'string' } } }, example: { name: 'Ada' } } },
  });
  assert.deepEqual(operation.responses['4XX'], { $ref: '#/components/responses/Error' });
  assert.deepEqual(operation.responses['5XX'], { $ref: '#/components/responses/Error' });
  assert.deepEqual(doc.components.responses.Error, {
    description: 'Something went wrong; the code says what.',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
  });
  const error = doc.components.schemas.Error;
  assert.deepEqual(error.required, ['error']);
  assert.deepEqual(error.properties.error.required, ['code', 'message']);
  assert.deepEqual(Object.keys(error.properties.error.properties), ['code', 'message', 'step', 'status']);
  for (const code of ['not_found', 'method_not_allowed', 'invalid_request', 'invalid_json', 'request_too_large', 'invalid_app_version', 'unsupported_app_version', 'upstream_status', 'upstream_timeout', 'budget_exceeded', 'internal']) {
    assert.ok(error.properties.error.properties.code.enum.includes(code), code);
  }
  assert.equal(error.properties.error.properties.code.enum.includes('cancelled'), false);
});

test('a route with a partial step may list its failed steps and send x-stackpose-partial', () => {
  const doc = documentOf({
    routes: [{ path: '/home', steps: { me, recs: { upstream: 'api', path: '/recs', onError: 'partial' } }, respond: { name: '$me.name', recs: '$recs' } }],
  });
  const answer = doc.paths['/home'].get.responses['200'];
  assert.deepEqual(answer.headers, { 'x-stackpose-partial': { description: 'true when a step failed and the answer leaves it out.', schema: { type: 'string', const: 'true' } } });
  const listed = answer.content['application/json'].schema.properties._errors;
  assert.equal(listed.type, 'array');
  assert.deepEqual(listed.items.required, ['step', 'code']);
  assert.deepEqual(Object.keys(listed.items.properties), ['step', 'code', 'status']);
  const plain = documentOf({ routes: [{ path: '/home', steps: { me }, respond: { name: '$me.name' } }] });
  assert.equal(plain.paths['/home'].get.responses['200'].headers, undefined);
});

test('forwarded auth is a security scheme on the routes that call its upstream', () => {
  const doc = documentOf({
    upstreams: {
      api: { baseUrl: 'https://api.example.com', auth: { type: 'forward', header: 'authorization' } },
      shop: { baseUrl: 'https://shop.example.com', auth: { type: 'forward', header: 'x-session' } },
      keyed: { baseUrl: 'https://keyed.example.com', auth: { type: 'bearer', token: { secret: 'TOKEN' } } },
    },
    routes: [
      { path: '/both', steps: { me, cart: { upstream: 'shop', path: '/cart' } }, respond: 'x' },
      { path: '/keyed', steps: { k: { upstream: 'keyed', path: '/k' } }, respond: 'x' },
    ],
  });
  assert.deepEqual(doc.components.securitySchemes, {
    bearer: { type: 'http', scheme: 'bearer' },
    'x-session': { type: 'apiKey', in: 'header', name: 'x-session' },
  });
  assert.deepEqual(doc.paths['/both'].get.security, [{ bearer: [], 'x-session': [] }]);
  assert.equal(doc.paths['/keyed'].get.security, undefined);
  assert.equal(JSON.stringify(doc).includes('TOKEN'), false);
});

const tokens = { issuer: 'https://auth.example.com/', audience: 'my-app', jwks: 'https://auth.example.com/.well-known/jwks.json' };

test("with tokens, the app's token is the document's security, routes say where they differ, and a route that checks lists a 401", () => {
  const doc = documentOf({
    tokens,
    routes: [
      { path: '/me', steps: { me }, respond: 'x' },
      { path: '/feed', token: 'optional', steps: { me }, respond: 'x' },
      { path: '/open', token: 'none', steps: { me }, respond: 'x' },
    ],
  });
  assert.deepEqual(doc.components.securitySchemes, { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } });
  assert.deepEqual(doc.security, [{ bearerAuth: [] }]);
  assert.equal(doc.paths['/me'].get.security, undefined);
  assert.deepEqual(doc.paths['/feed'].get.security, [{ bearerAuth: [] }, {}]);
  assert.deepEqual(doc.paths['/open'].get.security, []);
  assert.deepEqual(doc.paths['/me'].get.responses['401'], { $ref: '#/components/responses/InvalidToken' });
  assert.deepEqual(doc.paths['/feed'].get.responses['401'], { $ref: '#/components/responses/InvalidToken' });
  assert.equal(doc.paths['/open'].get.responses['401'], undefined);
  assert.equal(doc.components.responses.InvalidToken.content['application/json'].schema.$ref, '#/components/schemas/Error');
  assert.equal(JSON.stringify(doc).includes('jwks'), false);
});

test('without tokens, the document has no security of its own and no 401', () => {
  const doc = documentOf({ routes: [{ path: '/me', steps: { me }, respond: 'x' }] });
  assert.equal(doc.security, undefined);
  assert.equal(doc.components.responses.InvalidToken, undefined);
  assert.equal(doc.paths['/me'].get.responses['401'], undefined);
});

test("a token in another header is described as that header, and forwarding the same header isn't listed twice", () => {
  const custom = documentOf({ tokens: { ...tokens, header: 'x-token' }, routes: [{ path: '/me', steps: { me }, respond: 'x' }] });
  assert.deepEqual(custom.components.securitySchemes.bearerAuth, { type: 'apiKey', in: 'header', name: 'x-token', description: 'Bearer, followed by the token' });
  const forwarded = documentOf({
    tokens,
    upstreams: {
      api: { baseUrl: 'https://api.example.com', auth: { type: 'forward', header: 'authorization' } },
      shop: { baseUrl: 'https://shop.example.com', auth: { type: 'forward', header: 'x-session' } },
    },
    routes: [
      { path: '/me', steps: { me }, respond: 'x' },
      { path: '/cart', token: 'optional', steps: { cart: { upstream: 'shop', path: '/cart' } }, respond: 'x' },
      { path: '/open', token: 'none', steps: { cart: { upstream: 'shop', path: '/cart' } }, respond: 'x' },
    ],
  });
  assert.deepEqual(Object.keys(forwarded.components.securitySchemes), ['bearerAuth', 'x-session']);
  assert.equal(forwarded.paths['/me'].get.security, undefined);
  assert.deepEqual(forwarded.paths['/cart'].get.security, [{ bearerAuth: [], 'x-session': [] }, { 'x-session': [] }]);
  assert.deepEqual(forwarded.paths['/open'].get.security, [{ 'x-session': [] }]);
});

const versioned = {
  versionHeader: 'x-build',
  routes: [
    {
      path: '/home',
      versions: [
        { range: '>=5', steps: { me }, respond: { name: '$me.name', v: 5 }, example: { name: 'Ada', v: 5 } },
        { range: '<5', steps: { me }, respond: { title: '$me.title' } },
      ],
    },
  ],
};

test('a versioned route is one operation, answering one of its versions', () => {
  const operation = documentOf(versioned).paths['/home'].get;
  assert.deepEqual(operation.parameters, [{ name: 'x-build', in: 'header', required: true, schema: { type: 'string' } }]);
  const content = operation.responses['200'].content['application/json'];
  assert.deepEqual(content.schema, {
    oneOf: [
      { title: '>=5', type: 'object', properties: { name: { type: 'string' }, v: { type: 'integer', const: 5 } }, required: ['v'] },
      { title: '<5', type: 'object', properties: { title: {} } },
    ],
  });
  assert.deepEqual(content.examples, { '>=5': { value: { name: 'Ada', v: 5 } } });
  const optional = documentOf({ ...versioned, missingVersion: 'default', defaultVersion: '5.0.0' }).paths['/home'].get;
  assert.equal(optional.parameters[0].required, false);
});

test('appVersion keeps only the version that answers it', () => {
  const content = documentOf(versioned, { appVersion: '4.9' }).paths['/home'].get.responses['200'].content['application/json'];
  assert.deepEqual(content.schema, { type: 'object', properties: { title: {} } });
  assert.equal(content.examples, undefined);
  const five = documentOf(versioned, { appVersion: '5.1.0-beta.1' }).paths['/home'].get.responses['200'].content['application/json'];
  assert.deepEqual(five.example, { name: 'Ada', v: 5 });
  const none = documentOf({ routes: [{ path: '/new', versions: [{ range: '>=6', steps: { me }, respond: 'x' }] }] }, { appVersion: '5.0.0' });
  assert.deepEqual(none.paths, {});
});

test('appVersion must be a version', () => {
  const result = validateConfig({ version: 1, upstreams: { api: { baseUrl: 'https://api.example.com' } }, routes: [{ path: '/home', steps: { me }, respond: 'x' }] });
  assert.ok(result.ok);
  assert.deepEqual(openApi(result.config, { appVersion: 'v5' }), { ok: false, message: '"v5" isn\'t an app version, such as 4.2.0' });
});

test('the openapi key is checked', () => {
  const problems = (openapi: unknown) => {
    const result = validateConfig({ version: 1, upstreams: { api: { baseUrl: 'https://api.example.com' } }, routes: [{ path: '/home', steps: { me }, respond: 'x' }], openapi });
    return result.ok ? [] : result.problems;
  };
  assert.deepEqual(problems({ title: '' }), [{ path: ['openapi', 'title'], message: "can't be empty" }]);
  assert.deepEqual(problems({ servers: ['ftp://x.example.com'] }), [{ path: ['openapi', 'servers', 0], message: 'must use http or https' }]);
  assert.deepEqual(problems({ servers: [] }), [{ path: ['openapi', 'servers'], message: 'needs at least one server' }]);
  assert.deepEqual(problems({ name: 'x' }), [{ path: ['openapi', 'name'], message: 'is not a known key', hint: 'expected one of title, version, servers' }]);
});

test('an auth header is never also a header parameter, nor is the version header', () => {
  const doc = documentOf({
    upstreams: { api: { baseUrl: 'https://api.example.com', auth: { type: 'forward', header: 'authorization' }, headers: { 'x-build': '${request.headers.x-app-version}' } } },
    forwardHeaders: ['authorization', 'x-app-version'],
    routes: [
      { path: '/a', steps: { me: { upstream: 'api', path: '/me', headers: { 'x-auth': '${request.headers.authorization}' } } }, respond: 'x' },
      { path: '/v', versions: [{ range: '*', steps: { me }, respond: 'x' }] },
    ],
  });
  assert.deepEqual(doc.paths['/a'].get.parameters, undefined);
  assert.deepEqual(doc.paths['/v'].get.parameters, [{ name: 'x-app-version', in: 'header', required: true, schema: { type: 'string' } }]);
});

test('operation ids stay unique when two paths give the same words', () => {
  const doc = documentOf({
    routes: [
      { path: '/order-history', steps: { me }, respond: 'x' },
      { path: '/order/history', steps: { me }, respond: 'x' },
      { path: '/order_history', steps: { me }, respond: 'x' },
    ],
  });
  assert.equal(doc.paths['/order-history'].get.operationId, 'getOrderHistory');
  assert.equal(doc.paths['/order/history'].get.operationId, 'getOrderHistory2');
  assert.equal(doc.paths['/order_history'].get.operationId, 'getOrderHistory3');
  const digits = documentOf({
    routes: [
      { path: '/a-b', steps: { me }, respond: 'x' },
      { path: '/a/b', steps: { me }, respond: 'x' },
      { path: '/a-b2', steps: { me }, respond: 'x' },
    ],
  });
  assert.deepEqual(['/a-b', '/a/b', '/a-b2'].map((path) => digits.paths[path].get.operationId), ['getAB', 'getAB2', 'getAB22']);
  const later = { routes: [{ path: '/a-b', versions: [{ range: '>=6', steps: { me }, respond: 'x' }] }, { path: '/a/b', steps: { me }, respond: 'x' }] };
  assert.equal(documentOf(later, { appVersion: '5.0.0' }).paths['/a/b'].get.operationId, 'getAB2');
});
