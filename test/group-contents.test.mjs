import assert from 'node:assert/strict';
import test from 'node:test';
import { strFromU8, strToU8, zipSync } from 'fflate';
import { loadGroupArchive } from '../src/group-contents.js';

const record = { type: 'Group', hash: 'A'.repeat(64), size: null };

test('a file group lists nested entries and previews selected files from a single whole ZIP', async (t) => {
  const zip = zipSync({
    '工作/': new Uint8Array(), '工作/报告.txt': strToU8('年度报告'),
    '第二份/报告.txt': [strToU8('另一份报告'), { level: 0 }], '图片.png': new Uint8Array(40),
  });
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(zip));
  const signal = new AbortController().signal;
  const archive = await loadGroupArchive(record, signal);
  assert.deepEqual(archive.entries.map(({ path, directory }) => ({ path, directory })), [
    { path: '工作/', directory: true },
    { path: '工作/报告.txt', directory: false },
    { path: '第二份/报告.txt', directory: false },
    { path: '图片.png', directory: false },
  ]);
  assert.equal(strFromU8(await archive.readEntry(archive.entries[2], 100, signal)), '另一份报告');
  assert.equal(strFromU8(await archive.readEntry(archive.entries[1], 100, signal)), '年度报告');
  await assert.rejects(archive.readEntry(archive.entries[3], 20, signal), /超过/);
  assert.equal(fetch.mock.callCount(), 1);
});

test('the browser reads only directory ranges when SyncClipboard supports them', async (t) => {
  const count = 1600;
  const zip = zipSync(Object.fromEntries(Array.from({ length: count }, (_, index) => [
    'documents/monthly-summary-' + index + '.txt', new Uint8Array(5),
  ])));
  const ranges = [];
  t.mock.method(globalThis, 'fetch', async (_url, { headers }) => {
    ranges.push(headers.Range);
    const [, first, last] = /^bytes=(\d*)-(\d+)$/.exec(headers.Range);
    const from = first ? Number(first) : zip.length - Number(last);
    const to = first ? Number(last) : zip.length - 1;
    return new Response(zip.subarray(from, to + 1), {
      status: 206, headers: { 'Content-Range': 'bytes ' + from + '-' + to + '/' + zip.length },
    });
  });
  const { entries: contents } = await loadGroupArchive(record, new AbortController().signal);
  assert.equal(contents.length, count);
  assert.equal(contents.at(-1).path, 'documents/monthly-summary-1599.txt');
  assert.match(ranges[0], /^bytes=-\d+$/);
  assert.match(ranges[1], /^bytes=\d+-\d+$/);
  assert.equal(ranges.length, 2);
});

test('a member outside the cached tail reads its header and compressed data only', async (t) => {
  const zip = zipSync({
    'other.bin': [new Uint8Array(80_000), { level: 0 }],
    'nested/选中.md': strToU8('这是被选中的文件'.repeat(20)),
    'end.bin': [new Uint8Array(90_000), { level: 0 }],
  });
  const ranges = [];
  t.mock.method(globalThis, 'fetch', async (_url, { headers }) => {
    ranges.push(headers.Range);
    const [, first, last] = /^bytes=(\d*)-(\d+)$/.exec(headers.Range);
    const from = first ? Number(first) : zip.length - Number(last);
    const to = first ? Number(last) : zip.length - 1;
    return new Response(zip.subarray(from, to + 1), {
      status: 206, headers: { 'Content-Range': 'bytes ' + from + '-' + to + '/' + zip.length },
    });
  });
  const signal = new AbortController().signal;
  const archive = await loadGroupArchive(record, signal);
  const selected = archive.entries[1];
  await assert.rejects(archive.readEntry(selected, 100, signal), /超过/);
  assert.equal(ranges.length, 1);
  assert.equal(strFromU8(await archive.readEntry(selected, 1000, signal)), '这是被选中的文件'.repeat(20));
  const start = selected.offset + 30 + strToU8(selected.path).length;
  assert.deepEqual(ranges.slice(1), [
    'bytes=' + selected.offset + '-' + (selected.offset + 29),
    'bytes=' + start + '-' + (start + selected.packedSize - 1),
  ]);
});

test('a legacy server does not send an oversized archive for the directory preview', async (t) => {
  let cancelled = false;
  const stream = new ReadableStream({ cancel() { cancelled = true; } });
  t.mock.method(globalThis, 'fetch', async () => new Response(stream, {
    headers: { 'Content-Length': String(25 * 1024 ** 2) },
  }));
  await assert.rejects(loadGroupArchive(record, new AbortController().signal), /超过 24 MB/);
  assert(cancelled);
});
