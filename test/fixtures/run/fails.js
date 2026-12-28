// A test file with a check that fails.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mark } from './mark.js';

test('the failing fixture ran', () => {
  mark('fails');
  assert.equal(1 + 1, 3, 'a check that fails on purpose');
});
