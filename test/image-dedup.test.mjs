import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { PNG } from 'pngjs';
import { ImageDedup } from '../server/image-dedup.mjs';
import { HistoryDedup } from '../server/history-dedup.mjs';
import { pixelDigest } from '../server/png-pixels.mjs';
import { EncryptedStore } from '../server/sessions.mjs';
import { SyncClipboard } from '../server/syncclipboard.mjs';

function makeImage(deflateLevel, changed = false) {
  const image = new PNG({ width: 24, height: 18 });
  for (let i = 0; i < image.data.length; i++) image.data[i] = i % 243;
  if (changed) image.data[0]++;
  return PNG.sync.write(image, { deflateLevel });
}

test('PNG identity ignores lossless re-encoding but distinguishes individual pixel changes', () => {
  const original = makeImage(9);
  const copy = makeImage(0);
  assert.notDeepEqual(original, copy);
  assert.equal(pixelDigest(original), pixelDigest(copy));
  assert.notEqual(pixelDigest(original), pixelDigest(makeImage(9, true)));
  assert.equal(pixelDigest(Buffer.from('not a PNG')), null);
});

test('small corner transparency differences are ignored without matching other pixel changes', () => {
  const image = new PNG({ width: 100, height: 100 });
  image.data.fill(255);
  const original = pixelDigest(PNG.sync.write(image));
  image.data[3] = 0;
  assert.equal(pixelDigest(PNG.sync.write(image)), original);
  image.data[0] = 254;
  assert.notEqual(pixelDigest(PNG.sync.write(image)), original);
  image.data[0] = 255;
  image.data[(100 * 50 + 50) * 4 + 3] = 254;
  assert.notEqual(pixelDigest(PNG.sync.write(image)), original);
});

