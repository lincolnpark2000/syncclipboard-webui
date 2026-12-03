import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('upload limits are configurable and 0 forwards attachments beyond the previous ceiling', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'syncclip-upload-test-'));
  const events = new EventEmitter();
  const authorized = 'Basic ' + Buffer.from('upload-user:upload-password').toString('base64');
  const contents = Buffer.alloc(1024 ** 2 + 1, 7);
  let received = 0;
  let published = 0;
  const upstream = createServer(async (req, res) => {
    if (req.headers.authorization !== authorized) return res.writeHead(401).end();
    if (req.url === '/api/history/query') return res.end('[]');
    if (req.url === '/file/sample.bin') {
      for await (const chunk of req) received += chunk.length;
      return res.end();
    }
    if (req.url === '/file/large.bin') {
      events.emit('large', req.headers['content-length']);
      req.resume();
      return;
    }
    if (req.url === '/SyncClipboard.json' && req.method === 'PUT') {
      for await (const _ of req) { /* Consume the JSON body. */ }
      published++;
      return res.end();
    }
    res.writeHead(404).end();
  }).listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(async () => {
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  for (const mb of [1, 0, 4096]) await t.test('MAX_UPLOAD_MB=' + mb, async (tt) => {
    const app = spawn(process.execPath, [fileURLToPath(new URL('../server/index.mjs', import.meta.url))], {
      env: {
        ...process.env, SESSION_DIR: join(directory, String(mb)), MAX_UPLOAD_MB: String(mb),
        SYNC_SERVER_URLS: '', SYNC_DEFAULT_SERVER: '', HOST: '127.0.0.1', PORT: '0',
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    tt.after(async () => {
      if (app.exitCode !== null || app.signalCode !== null) return;
      const stopped = once(app, 'exit');
      app.kill();
      await stopped;
    });

    const [output] = await once(app.stdout, 'data', { signal: AbortSignal.timeout(5000) });
    const port = /listening on port (\d+)/.exec(output.toString())?.[1];
    assert(port);
    const base = 'http://127.0.0.1:' + port;
    assert.equal((await (await fetch(base + '/api/config')).json()).uploadMB, mb);
    const login = await fetch(base + '/api/session', {
      method: 'POST', headers: { 'X-Clipboard-UI': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        server: 'http://127.0.0.1:' + upstream.address().port, username: 'upload-user', password: 'upload-password',
      }),
    });
    assert.equal(login.status, 200);
    const headers = { Cookie: login.headers.get('set-cookie').split(';')[0], 'X-Clipboard-UI': '1', 'X-File-Type': 'File' };
    const endpoint = base + '/api/current/file';
    const response = await fetch(endpoint, { method: 'PUT', headers: { ...headers, 'X-File-Name': 'sample.bin' }, body: contents });
    const expected = mb === 1 ? 0 : mb === 0 ? 1 : 2;
    assert.equal(response.status, mb === 1 ? 413 : 200);
    assert.equal(received, expected * contents.length);
    assert.equal(published, expected);
    if (mb === 1) return;

    // Verify the size gate with a declared 2 GiB + 1 byte without transferring a multi-gigabyte fixture.
    const length = 2 * 1024 ** 3 + 1;
    const forwarded = once(events, 'large', { signal: AbortSignal.timeout(5000) });
    const large = request(endpoint, {
      method: 'PUT', headers: { ...headers, 'X-File-Name': 'large.bin', 'Content-Length': length },
    });
    large.on('response', (reply) => reply.resume());
    large.on('error', () => {});
    try {
      large.write('a');
      assert.deepEqual(await forwarded, [String(length)]);
    } finally {
      large.destroy();
    }
    assert.equal(published, expected);
  });
});
