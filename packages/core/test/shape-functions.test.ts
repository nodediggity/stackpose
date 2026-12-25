import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shape } from '@stackpose/core';

const values = {
  feed: { items: [{ id: 1 }, { id: 2 }, { id: 3 }], empty: [], nulls: [null, 1], title: 'Feed', count: 3, info: { a: 1 }, nothing: null },
};

function shaped(respond: unknown): unknown {
  const result = shape(respond as never, values);
  assert.ok(result.ok, result.ok ? '' : result.error);
  return result.value;
}

test('$first and $count read lists, and give no value otherwise', () => {
  assert.deepEqual(shaped({ hero: { $first: '$feed.items' }, total: { $count: '$feed.items' } }), { hero: { id: 1 }, total: 3 });
  assert.deepEqual(shaped({ hero: { $first: '$feed.empty' }, total: { $count: '$feed.empty' } }), { total: 0 });
  assert.deepEqual(shaped({ hero: { $first: '$feed.nulls' }, total: { $count: '$feed.nulls' } }), { total: 2 });
  for (const input of ['$feed.title', '$feed.count', '$feed.info', '$feed.nothing', '$feed.missing']) {
    assert.deepEqual(shaped({ hero: { $first: input }, total: { $count: input }, keep: 1 }), { keep: 1 }, input);
  }
});

test('a function with no value is left out of a map and is null in a list', () => {
  assert.deepEqual(shaped({ list: [{ $first: '$feed.empty' }, { $count: '$feed.items' }] }), { list: [null, 3] });
});

test('$filter keeps the items whose fields equal where', () => {
  const inbox = {
    items: [
      { id: 1, read: false, author: { verified: true }, tag: null },
      { id: 2, read: true, author: { verified: true } },
      { id: 3, read: false, author: { verified: false } },
      'not a map',
      null,
      { id: 4, read: 'false', author: { verified: true }, tag: null },
    ],
  };
  const filtered = (where: unknown, input: unknown = '$inbox.items'): unknown => {
    const result = shape({ out: { $filter: input, where } } as never, { inbox });
    assert.ok(result.ok);
    return (result.value as { out?: unknown }).out;
  };
  assert.deepEqual(filtered({ read: false }), [inbox.items[0], inbox.items[2]]);
  assert.deepEqual(filtered({ read: false, 'author.verified': true }), [inbox.items[0]]);
  assert.deepEqual(filtered({ tag: null }), [inbox.items[0], inbox.items[5]]);
  assert.deepEqual(filtered({ read: 'nope' }), []);
  assert.deepEqual(filtered({ 'missing.field': 1 }), []);
  assert.equal(filtered({ read: false }, '$inbox'), undefined);
  assert.equal(filtered({ read: false }, '$inbox.missing'), undefined);
});

test('functions take $.x inside a $map, and other functions', () => {
  const data = { feeds: [{ items: [{ read: false }, { read: true }, { read: false }] }, { items: [] }] };
  const result = shape({ unread: { $map: '$data.feeds', to: { $count: { $filter: '$.items', where: { read: false } } } } } as never, { data });
  assert.ok(result.ok);
  assert.deepEqual(result.value, { unread: [2, 0] });
});

function one(respond: unknown): unknown {
  const result = shape({ out: respond } as never, {});
  assert.ok(result.ok);
  return (result.value as { out?: unknown }).out;
}

test('$number keeps numbers and reads plain decimal strings; anything else gives no value', () => {
  assert.equal(one({ $number: 12.5 }), 12.5);
  assert.equal(one({ $number: '12.5' }), 12.5);
  assert.equal(one({ $number: ' -3 ' }), -3);
  assert.equal(one({ $number: '0' }), 0);
  for (const input of ['', ' ', 'twelve', '1,234', '$12', '1e3', '0x10', '.5', '5.', '+5', '1.2.3', 'Infinity', '9'.repeat(400), true, null, [1], { a: 1 }]) {
    assert.equal(one({ $number: input }), undefined, JSON.stringify(input));
  }
});

test('$date writes ISO 8601 in UTC from a date-time with an offset or from milliseconds', () => {
  assert.equal(one({ $date: '2026-12-22T09:30:00+01:00' }), '2026-12-22T08:30:00.000Z');
  assert.equal(one({ $date: '2026-12-22T08:30:00Z' }), '2026-12-22T08:30:00.000Z');
  assert.equal(one({ $date: '2026-12-22T08:30Z' }), '2026-12-22T08:30:00.000Z');
  assert.equal(one({ $date: '2026-12-31T23:30:00.5-01:00' }), '2027-01-01T00:30:00.500Z');
  assert.equal(one({ $date: '2026-12-22T08:30:00.123456Z' }), '2026-12-22T08:30:00.123Z');
  assert.equal(one({ $date: '2024-02-29T00:00:00Z' }), '2024-02-29T00:00:00.000Z');
  assert.equal(one({ $date: '0050-06-01T12:00:00Z' }), '0050-06-01T12:00:00.000Z');
  assert.equal(one({ $date: '0000-02-29T00:00:00Z' }), '0000-02-29T00:00:00.000Z');
  assert.equal(one({ $date: '0001-03-01T00:30:00+01:00' }), '0001-02-28T23:30:00.000Z');
  assert.equal(one({ $date: 0 }), '1970-01-01T00:00:00.000Z');
  assert.equal(one({ $date: 1797928200000 }), '2026-12-22T08:30:00.000Z');
});

