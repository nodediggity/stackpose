import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Ajv } from 'ajv';
import { jsonSchema, validateConfig } from '@stackpose/core';
import { minimal } from './fixtures.ts';

const full = {
  version: 1,
  forwardHeaders: ['authorization'],
  upstreams: {
    api: { baseUrl: 'https://api.example.com/v2', headers: { authorization: '${request.headers.authorization}' }, timeout: '2s' },
    recs: { baseUrl: 'http://recs.internal', timeout: 800, auth: { type: 'bearer', token: { secret: 'RECS_TOKEN' } }, headers: { 'x-tenant': { secret: 'TENANT' } } },
    catalog: { baseUrl: 'https://catalog.example.com', auth: { type: 'api-key', in: 'query', name: 'key', value: { secret: 'CATALOG_KEY' } } },
    me: { baseUrl: 'https://me.example.com', auth: { type: 'forward', header: 'authorization' } },
    cdn: { baseUrl: 'https://cdn.example.com', auth: { type: 'none' } },
    orders: { baseUrl: 'https://orders.example.com', auth: { type: 'oauth2-client-credentials', tokenUrl: 'https://auth.example.com/token', clientId: { secret: 'ORDERS_ID' }, clientSecret: { secret: 'ORDERS_SECRET' }, scopes: ['orders.read'], audience: 'https://orders.api', clientAuth: 'body' } },
  },
  openapi: { title: 'Shop app', version: '2.1.0', servers: ['https://bff.example.com'] },
  tokens: { issuer: 'https://auth.example.com/', audience: 'shop', jwks: 'https://auth.example.com/jwks.json', algorithms: ['RS256', 'EdDSA'], header: 'authorization', leeway: '30s' },
  shared: { legacyMe: { steps: { me: { upstream: 'me', path: '/v2/me' } }, respond: '$me', example: { id: 1 } } },
  routes: [
    {
      path: '/users/:id/overview',
      method: 'GET',
      steps: {
        user: { upstream: 'api', path: '/users/${request.params.id}', query: { fields: 'name', limit: 3, fresh: true }, retry: { attempts: 2 } },
        recs: { upstream: 'recs', path: '/for/${user.id}', headers: { 'accept-language': 'en' }, timeout: '1.5s', onError: 'default', default: [] },
        exists: { upstream: 'api', path: '/ping', method: 'HEAD', onError: 'omit' },
        page: { upstream: 'api', path: '/terms', parse: 'text' },
      },
      respond: { name: '$user.name', recs: { $map: '$recs.items', to: { id: '$.id' } } },
      cache: { ttl: '30s', vary: ['accept-language', 'authorization'] },
      example: { name: 'Ada', recs: [{ id: 7 }] },
    },
    {
      path: '/home',
      timeout: '3s',
      versions: [
        { range: '>=4.2.0 || ^5', steps: { me: { upstream: 'me', path: '/v3/me' } }, respond: '$me', example: { id: 1 } },
        { range: '<4.2.0', extends: 'legacyMe', steps: { badge: { upstream: 'cdn', path: '/badge' } } },
      ],
    },
    { path: '/posts/:id/like', token: 'optional', method: 'POST', steps: { like: { upstream: 'api', path: '/posts/${request.params.id}/likes', method: 'POST', body: { liked: true } } }, respond: null },
  ],
};

function changed(change: (config: Record<string, any>) => void): Record<string, unknown> {
  const config = structuredClone(full) as Record<string, any>;
  change(config);
  return config;
}

