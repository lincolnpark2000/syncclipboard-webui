import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { FileManagement } from '../server/file-management.mjs';
import { SyncClipboard } from '../server/syncclipboard.mjs';

test('file management uses a confirmed snapshot, skips changed and current files, and excludes text from clear all', async (t) => {
  const files = new Map();
  const patches = [];
  const pages = [];
  const time = new Date(Date.now() - 60_000).toISOString();
  const session = { server: 'http://fixture.test', username: 'fixture', authorization: '' };
  function add(type, text) {
    const hash = createHash('sha256').update(type + ':' + text).digest('hex').toUpperCase();
    const key = type + '-' + hash;
    files.set(key, { type, hash, text, size: 100, createTime: time, lastModified: time, version: 3, hasData: type !== 'Text' });
    return key;
  }
  const one = add('File', 'one.md');
  const two = add('Image', 'two.png');
  const protectedAtList = add('File', 'current.pdf');
  const newestCurrent = add('File', 'new-current.bin');
  const text = add('Text', 'saved text');
  const group = add('Group', 'folder');
  for (let index = 0; index < 50; index++) add('File', 'report-' + index + '.csv');
  let current = protectedAtList;
  t.mock.method(globalThis, 'fetch', async (target, { method, body }) => {
    const path = new URL(target).pathname;
    if (path === '/api/history/query') {
      const page = Number(body.get('Page'));
      pages.push(page);
      assert.equal(body.get('Types'), 'Image,File,Group');
      assert(body.get('Before'));
      return Response.json([...files.values()].slice(50 * (page - 1), 50 * page));
    }
    if (path === '/SyncClipboard.json') return Response.json(files.get(current));
    const match = /^\/api\/history\/(Text|Image|File|Group)[-/]([A-F0-9]{64})$/.exec(path);
    const key = match[1] + '-' + match[2];
    const record = files.get(key);
    if (!record) return new Response(null, { status: 404 });
    if (method === 'PATCH') {
      assert.deepEqual(JSON.parse(body), { isDelete: true, version: record.version + 1 });
      record.isDeleted = true;
      record.version++;
      patches.push(key);
    }
    return Response.json(record);
  });
  const service = new FileManagement();
  t.after(() => service.close());
  const client = new SyncClipboard(session.server, session.authorization, new AbortController().signal);
  async function done() {
    for (let index = 0; index < 100; index++) {
      const status = service.status(session);
      if (status.phase === 'done') return status;
      await setTimeout(5);
    }
    assert.fail('Deletion did not finish');
  }
  const first = await service.list(session, client);
  assert.deepEqual(pages, [1, 2]);
  assert.equal(first.records.filter(({ current }) => current).length, 1);
  assert.equal(first.records.length, 55);
  assert.throws(() => service.start(session, { id: first.id, keys: [one] }), { status: 400 });
  assert.throws(() => service.start(session, { id: first.id, keys: [text], confirm: true }), { status: 400 });
  assert.throws(() => service.start({ ...session, username: 'other' }, { id: first.id, all: true, confirm: true }), { status: 409 });
  assert.deepEqual(patches, []);
  files.get(two).version++;
  service.start(session, { id: first.id, keys: [one, two, protectedAtList], confirm: true });
  const selected = await done();
  assert.equal(selected.removed, 1);
  assert.equal(selected.skipped, 1);
  assert.deepEqual(patches, [one]);

  const everything = await service.list(session, client);
  const arrived = add('File', 'after-confirmation.pdf');
  current = newestCurrent;
  service.start(session, { id: everything.id, all: true, confirm: true });
  const cleared = await done();
  assert.equal(cleared.removed, 52);
  assert.equal(cleared.skipped, 1);
  assert.equal(files.get(group).isDeleted, true);
  for (const key of [text, protectedAtList, newestCurrent, arrived]) assert.equal(files.get(key).isDeleted, undefined);
});
