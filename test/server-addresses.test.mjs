import assert from 'node:assert/strict';
import test from 'node:test';
import { loginServer, serverAllowlist } from '../server/syncclipboard.mjs';

const internal = 'http://syncclipboard-server:5033';
const publicAddress = 'http://clipboard.example.com:5033';

test('a blank allowlist accepts the address supplied on the login form', () => {
  assert.equal(loginServer('clipboard.example.com:5033/', serverAllowlist()), publicAddress);
  assert.equal(loginServer(internal, serverAllowlist(' ')), internal);
  assert.equal(loginServer('https://another.example.com', serverAllowlist()), 'https://another.example.com');
  assert.throws(() => loginServer('file:///clipboard', serverAllowlist()), { status: 400 });
});

test('an explicitly configured allowlist limits accepted addresses', () => {
  const allowed = serverAllowlist(internal + ', ' + publicAddress + '/,');
  assert.equal(loginServer('clipboard.example.com:5033', allowed), publicAddress);
  assert.equal(loginServer(internal, allowed), internal);
  assert.throws(() => loginServer('https://other.example.com', allowed), { status: 400 });
});