const structuralMistakes: Record<string, unknown> = {
  'a list at the root': [full],
  'version as a string': changed((c) => (c.version = '1')),
  'an unknown top-level key': changed((c) => (c.cache = true)),
  'an empty openapi title': changed((c) => (c.openapi.title = '')),
  'an unknown openapi key': changed((c) => (c.openapi.name = 'x')),
  'an example on a route with versions': changed((c) => (c.routes[1].example = { id: 1 })),
  'no upstreams': changed((c) => (c.upstreams = {})),
  'an upstream without a baseUrl': changed((c) => delete c.upstreams.api.baseUrl),
  'a baseUrl that is a number': changed((c) => (c.upstreams.api.baseUrl = 42)),
  'a baseUrl with a query': changed((c) => (c.upstreams.api.baseUrl = 'https://api.example.com?key=1')),
  'a baseUrl without http': changed((c) => (c.upstreams.api.baseUrl = 'ftp://files.example.com')),
  'a header name with a space': changed((c) => (c.upstreams.api.headers = { 'bad name': 'x' })),
  'a header value that is a number': changed((c) => (c.upstreams.api.headers = { 'x-version': 2 })),
  'an unknown auth type': changed((c) => (c.upstreams.recs.auth = { type: 'basic' })),
  'auth without a type': changed((c) => (c.upstreams.recs.auth = { token: { secret: 'T' } })),
  'bearer without a token': changed((c) => (c.upstreams.recs.auth = { type: 'bearer' })),
  'a token written out': changed((c) => (c.upstreams.recs.auth.token = 'abc123')),
  'oauth2 without a tokenUrl': changed((c) => delete c.upstreams.orders.auth.tokenUrl),
  'oauth2 with a client secret written out': changed((c) => (c.upstreams.orders.auth.clientSecret = 's3cret')),
  'oauth2 with an unknown clientAuth': changed((c) => (c.upstreams.orders.auth.clientAuth = 'post')),
  'oauth2 with empty scopes': changed((c) => (c.upstreams.orders.auth.scopes = [])),
  'a secret name in lower case': changed((c) => (c.upstreams.recs.auth.token = { secret: 'recs_token' })),
  'an api-key in a cookie': changed((c) => (c.upstreams.catalog.auth.in = 'cookie')),
  'forward with another key': changed((c) => (c.upstreams.me.auth.name = 'x')),
  'a secret with another key': changed((c) => (c.upstreams.recs.headers['x-tenant'] = { secret: 'TENANT', from: 'kv' })),
  'a timeout in weeks': changed((c) => (c.upstreams.api.timeout = '2w')),
  'a timeout of 0': changed((c) => (c.upstreams.api.timeout = 0)),
  'no routes': changed((c) => (c.routes = [])),
  'an empty forwardHeaders': changed((c) => (c.forwardHeaders = [])),
  'a hop-by-hop header in forwardHeaders': changed((c) => (c.forwardHeaders = ['connection'])),
  'host in forwardHeaders': changed((c) => (c.forwardHeaders = ['host'])),
  "content-length in a step's headers": changed((c) => (c.routes[0].steps.user.headers = { 'content-length': '1' })),
  'a route path without a slash': changed((c) => (c.routes[0].path = 'home')),
  'a method in lower case': changed((c) => (c.routes[0].method = 'get')),
  'a route without respond': changed((c) => delete c.routes[0].respond),
  'a route with steps and versions': changed((c) => (c.routes[1].steps = c.routes[1].versions[0].steps)),
  'a route with respond and versions': changed((c) => (c.routes[1].respond = null)),
  'a version without a range': changed((c) => delete c.routes[1].versions[0].range),
  'a version without respond': changed((c) => delete c.routes[1].versions[0].respond),
  'a range that is a number': changed((c) => (c.routes[1].versions[0].range = 4)),
  'empty versions': changed((c) => (c.routes[1].versions = [])),
  'extends as a number': changed((c) => (c.routes[1].versions[1].extends = 2)),
  'extends on a route': changed((c) => (c.routes[0].extends = 'legacyMe')),
  'a shared block with an unknown key': changed((c) => (c.shared.legacyMe.extends = 'other')),
  'a shared block with no steps in its steps': changed((c) => (c.shared.legacyMe.steps = {})),
  'shared as a list': changed((c) => (c.shared = [])),
  'tokens signed with HS256': changed((c) => (c.tokens.algorithms = ['HS256'])),
  'tokens without keys': changed((c) => delete c.tokens.jwks),
  'an unknown route token': changed((c) => (c.routes[0].token = 'maybe')),
  'an unknown missingVersion': changed((c) => (c.missingVersion = 'maybe')),
  'a route with no steps': changed((c) => (c.routes[0].steps = {})),
  'a step name starting with a digit': changed((c) => (c.routes[0].steps['2fa'] = c.routes[0].steps.user)),
  'a step named request': changed((c) => (c.routes[0].steps.request = c.routes[0].steps.user)),
  'a route with 21 steps': changed((c) => {
    for (let i = 1; i <= 21; i += 1) c.routes[0].steps[`s${i}`] = { upstream: 'api', path: '/me' };
  }),
  "the design's retries": changed((c) => (c.routes[0].steps.user.retries = 2)),
  'a query value that is a list': changed((c) => (c.routes[0].steps.user.query = { ids: [1, 2] })),
  'an unknown onError': changed((c) => (c.routes[0].steps.user.onError = 'ignore')),
  'an unknown parse': changed((c) => (c.routes[0].steps.user.parse = 'html')),
  'a cache without a ttl': changed((c) => (c.routes[0].cache = { vary: ['x-a'] })),
  'a cache with an unknown key': changed((c) => (c.routes[0].cache = { ttl: '1m', where: 'kv' })),
  'six retry attempts': changed((c) => (c.routes[0].steps.user.retry = { attempts: 6 })),
  'retry as a number': changed((c) => (c.routes[0].steps.user.retry = 2)),
};

const ajv = new Ajv({ strict: true, allowUnionTypes: true, allErrors: true });
const matchesSchema = ajv.compile(jsonSchema());

test('the committed JSON Schema is the generated one', () => {
  const committed: unknown = JSON.parse(readFileSync(new URL('../schema/stackpose.schema.json', import.meta.url), 'utf8'));
  assert.deepEqual(committed, jsonSchema(), 'run "npm run schema" to write it again');
});

test('the JSON Schema is a draft-07 schema for stackpose.yaml', () => {
  const schema = jsonSchema();
  assert.equal(schema.$schema, 'http://json-schema.org/draft-07/schema#');
  assert.equal(schema.$id, 'https://stackpose.com/schema/stackpose.schema.json');
});

test('the JSON Schema accepts every config stackpose accepts', () => {
  for (const [name, config] of Object.entries({ minimal: minimal(), full })) {
    assert.ok(validateConfig(config).ok, `stackpose rejects ${name}`);
    assert.ok(matchesSchema(config), `the schema rejects ${name}: ${ajv.errorsText(matchesSchema.errors)}`);
  }
});

test('the JSON Schema rejects the structural mistakes stackpose rejects', () => {
  for (const [name, config] of Object.entries(structuralMistakes)) {
    assert.equal(validateConfig(config).ok, false, `stackpose accepts ${name}`);
    assert.equal(matchesSchema(config), false, `the schema accepts ${name}`);
  }
});

test('the JSON Schema gives the defaults stackpose fills in', () => {
  const step = (jsonSchema() as any).properties.routes.items.properties.steps.additionalProperties.properties;
  assert.equal(step.method.default, 'GET');
  assert.equal(step.onError.default, 'fail');
  assert.deepEqual(step.retry.default, { attempts: 0 });
});
