import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coveredBy, inRange, isEmptyRange, parseAppVersion, parseRange, type Range } from '@stackpose/core';

function range(text: string): Range {
  const read = parseRange(text);
  assert.ok(read.ok, `${text}: ${read.ok ? '' : read.message}`);
  return read.range;
}

/** Whether each version is in the range, as a string of y and n, for compact tables. */
function marks(text: string, versions: readonly string[]): string {
  const read = range(text);
  return versions
    .map((version) => {
      const parsed = parseAppVersion(version);
      assert.ok(parsed, version);
      return inRange(read, parsed) ? 'y' : 'n';
    })
    .join('');
}

test('an app version is 1 to 3 numbers, zeros filled in, with a -pre or +build suffix ignored', () => {
  assert.deepEqual(parseAppVersion('4.2.7'), [4, 2, 7]);
  assert.deepEqual(parseAppVersion('4.2'), [4, 2, 0]);
  assert.deepEqual(parseAppVersion('4'), [4, 0, 0]);
  assert.deepEqual(parseAppVersion('4.2.0-beta.1'), [4, 2, 0]);
  assert.deepEqual(parseAppVersion('4.2+123'), [4, 2, 0]);
  assert.deepEqual(parseAppVersion('4.2.0-rc.1+build.5'), [4, 2, 0]);
  assert.deepEqual(parseAppVersion('04.02.007'), [4, 2, 7]);
  assert.deepEqual(parseAppVersion(' 4.2.7 '), [4, 2, 7]);
  for (const bad of ['', 'v4.2.0', '4.2.0.1', '4..2', '4.2.', 'four', '4.2.0-', '4.2.0 beta', '1234567890', '4.x', '-1']) {
    assert.equal(parseAppVersion(bad), undefined, bad);
  }
});

test('comparators, with partial versions as npm reads them', () => {
  const versions = ['4.1.9', '4.2.0', '4.2.1', '4.3.0', '5.0.0'];
  assert.equal(marks('>=4.2.0', versions), 'nyyyy');
  assert.equal(marks('>4.2.0', versions), 'nnyyy');
  assert.equal(marks('<4.2.1', versions), 'yynnn');
  assert.equal(marks('<=4.2.1', versions), 'yyynn');
  assert.equal(marks('=4.2.1', versions), 'nnynn');
  assert.equal(marks('4.2.1', versions), 'nnynn');
  assert.equal(marks('>4.2', versions), 'nnnyy');
  assert.equal(marks('<=4.2', versions), 'yyynn');
  assert.equal(marks('>4', versions), 'nnnny');
  assert.equal(marks('<5', versions), 'yyyyn');
  assert.equal(marks('>= 4.2.1', versions), 'nnyyy');
});

test('x-ranges and *', () => {
  const versions = ['3.9.9', '4.0.0', '4.2.0', '4.2.9', '4.3.0', '5.0.0'];
  assert.equal(marks('4.x', versions), 'nyyyyn');
  assert.equal(marks('4', versions), 'nyyyyn');
  assert.equal(marks('4.2.x', versions), 'nnyynn');
  assert.equal(marks('4.2.*', versions), 'nnyynn');
  assert.equal(marks('4.2', versions), 'nnyynn');
  assert.equal(marks('*', versions), 'yyyyyy');
  assert.equal(marks('x', versions), 'yyyyyy');
  assert.equal(marks('>=4.x', versions), 'nyyyyy');
});

test('^ and ~, including below 1.0.0', () => {
  assert.equal(marks('^4.2.1', ['4.2.0', '4.2.1', '4.9.0', '5.0.0']), 'nyyn');
  assert.equal(marks('^0.2.3', ['0.2.2', '0.2.3', '0.2.9', '0.3.0']), 'nyyn');
  assert.equal(marks('^0.0.3', ['0.0.2', '0.0.3', '0.0.4']), 'nyn');
  assert.equal(marks('^4.2', ['4.1.0', '4.2.0', '4.9.9', '5.0.0']), 'nyyn');
  assert.equal(marks('^0.0', ['0.0.0', '0.0.9', '0.1.0']), 'yyn');
  assert.equal(marks('^0', ['0.0.0', '0.9.9', '1.0.0']), 'yyn');
  assert.equal(marks('~4.2.1', ['4.2.0', '4.2.1', '4.2.9', '4.3.0']), 'nyyn');
  assert.equal(marks('~4.2', ['4.1.9', '4.2.0', '4.2.9', '4.3.0']), 'nyyn');
  assert.equal(marks('~4', ['3.9.9', '4.0.0', '4.9.9', '5.0.0']), 'nyyn');
});

test('spaces mean all must hold, and || means either', () => {
  const versions = ['3.0.0', '4.0.0', '4.5.0', '5.0.0', '6.0.0', '7.1.0'];
  assert.equal(marks('>=4 <5', versions), 'nyynnn');
  assert.equal(marks('>=4 <5 || >=7', versions), 'nyynny');
  assert.equal(marks('4.x||6.x', versions), 'nyynyn');
});

test('a malformed range is refused, saying what to write', () => {
  const hint = 'use comparators such as ">=4.2.0 <5", x-ranges such as "4.x", ^ or ~, joined by spaces or ||';
  for (const bad of ['>>4', '4.2.0.1', 'four', '>=4 ||', '|| 4', '>=', '~>4', '^4.x.1', 'v4.2.0', '<=4.2.0-beta', '1234567890']) {
    const read = parseRange(bad);
    assert.equal(read.ok, false, bad);
    if (!read.ok) assert.deepEqual({ message: read.message, hint: read.hint }, { message: 'is not a valid range', hint }, bad);
  }
  assert.deepEqual(parseRange('1.2.3 - 2.0.0'), { ok: false, message: "can't be a hyphen range", hint: 'write ">=1.2.3 <=2.0.0" instead' });
  assert.deepEqual(parseRange('  '), { ok: false, message: "can't be empty", hint: 'use "*" for every version' });
});

test('a range that no version can match is empty', () => {
  assert.equal(isEmptyRange(range('>5 <4')), true);
  assert.equal(isEmptyRange(range('>=4.2.0 <4.2.0')), true);
  assert.equal(isEmptyRange(range('<0.0.0')), true);
  assert.equal(isEmptyRange(range('>5 <4 || 6.x')), false);
  assert.equal(isEmptyRange(range('>=4.2.0 <=4.2.0')), false);
});

test('a range is covered when earlier ranges already match every version it does', () => {
  assert.equal(coveredBy(range('4.x'), [range('*')]), true);
  assert.equal(coveredBy(range('4.2.x'), [range('>=4.2.0')]), true);
  assert.equal(coveredBy(range('4.x'), [range('>=4.5'), range('<4.5')]), true);
  assert.equal(coveredBy(range('4.x'), [range('>=4.5'), range('<4.4')]), false);
  assert.equal(coveredBy(range('>=4.2.0'), [range('4.x')]), false);
  assert.equal(coveredBy(range('<4.2.0'), [range('>=4.2.0')]), false);
  assert.equal(coveredBy(range('4.2.0'), [range('<4.2.0'), range('>4.2.0')]), false);
  assert.equal(coveredBy(range('4.2.0'), []), false);
});
