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

test('a WebUI root address uses the configured upstream or gets a specific error', () => {
  const webUI = 'https://ui.example.com:88/';
  const webUIHosts = ['ui.example.com:88'];
  const allowed = serverAllowlist(internal);
  assert.equal(loginServer(webUI, allowed, { webUIHosts, defaultServer: internal }), internal);
  assert.equal(loginServer(webUI + 'sync', serverAllowlist(), { webUIHosts, defaultServer: internal }), webUI + 'sync');
  assert.throws(() => loginServer(webUI, serverAllowlist(), { webUIHosts }), {
    status: 400, message: '这是 WebUI 的打开地址，请填写 SyncClipboard 服务端地址。',
  });
});
