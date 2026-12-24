import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderJson, renderText } from '@stackpose/core';

const values = {
  request: {
    params: { id: '42' },
    query: { lang: 'en', empty: '' },
    headers: { authorization: 'Bearer abc' },
    body: { postId: 7, draft: false, tags: ['a', 'b'] },
  },
  user: { id: 9, name: 'Ada', admin: true, score: 1.5, nothing: null, address: { city: 'Leeds' }, ids: [1, 2, 3] },
};

function text(template: string): string | undefined {
  const result = renderText(template, values);
  assert.ok(result.ok, result.ok ? '' : result.error);
  return result.value;
}

function json(template: unknown): unknown {
  const result = renderJson(template as never, values);
  assert.ok(result.ok, result.ok ? '' : result.error);
  return result.value;
}

test('values become text the same way wherever text is needed', () => {
  assert.equal(text('${user.name}'), 'Ada');
  assert.equal(text('${user.id}'), '9');
  assert.equal(text('${user.score}'), '1.5');
  assert.equal(text('${user.admin}'), 'true');
  assert.equal(text('${request.query.empty}'), '');
  assert.equal(text('${user.ids}'), '[1,2,3]');
  assert.equal(text('${user.address}'), '{"city":"Leeds"}');
  assert.equal(text('ids=${user.ids}; at ${user.address}'), 'ids=[1,2,3]; at {"city":"Leeds"}');
  assert.equal(text('${user.name} is ${user.id}'), 'Ada is 9');
  assert.equal(text('price: $${amount}'), 'price: ${amount}');
});

test('a whole-string reference with no value renders as nothing, so the key can be left out', () => {
  assert.equal(text('${request.query.missing}'), undefined);
  assert.equal(text('${user.nothing}'), undefined);
});

test('a reference with no value inside other text is an error naming it', () => {
  for (const template of ['lang=${request.query.missing}', '${user.nothing}!', '${user.name}${user.ghost}']) {
    const result = renderText(template, values);
    assert.equal(result.ok, false);
    assert.match(result.ok ? '' : result.error, /^no value for \$\{(request\.query\.missing|user\.nothing|user\.ghost)\}$/);
  }
  assert.deepEqual(renderText('a ${request.query.missing}', values), { ok: false, error: 'no value for ${request.query.missing}' });
});

test('a whole-string reference in a body keeps its type, and text in a body is text', () => {
  assert.deepEqual(
    json({ post: '${request.body.postId}', draft: '${request.body.draft}', tags: '${request.body.tags}', by: 'user ${user.id}', at: '${user.address}', n: 3, none: null }),
    { post: 7, draft: false, tags: ['a', 'b'], by: 'user 9', at: { city: 'Leeds' }, n: 3, none: null },
  );
  assert.deepEqual(json('${request.body}'), values.request.body);
});

test('a missing value is left out of a body map, is null in a body list, and leaves no body at the top', () => {
  assert.deepEqual(json({ a: '${request.body.missing}', b: '${user.nothing}', c: 1 }), { c: 1 });
  assert.deepEqual(json(['${request.body.missing}', '${user.nothing}', 1]), [null, null, 1]);
  assert.deepEqual(json({ list: [{ x: '${user.ghost}' }] }), { list: [{}] });
  assert.equal(json('${request.body.missing}'), undefined);
  assert.deepEqual(renderJson({ a: ['x ${user.ghost}'] }, values), { ok: false, error: 'no value for ${user.ghost}' });
});

test('references read own properties only, and nothing through a string or null', () => {
  for (const path of ['user.__proto__', 'user.constructor', 'user.toString', 'user.name.length', 'user.nothing.x', 'user.ids.length', 'ghost.id', 'user.ids[7]']) {
    assert.equal(text(`\${${path}}`), undefined, path);
  }
  assert.equal(text('${user.ids[1]}'), '2');
  assert.equal(text('${user.address.city}'), 'Leeds');
});

test('request header names are read ignoring case', () => {
  assert.equal(text('${request.headers.Authorization}'), 'Bearer abc');
  assert.equal(text('${request.headers.AUTHORIZATION}'), 'Bearer abc');
});

test('a plain number after a dot reads a list item, and still reads a map key of the same name', () => {
  assert.equal(text('${user.ids.0}'), '1');
  assert.equal(text('${user.ids.2}'), '3');
  assert.deepEqual(json({ tag: '${request.body.tags.1}' }), { tag: 'b' });
  const digits = { stats: { '2024': 12, '0': 'zero', '01': 'padded' }, list: ['a', 'b'] };
  const read = (template: string) => {
    const result = renderText(template, digits);
    assert.ok(result.ok, result.ok ? '' : result.error);
    return result.value;
  };
  assert.equal(read('${stats.2024}'), '12');
  assert.equal(read('${stats.0}'), 'zero');
  assert.equal(read('${stats.01}'), 'padded');
  assert.equal(read('${list.01}'), undefined, 'only a plain number reads an item');
  assert.equal(read('${list.-1}'), undefined);
  assert.equal(read('${list.2}'), undefined);
  assert.equal(read('${stats[0]}'), undefined, '[n] still reads only a list');
});
