import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeUtcInstant } from '../public/utc-instant.js';

test('normalizes only canonical UTC whole-second or millisecond instants', () => {
  assert.equal(normalizeUtcInstant('2026-12-02T03:01:21Z'), '2026-12-02T03:01:21.000Z');
  assert.equal(normalizeUtcInstant('2026-12-02T03:01:21.123Z'), '2026-12-02T03:01:21.123Z');

  for (const value of [
    undefined, null, '', ' ', '2026-12-02',
    '2026-12-02T03:01:21+00:00', 'Wed, 02 Dec 2026 03:01:21 GMT',
    '2026-12-02T03:01:21.1Z', '2026-12-02T03:01:21.1234Z',
    '2026-02-30T03:01:21Z', '2026-12-02T03:01:21Z ',
    123, {}, []
  ]) assert.equal(normalizeUtcInstant(value), null, String(value));
});