test('$date gives no value without an offset, or for other text or invalid dates', () => {
  for (const input of [
    '2026-12-22T08:30:00',
    '2026-12-22',
    '2026-12-22 08:30:00Z',
    '2026-02-29T00:00:00Z',
    '0001-02-29T00:00:00Z',
    '1900-02-29T00:00:00Z',
    '2026-13-01T00:00:00Z',
    '2026-12-22T24:00:00Z',
    '2026-12-22T08:60:00Z',
    '2026-12-22T08:30:60Z',
    '2026-12-22T08:30:00+24:00',
    'Tue, 22 Dec 2026 08:30:00 GMT',
    'yesterday',
    1.5,
    8.64e15 + 1,
    true,
    null,
  ]) {
    assert.equal(one({ $date: input }), undefined, JSON.stringify(input));
  }
});

test('$minor reads numbers and money strings exactly, with places', () => {
  const cases: [unknown, number][] = [
    ['12.34', 1234],
    ['0.29', 29],
    [0.29, 29],
    [12.3, 1230],
    [12, 1200],
    ['$$1,234.50', 123450],
    ['£12', 1200],
    ['€ 9.99', 999],
    ['USD 12.34', 1234],
    ['12.34 EUR', 1234],
    ['12.34€', 1234],
    [' -$5.00 ', -500],
    ['$$-5.00', -500],
    ['1,234,567', 123456700],
    ['87,420,877,187,928.46', 8742087718792846],
  ];
  for (const [input, minor] of cases) assert.equal(one({ $minor: input }), minor, JSON.stringify(input));
  assert.equal(one({ $minor: '¥1,500', places: 0 }), 1500);
  assert.equal(one({ $minor: '1.234', places: 3 }), 1234);
  assert.equal(one({ $minor: '1.2', places: 4 }), 12000);
});

test('$minor gives no value for more decimals than places, a decimal comma, or text that is not money', () => {
  for (const input of ['12.345', 0.001, '12,34', '1,23,456', '12.', '.5', '', 'free', '$$', '12 USD EUR', '$$12 USD', '--5', '-$-5', '1e3', 1e21, 'usd 12', '12.34.56', true, null, ['1'], { a: 1 }]) {
    assert.equal(one({ $minor: input }), undefined, JSON.stringify(input));
  }
  assert.equal(one({ $minor: '12.5', places: 0 }), undefined);
  assert.equal(one({ $minor: '9'.repeat(20) }), undefined);
  for (const places of [-1, 5, 1.5, '2', null]) assert.equal(one({ $minor: '12', places }), undefined, JSON.stringify(places));
});

test('$number, $minor and $date read text of up to 100 characters, and give no value for longer, before any pattern runs', () => {
  const read = (fn: Record<string, unknown>, v: unknown) => {
    const result = shape({ out: fn } as never, { v });
    assert.ok(result.ok, result.ok ? '' : result.error);
    return result.value;
  };
  const padded = (text: string, length: number) => ' '.repeat(length - text.length) + text;
  assert.deepEqual(read({ $number: '$v' }, padded('12.5', 100)), { out: 12.5 });
  assert.deepEqual(read({ $number: '$v' }, padded('12.5', 101)), {});
  // A well-formed decimal far longer than any amount, as an upstream could send.
  assert.deepEqual(read({ $number: '$v' }, `0.${'0'.repeat(5000)}1`), {});
  // The limit counts the text as sent, before the spaces around it are trimmed.
  assert.deepEqual(read({ $minor: '$v' }, padded('1.25', 100)), { out: 125 });
  assert.deepEqual(read({ $minor: '$v' }, padded('1.25', 101)), {});
  const date = (digits: number) => `2026-12-25T10:00:00.${'1'.repeat(digits)}Z`;
  assert.equal(date(79).length, 100);
  assert.deepEqual(read({ $date: '$v' }, date(79)), { out: '2026-12-25T10:00:00.111Z' });
  assert.deepEqual(read({ $date: '$v' }, date(80)), {});
  // Numbers aren't text, so the limit doesn't apply to them.
  assert.deepEqual(read({ $number: '$v' }, 1e300), { out: 1e300 });
});