test('the saved switch cleans recent duplicates and historical cleanup honours selected keepers and one-click defaults', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'syncclip-dedup-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const rulesPath = join(directory, 'rules');
  await mkdir(rulesPath);
  const shares = new EncryptedStore(directory, 'shares.enc');
  const authorization = 'Basic ' + Buffer.from('test-user:password').toString('base64');
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const rows = new Map();
  const files = new Map();
  const deletions = [];
  let current;
  const upstream = createServer(async (req, res) => {
    if (req.headers.authorization !== authorization) return res.writeHead(401).end();
    const send = (body) => res.end(JSON.stringify(body));
    if (req.url === '/api/history/query') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const query = new URLSearchParams(Buffer.concat(chunks).toString());
      assert([null, 'Image'].includes(query.get('Types')));
      assert(query.get('Before'));
      return send([...rows.values()]);
    }
    if (req.url === '/SyncClipboard.json') return send(current ? { type: 'Image', hash: current } : { type: 'Text', text: '' });
    const match = /^\/api\/history\/Image[-/]([A-F0-9]{64})(\/data)?$/.exec(req.url);
    const row = rows.get(match?.[1]);
    if (!row) return res.writeHead(404).end();
    if (match[2]) return res.end(files.get(row.hash));
    if (req.method === 'PATCH') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const change = JSON.parse(Buffer.concat(chunks).toString());
      assert.equal(change.isDelete, true);
      assert.equal(change.version, row.version + 1);
      row.isDeleted = true;
      row.version = change.version;
      deletions.push(row.hash);
    }
    send(row);
  }).listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const session = { server: 'http://127.0.0.1:' + upstream.address().port, username: 'test-user', authorization };
  const client = new SyncClipboard(session.server, authorization, new AbortController().signal);
  let dedup = new ImageDedup(new EncryptedStore(rulesPath, 'dedup.enc'), new Set(), shares);
  const historical = new HistoryDedup(shares);
  t.after(async () => {
    dedup.close();
    historical.close();
    await new Promise((resolve) => upstream.close(resolve));
  });
  function add(id, data, fields) {
    const hash = id.repeat(64);
    rows.set(hash, { type: 'Image', hash, text: id + '.png', hasData: true, size: data.length,
      createTime: new Date(now).toISOString(), lastModified: new Date(now).toISOString(), version: 4, ...fields });
    files.set(hash, data);
    return hash;
  }

  const baseline = add('A', makeImage(9));
  assert.equal(dedup.state(session).mode, 'off');
  await assert.rejects(dedup.configure(session, { mode: 'clean' }, client), { status: 400 });
  await assert.rejects(dedup.configure(session, { mode: 'preview' }, client), { status: 400 });
  await dedup.configure(session, { mode: 'clean', confirm: true }, client);
  dedup.close();
  dedup = new ImageDedup(new EncryptedStore(rulesPath, 'dedup.enc'), new Set(), shares);
  assert.equal(dedup.state(session).mode, 'clean');
  now += 100;
  const duplicate = add('D', makeImage(9));
  current = add('E', makeImage(0));
  const starred = add('F', makeImage(0), { starred: true });
  const shared = add('1', makeImage(0));
  shares.save('existing-share', { server: session.server, ref: { type: 'Image', hash: shared }, expires: now + 60_000 });
  const different = add('2', makeImage(0, true));
  await dedup.tick();
  now += 10_100;
  await dedup.tick();
  assert.deepEqual(deletions, [duplicate]);
  for (const key of [baseline, current, starred, shared, different]) {
    assert.notEqual(rows.get(key).isDeleted, true);
  }
  assert.equal(dedup.state(session).removed, 1);
  assert.equal(dedup.state({ ...session, username: 'another-user' }).mode, 'off');
  await dedup.configure(session, { mode: 'off' }, client);
  assert.equal(dedup.state(session).mode, 'off');

  const old = new Date(now - 40 * 86400_000).toISOString();
  const olderCopy = add('3', makeImage(0), { createTime: old });
  const olderDifferent = add('4', makeImage(9, true), { createTime: old });
  const chosen = add('5', makeImage(0, true), { createTime: old });
  const unselected = add('6', makeImage(9, true), { createTime: old });
  const scan = historical.start(session, 'deep');
  assert.equal(scan.phase, 'scanning');
  async function waitForResults() {
    for (let attempt = 0; attempt < 100; attempt++) {
      const status = historical.status(session);
      if (status.phase === 'ready') return status;
      assert.notEqual(status.phase, 'error', status.error);
      await setTimeout(10);
    }
    assert.fail('History job did not finish');
  }
  const history = await waitForResults();
  assert.equal(history.groupCount, 2);
  assert.deepEqual(deletions, [duplicate]);
  assert.equal(historical.status({ ...session, username: 'another-user' }).phase, 'idle');
  const selected = history.groups.find((group) => group.copies.some(({ hash }) => hash === chosen));
  assert.throws(() => historical.clean(session, { id: history.id, all: true }), { status: 400 });
  historical.clean(session, { id: history.id, selected: [{ group: selected.id, keep: chosen }], confirm: true });
  const partial = await waitForResults();
  assert.equal(partial.removed, 3);
  assert.equal(rows.get(chosen).isDeleted, undefined);
  assert.equal(rows.get(baseline).isDeleted, undefined);
  for (const key of [olderDifferent, different, unselected]) assert.equal(rows.get(key).isDeleted, true);

  historical.clean(session, { id: history.id, all: true, confirm: true });
  const bulk = await waitForResults();
  assert.equal(bulk.removed, 2);
  for (const key of [baseline, olderCopy]) assert.equal(rows.get(key).isDeleted, true);
  for (const key of [current, starred, shared]) assert.equal(rows.get(key).isDeleted, undefined);
});

