import assert from 'node:assert/strict';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { loadGroupContents } from '../src/group-contents.js';

const record = { type: 'Group', hash: 'A'.repeat(64), size: null };

test('a file group can list nested entries from a whole ZIP', async (t) => {
  const zip = zipSync({ '工作/': new Uint8Array(), '工作/报告.txt': strToU8('年度报告'), '图片.png': new Uint8Array(40) });
  t.mock.method(globalThis, 'fetch', async () => new Response(zip));
  assert.deepEqual(await loadGroupContents(record, new AbortController().signal), [
    { path: '工作/', directory: true },
    { path: '工作/报告.txt', directory: false },
    { path: '图片.png', directory: false },
  ]);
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
  const contents = await loadGroupContents(record, new AbortController().signal);
  assert.equal(contents.length, count);
  assert.deepEqual(contents.at(-1), { path: 'documents/monthly-summary-1599.txt', directory: false });
  assert.match(ranges[0], /^bytes=-\d+$/);
  assert.match(ranges[1], /^bytes=\d+-\d+$/);
  assert.equal(ranges.length, 2);
});

test('a legacy server does not send an oversized archive for the directory preview', async (t) => {
  let cancelled = false;
  const stream = new ReadableStream({ cancel() { cancelled = true; } });
  t.mock.method(globalThis, 'fetch', async () => new Response(stream, {
    headers: { 'Content-Length': String(25 * 1024 ** 2) },
  }));
  await assert.rejects(loadGroupContents(record, new AbortController().signal), /超过 24 MB/);
  assert(cancelled);
});
