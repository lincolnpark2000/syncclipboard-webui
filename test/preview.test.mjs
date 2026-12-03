import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('online file previews keep authorization and preserve upstream media byte ranges', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'syncclip-preview-test-'));
  const media = 'A'.repeat(64);
  const unsafe = 'B'.repeat(64);
  const group = 'C'.repeat(64);
  const file = Buffer.from('0123456789');
  const authorized = 'Basic ' + Buffer.from('test-user:test-password').toString('base64');
  let honorsRange = true;
  let rangeEncoding;
  const queriedTypes = [];
  const upstream = createServer(async (req, res) => {
    if (req.headers.authorization !== authorized) return res.writeHead(401).end();
    if (req.url === '/api/history/query') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      queriedTypes.push(new URLSearchParams(Buffer.concat(chunks).toString()).get('Types'));
      return res.end('[]');
    }
    if (req.url === '/api/history/Group-' + group + '/data' && req.headers.range === 'bytes=-3') {
      return res.writeHead(206, { 'Content-Type': 'application/zip', 'Content-Range': 'bytes 7-9/10', 'Content-Length': 3 })
        .end(file.subarray(7));
    }
    if (req.url === '/api/history/File-' + unsafe + '/data') {
      return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<script>active content</script>');
    }
    if (req.url === '/api/history/File-' + media + '/data') {
      const headers = { 'Content-Type': 'application/octet-stream', 'Content-Disposition': "attachment; filename*=utf-8''clip.mp4" };
      if (honorsRange && req.headers.range === 'bytes=2-5') {
        rangeEncoding = req.headers['accept-encoding'];
        return res.writeHead(206, { ...headers, 'Content-Range': 'bytes 2-5/10', 'Content-Length': 4 }).end(file.subarray(2, 6));
      }
      if (honorsRange && req.headers.range === 'bytes=100-') {
        return res.writeHead(416, { 'Content-Range': 'bytes */10' }).end();
      }
      return res.writeHead(200, { ...headers, 'Content-Length': file.length }).end(file);
    }
    res.writeHead(404).end();
  }).listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const app = spawn(process.execPath, [fileURLToPath(new URL('../server/index.mjs', import.meta.url))], {
    env: { ...process.env, SESSION_DIR: directory, SYNC_SERVER_URLS: '', SYNC_DEFAULT_SERVER: '', HOST: '127.0.0.1', PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });

  try {
    const [output] = await once(app.stdout, 'data', { signal: AbortSignal.timeout(5000) });
    const port = /listening on port (\d+)/.exec(output.toString())?.[1];
    assert(port, 'WebUI did not announce its HTTP listener');
    const base = 'http://127.0.0.1:' + port;
    const prefix = base + '/api/history/File/';
    assert.equal((await fetch(prefix + media + '/inline')).status, 401);
    const login = await fetch(base + '/api/session', {
      method: 'POST', headers: { 'X-Clipboard-UI': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ server: 'http://127.0.0.1:' + upstream.address().port, username: 'test-user', password: 'test-password' }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    for (const type of ['File', 'Group']) {
      assert.equal((await fetch(base + '/api/history?type=' + type, { headers: { Cookie: cookie } })).status, 200);
      assert.equal(queriedTypes.at(-1), type);
    }
    const groupData = base + '/api/history/Group/' + group + '/data';
    const directoryTail = await fetch(groupData, { headers: { Cookie: cookie, Range: 'bytes=-3' } });
    assert.equal(directoryTail.status, 206);
    assert.equal(directoryTail.headers.get('content-range'), 'bytes 7-9/10');
    assert.equal(await directoryTail.text(), '789');
    assert.equal((await fetch(groupData, { headers: { Range: 'bytes=-3' } })).status, 401);
    const { thumbnailScope } = (await login.json()).session;
    const headers = { Cookie: cookie, Range: 'bytes=2-5' };
    const playback = prefix + media + '/inline?playback=' + thumbnailScope;
    assert.equal((await fetch(playback)).status, 401);
    assert.equal((await fetch(prefix + media + '/inline?playback=' + media.toLowerCase(), { headers })).status, 403);
    const response = await fetch(playback, { headers });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-type'), 'video/mp4');
    assert.equal(response.headers.get('content-disposition'), 'inline');
    assert.equal(response.headers.get('accept-ranges'), 'bytes');
    assert.equal(response.headers.get('content-range'), 'bytes 2-5/10');
    assert.equal(rangeEncoding, 'identity');
    assert.equal(await response.text(), '2345');
    const outside = await fetch(prefix + media + '/inline', { headers: { ...headers, Range: 'bytes=100-' } });
    assert.equal(outside.status, 416);
    assert.equal(outside.headers.get('content-range'), 'bytes */10');
    assert.equal((await fetch(prefix + unsafe + '/inline', { headers })).status, 415);
    assert.equal((await fetch(prefix + media + '/inline', { headers: { ...headers, 'Sec-Fetch-Site': 'cross-site' } })).status, 403);

    honorsRange = false;
    const sequential = await fetch(prefix + media + '/inline', { headers });
    assert.equal(sequential.status, 200);
    assert.equal(sequential.headers.get('accept-ranges'), null);
    assert.equal(await sequential.text(), file.toString());
    const download = await fetch(prefix + media + '/download', { headers: { Cookie: cookie } });
    assert.equal(download.status, 200);
    assert.match(download.headers.get('content-disposition'), /^attachment/);
    assert.equal(await download.text(), file.toString());
  } finally {
    if (app.exitCode === null && app.signalCode === null) {
      const exited = once(app, 'exit');
      app.kill();
      await exited;
    }
    await new Promise((resolve) => upstream.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