test('quick scanning uses content checksums only for candidates and deep scanning adds groups across all record types', async (t) => {
  const stamp = new Date(Date.now() - 60_000).toISOString();
  const sha256 = (value) => createHash('sha256').update(value).digest('hex');
  const records = new Map();
  function add(type, name, data, checksum = true) {
    const hash = sha256(type + ':' + name + ':' + records.size).toUpperCase();
    const attachment = data && Buffer.from(data);
    records.set(type + '-' + hash, { row: { hash, type, text: name, hasData: Boolean(attachment),
      size: attachment?.length ?? name.length, version: 1, createTime: stamp, lastModified: stamp },
    attachment, checksum });
    return hash;
  }
  add('Text', 'identical text');
  const current = add('Text', 'identical text');
  add('Text', 'different text');
  const textPreviewOne = add('Text', 'same prefix');
  const textPreviewTwo = add('Text', 'same prefix');
  for (const hash of [textPreviewOne, textPreviewTwo]) records.get('Text-' + hash).row.size = 12000;
  add('File', 'budget.xlsx', 'same file');
  add('File', 'backup.xlsx', 'same file');
  const different = add('File', 'budget.xlsx', 'diff file');
  const unique = add('File', 'big.bin', 'unique length outside all candidates');
  add('Group', 'report.txt\nlogo.svg', 'test bundle bytes', false);
  add('Group', 'report.txt\nlogo.svg', 'test bundle bytes', false);
  const pngOne = add('Image', 'one.png', makeImage(0));
  const pngTwo = add('Image', 'two.png', makeImage(9));
  add('Image', 'name.jpg', 'identical image bytes');
  add('Image', 'copy.jpg', 'identical image bytes');
  for (let i = 0; i < 45; i++) add('Text', 'additional text ' + i);

  const requests = [];
  const patches = [];
  const pages = [];
  t.mock.method(globalThis, 'fetch', async (url, { method, body, headers }) => {
    const route = new URL(url).pathname;
    if (route === '/api/history/query') {
      assert.equal(body.get('Types'), null);
      assert(body.get('Before'));
      const page = Number(body.get('Page'));
      pages.push(page);
      return Response.json([...records.values()].map(({ row }) => row).slice(50 * (page - 1), 50 * page));
    }
    if (route === '/SyncClipboard.json') return Response.json({ type: 'Text', hash: current });
    const [, type, hash, data] = /^\/api\/history\/(Text|Image|File|Group)[-/]([A-F0-9]{64})(\/data)?$/.exec(route);
    const entry = records.get(type + '-' + hash);
    if (data) {
      requests.push({ hash, range: headers.Range });
      const digest = entry.checksum ? { 'X-SyncClipboard-Transfer-Data-Hash': sha256(entry.attachment) } : {};
      return headers.Range
        ? new Response(entry.attachment.subarray(0, 1), { status: 206, headers: digest })
        : new Response(entry.attachment, { headers: digest });
    }
    if (method === 'PATCH') {
      assert.deepEqual(JSON.parse(body), { isDelete: true, version: entry.row.version + 1 });
      entry.row = { ...entry.row, isDeleted: true, version: entry.row.version + 1 };
      patches.push(hash);
    }
    return Response.json(entry.row);
  });
  const session = { server: 'http://dedup.test', username: 'test-user', authorization: '' };
  const history = new HistoryDedup({ entries: () => [] });
  t.after(() => history.close());
  async function ready() {
    for (let i = 0; i < 100; i++) {
      const status = history.status(session);
      if (status.phase === 'ready') return status;
      assert.notEqual(status.phase, 'error', status.error);
      await setTimeout(10);
    }
    assert.fail('History job did not finish');
  }

  history.start(session, 'quick');
  const quick = await ready();
  assert.equal(quick.groupCount, 3);
  assert.equal(quick.skipped, 4);
  assert.deepEqual(pages, [1, 2]);
  assert.equal(requests.length, 7);
  assert(requests.every(({ range, hash }) => range === 'bytes=0-0' && ![unique, pngOne, pngTwo].includes(hash)));
  assert.deepEqual(patches, []);
  assert(!quick.groups.some(({ copies }) => copies.some(({ hash }) => hash === different)));

  requests.length = 0;
  history.start(session, 'deep');
  const deep = await ready();
  assert.equal(deep.skipped, 2);
  assert.equal(deep.groupCount, 5);
  assert.deepEqual([...new Set(deep.groups.map(({ copies }) => copies[0].type))].sort(), ['File', 'Group', 'Image', 'Text']);
  assert(deep.groups.some(({ copies }) => copies.some(({ hash }) => hash === pngOne) && copies.some(({ hash }) => hash === pngTwo)));
  assert.deepEqual(patches, []);
  history.clean(session, { id: deep.id, all: true, confirm: true });
  const cleaned = await ready();
  assert.equal(cleaned.removed, 5);
  assert(!patches.some((hash) => [current, unique, different].includes(hash)));
});
