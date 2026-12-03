import assert from 'node:assert/strict';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { readZipPreview } from '../src/zip-preview.js';

function responseFrom(bytes) {
  let read = 0;
  let cancelled = false;
  const response = new Response(new ReadableStream({
    pull(controller) {
      if (read === bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(read, read + 8192));
      read = Math.min(bytes.length, read + 8192);
    },
    cancel() { cancelled = true; },
  }));
  return { response, read: () => read, cancelled: () => cancelled };
}

test('a large Word attachment can supply a small cover without reading its media', async () => {
  const text = '<document>测试封面</document>';
  const source = responseFrom(zipSync({
    '[Content_Types].xml': strToU8('<types/>'),
    'word/document.xml': strToU8(text),
    'word/media/large.png': [new Uint8Array(2_660_000), { level: 0 }],
  }));
  const member = await readZipPreview(source.response, 128 * 1024, (name) =>
    name === 'word/document.xml' ? { bytes: 4096 } : null, new AbortController().signal);
  assert.equal(await member.blob.text(), text);
  assert(source.read() < 32768);
  assert(source.cancelled());
});

test('a file group can supply just the opening text of its Markdown file', async () => {
  const archive = zipSync({ 'cover.bin': new Uint8Array(35), 'saved/chapter.md': strToU8('# Heading\n' + 'body '.repeat(12_000)) });
  const member = await readZipPreview(new Response(archive), archive.length, (name) =>
    name.endsWith('.md') ? { bytes: 2048, prefix: true } : null, new AbortController().signal);
  assert.equal(member.name, 'saved/chapter.md');
  assert.equal(member.blob.size, 2048);
  assert.equal(member.truncated, true);
  assert.match(await member.blob.text(), /^# Heading/);
});
