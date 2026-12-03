import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { EncryptedStore } from '../server/sessions.mjs';

const entry = fileURLToPath(new URL('../server/index.mjs', import.meta.url));

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill();
  await exited;
}

test('a kept session survives restart, renews, and can be revoked permanently', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'syncclip-session-test-'));
  const children = [];
  const username = 'test-user';
  const password = 'a-test-password';
  const authorization = 'Basic ' + Buffer.from(username + ':' + password).toString('base64');
  let acceptCredentials = true;
  const upstream = createServer((req, res) => {
    if (!acceptCredentials || req.headers.authorization !== authorization) {
      res.writeHead(401).end();
    } else if (req.url === '/api/history/query') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('[]');
    } else if (req.url === '/api/version') {
      res.end('3.3.5');
    } else {
      res.writeHead(404).end();
    }
  }).listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const server = 'http://127.0.0.1:' + upstream.address().port;
  const requestHeaders = { 'x-clipboard-ui': '1', 'content-type': 'application/json' };

  async function start() {
    const child = spawn(process.execPath, [entry], {
      env: { ...process.env, SESSION_DIR: directory, SYNC_SERVER_URLS: '', SYNC_DEFAULT_SERVER: server, HOST: '127.0.0.1', PORT: '0' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    children.push(child);
    const [output] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) });
    const port = /listening on port (\d+)/.exec(output.toString())?.[1];
    assert(port, 'WebUI did not announce its HTTP listener');
    return { child, url: 'http://127.0.0.1:' + port };
  }

  const login = (instance, remember, address = server, headers = requestHeaders) => fetch(instance.url + '/api/session', {
    method: 'POST', headers, body: JSON.stringify({ server: address, username, password, remember }),
  });

  try {
    const first = await start();
    const config = await fetch(first.url + '/api/config');
    assert.equal((await config.json()).defaultServer, server);
    const proxyOrigin = 'https://ui.example.com:88';
    const signedIn = await login(first, true, proxyOrigin + '/', { ...requestHeaders, Origin: proxyOrigin });
    assert.equal(signedIn.status, 200);
    const account = (await signedIn.json()).session;
    assert.equal(account.username, username);
    assert.equal(account.server, server);
    const header = signedIn.headers.get('set-cookie');
    assert.match(header, /HttpOnly; SameSite=Strict; Max-Age=2592000/);
    const cookie = header.split(';', 1)[0];
    const id = cookie.split('=')[1];
    assert.match(account.thumbnailScope, /^[a-f0-9]{64}$/);
    assert.notEqual(account.thumbnailScope, id);
    const encrypted = await readFile(join(directory, 'sessions.enc'));
    assert(!encrypted.includes(authorization));
    assert(!encrypted.includes(password));
    await stop(first.child);

    const store = new EncryptedStore(directory);
    store.save(id, { ...store.get(id), expires: Date.now() + 60_000 });
    const second = await start();
    const restored = await fetch(second.url + '/api/session', { headers: { Cookie: cookie } });
    assert.deepEqual((await restored.json()).session, account);
    assert.equal(restored.headers.get('set-cookie').split(';', 1)[0], cookie);
    assert.match(restored.headers.get('set-cookie'), /Max-Age=2592000/);
    const history = await fetch(second.url + '/api/history', { headers: { Cookie: cookie } });
    assert.equal(history.status, 200);
    assert.deepEqual((await history.json()).records, []);
    const signedOut = await fetch(second.url + '/api/session', {
      method: 'DELETE', headers: { ...requestHeaders, Cookie: cookie },
    });
    assert.equal(signedOut.status, 200);
    assert.match(signedOut.headers.get('set-cookie'), /Max-Age=0/);
    await stop(second.child);

    const third = await start();
    const absent = await fetch(third.url + '/api/session', { headers: { Cookie: cookie } });
    assert.equal((await absent.json()).session, null);
    const temporary = await login(third, false);
    assert.equal(temporary.status, 200);
    assert.notEqual((await temporary.json()).session.thumbnailScope, account.thumbnailScope);
    const temporaryHeader = temporary.headers.get('set-cookie');
    assert.doesNotMatch(temporaryHeader, /Max-Age=/);
    const browserCookie = temporaryHeader.split(';', 1)[0];
    acceptCredentials = false;
    const rejected = await fetch(third.url + '/api/history', { headers: { Cookie: browserCookie } });
    assert.equal(rejected.status, 401);
    assert.match(rejected.headers.get('set-cookie'), /Max-Age=0/);
    const revoked = await fetch(third.url + '/api/session', { headers: { Cookie: browserCookie } });
    assert.equal((await revoked.json()).session, null);
  } finally {
    await Promise.all(children.map(stop));
    await new Promise((resolve) => upstream.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
