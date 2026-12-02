import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { EncryptedStore } from '../server/sessions.mjs';

test('an authenticated user can share only one attachment with anonymous visitors', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'syncclip-share-test-'));
  const hash = 'A'.repeat(64);
  const content = Buffer.from('test attachment bytes');
  const authorization = 'Basic ' + Buffer.from('test-user:test-password').toString('base64');
  const apiPath = '/api/history/File/' + hash;
  let deleted = false;
  let acceptsAuth = true;
  let app;
  const upstream = createServer((req, res) => {
    if (!acceptsAuth || req.headers.authorization !== authorization) return res.writeHead(401).end();
    if (req.url === '/api/history/query') return res.end('[]');
    if (req.url === '/api/history/File-' + hash) {
      return res.end(JSON.stringify({ type: 'File', hash, text: '测试.txt', hasData: true, isDeleted: deleted }));
    }
    if (req.url === '/api/history/File-' + hash + '/data') {
      return res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': content.length }).end(content);
    }
    res.writeHead(404).end();
  }).listen(0, '127.0.0.1');
  await once(upstream, 'listening');

  async function start(origin = '') {
    app = spawn(process.execPath, [fileURLToPath(new URL('../server/index.mjs', import.meta.url))], {
      env: { ...process.env, SESSION_DIR: directory, SYNC_SERVER_URLS: '', WEBUI_SHARE_ORIGIN: origin, HOST: '127.0.0.1', PORT: '0' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const [output] = await once(app.stdout, 'data', { signal: AbortSignal.timeout(5000) });
    const port = /listening on port (\d+)/.exec(output.toString())?.[1];
    assert(port, 'WebUI did not announce its HTTP listener');
    return 'http://127.0.0.1:' + port;
  }

  async function stop() {
    if (app && app.exitCode === null && app.signalCode === null) {
      const exited = once(app, 'exit');
      app.kill();
      await exited;
    }
  }

  try {
    let base = await start('https://downloads.example.test');
    const headers = { 'x-clipboard-ui': '1', 'content-type': 'application/json' };
    assert.equal((await fetch(base + apiPath + '/share', { method: 'POST', headers })).status, 401);
    const login = await fetch(base + '/api/session', {
      method: 'POST', headers, body: JSON.stringify({
        server: 'http://127.0.0.1:' + upstream.address().port,
        username: 'test-user', password: 'test-password', remember: true,
      }),
    });
    assert.equal(login.status, 200);
    const owner = { ...headers, Cookie: login.headers.get('set-cookie').split(';', 1)[0] };
    const creation = await fetch(base + apiPath + '/share', { method: 'POST', headers: owner });
    assert.equal(creation.status, 201);
    const { url } = await creation.json();
    assert.match(url, /^https:\/\/downloads\.example\.test\/share\/[A-Za-z0-9_-]{32}$/);
    const path = new URL(url).pathname;
    assert.equal((await fetch(base + apiPath + '/download')).status, 401);
    assert.equal((await fetch(base + path + '/anything')).status, 404);
    assert.equal((await fetch(base + path, { method: 'POST' })).status, 405);
    assert.equal((await fetch(base + '/api/session', { method: 'DELETE', headers: owner })).status, 200);

    await stop();
    base = await start();
    const guest = await fetch(base + path, { headers: { 'Sec-Fetch-Site': 'cross-site' } });
    assert.equal(guest.status, 200);
    assert.equal(guest.headers.get('content-type'), 'application/octet-stream');
    assert.equal(guest.headers.get('content-disposition'), "attachment; filename*=UTF-8''%E6%B5%8B%E8%AF%95.txt");
    assert.equal(guest.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Buffer.from(await guest.arrayBuffer()), content);
    const head = await fetch(base + path, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), String(content.length));
    assert.equal(await head.text(), '');

    deleted = true;
    assert.equal((await fetch(base + path)).status, 404);
    deleted = false;
    acceptsAuth = false;
    assert.equal((await fetch(base + path)).status, 404);
    acceptsAuth = true;
    await stop();
    const store = new EncryptedStore(directory, 'shares.enc');
    const token = path.split('/').pop();
    store.save(token, { ...store.get(token), expires: Date.now() - 1000 });
    base = await start();
    assert.equal((await fetch(base + path)).status, 404);
  } finally {
    await stop();
    await new Promise((resolve) => upstream.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
