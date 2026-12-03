import { recordUrl, request } from './api.js';
import { readLimited } from './preview-data.js';

const tailLimit = 65_535 + 22;
const wholeLimit = 24 * 1024 ** 2;
const directoryLimit = 4 * 1024 ** 2;
const decoder = new TextDecoder();

function findDirectory(blob, start) {
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  // A standard ZIP ends with a 22-byte directory locator and an optional comment.
  for (let cursor = blob.length - 22; cursor >= Math.max(0, blob.length - tailLimit); cursor--) {
    if (view.getUint32(cursor, true) !== 0x06054b50 || cursor + 22 + view.getUint16(cursor + 20, true) !== blob.length) continue;
    const count = view.getUint16(cursor + 10, true);
    const size = view.getUint32(cursor + 12, true);
    const offset = view.getUint32(cursor + 16, true);
    if (view.getUint32(cursor + 4, true) !== 0 || count !== view.getUint16(cursor + 8, true)
      || count === 0xffff || size > directoryLimit || offset + size > start + cursor) break;
    return { count, size, offset };
  }
  throw new Error('当前无法读取这个压缩包的目录。');
}

function readDirectory(bytes, count) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = [];
  let cursor = 0;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('压缩包目录不完整。');
    }
    const nameSize = view.getUint16(cursor + 28, true);
    const next = cursor + 46 + nameSize + view.getUint16(cursor + 30, true) + view.getUint16(cursor + 32, true);
    if (!nameSize || next > bytes.length) throw new Error('压缩包目录不完整。');
    const path = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameSize));
    entries.push({
      path, directory: /[\\/]$/.test(path),
      flags: view.getUint16(cursor + 8, true), method: view.getUint16(cursor + 10, true),
      packedSize: view.getUint32(cursor + 20, true), size: view.getUint32(cursor + 24, true),
      disk: view.getUint16(cursor + 34, true), offset: view.getUint32(cursor + 42, true),
    });
    cursor = next;
  }
  return entries;
}

async function readBytes(response, limit) {
  const { chunks, truncated } = await readLimited(response, limit);
  if (truncated) throw new Error('压缩包数据超过了在线读取范围。');
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

async function readWhole(response, size, limit) {
  const length = response.headers.get('content-length');
  if ((length === null ? size : Number(length)) > limit) {
    await response.body?.cancel();
    throw new Error('服务器需要整包传输，超过 24 MB 的文件组请下载查看完整目录。');
  }
  return readBytes(response, limit);
}

async function expand(bytes, entry, signal) {
  if (entry.method === 0) return bytes;
  const { Inflate } = await import('fflate');
  signal.throwIfAborted();
  const output = new Uint8Array(entry.size);
  let written = 0;
  const inflate = new Inflate((chunk) => {
    if (written + chunk.length > output.length) throw new Error('压缩包内的文件大小与目录不符。');
    output.set(chunk, written);
    written += chunk.length;
  });
  for (let offset = 0; offset < bytes.length; offset += 4096) {
    const end = Math.min(bytes.length, offset + 4096);
    inflate.push(bytes.subarray(offset, end), end === bytes.length);
  }
  if (written !== entry.size) throw new Error('压缩包内的文件数据不完整。');
  return output;
}

function openArchive(entries, directoryOffset, read) {
  return {
    entries,
    async readEntry(entry, limit, signal) {
      if (entry.directory || entry.disk || (entry.flags & 1) || ![0, 8].includes(entry.method)) {
        throw new Error('此条目的压缩方式无法在线预览，请下载文件组查看。');
      }
      const maxPackedSize = limit + 64 * 1024;
      if (entry.size > limit || entry.packedSize > maxPackedSize) {
        throw new Error('组内文件超过 ' + (limit < 1024 ** 2 ? limit / 1024 + ' KB' : limit / 1024 ** 2 + ' MB') + '，请下载文件组查看。');
      }
      const invalid = '压缩包内的文件数据不完整。';
      if (entry.offset + 30 > directoryOffset || (entry.method === 0 && entry.size !== entry.packedSize)) throw new Error(invalid);
      const header = await read(entry.offset, 30, signal);
      const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
      if (view.getUint32(0, true) !== 0x04034b50) throw new Error(invalid);
      const start = entry.offset + 30 + view.getUint16(26, true) + view.getUint16(28, true);
      if (start + entry.packedSize > directoryOffset) throw new Error(invalid);
      const packed = entry.packedSize ? await read(start, entry.packedSize, signal) : new Uint8Array();
      return expand(packed, entry, signal);
    },
  };
}

function archiveFromWhole(bytes) {
  const { size, offset, count } = findDirectory(bytes, 0);
  return openArchive(readDirectory(bytes.subarray(offset, offset + size), count), offset, (from, length, signal) => {
    signal.throwIfAborted();
    return bytes.subarray(from, from + length);
  });
}

export async function loadGroupArchive(record, signal, fallbackLimit = wholeLimit) {
  const url = recordUrl(record, 'data');
  const tail = await request(url, { signal, headers: { Range: 'bytes=-' + tailLimit } });
  if (tail.status !== 206) return archiveFromWhole(await readWhole(tail, record.size, fallbackLimit));
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(tail.headers.get('content-range') || '');
  if (!range || Number(range[2]) !== Number(range[3]) - 1) {
    await tail.body?.cancel();
    throw new Error('服务器返回的压缩包目录范围无效。');
  }
  const start = Number(range[1]);
  const bytes = await readBytes(tail, tailLimit);
  const total = Number(range[3]);
  if (!Number.isSafeInteger(total) || !bytes.length || bytes.length !== total - start) throw new Error('压缩包目录不完整。');
  const { count, size, offset } = findDirectory(bytes, start);
  let whole;
  async function read(from, length, currentSignal) {
    currentSignal.throwIfAborted();
    if (whole) return whole.subarray(from, from + length);
    if (from >= start) return bytes.subarray(from - start, from - start + length);
    const end = from + length - 1;
    const response = await request(url, { signal: currentSignal, headers: { Range: 'bytes=' + from + '-' + end } });
    if (response.status !== 206) {
      whole = await readWhole(response, total, fallbackLimit);
      if (whole.length !== total) throw new Error('压缩包数据不完整。');
      return whole.subarray(from, from + length);
    }
    if (response.headers.get('content-range') !== 'bytes ' + from + '-' + end + '/' + total) {
      await response.body?.cancel();
      throw new Error('服务器返回的压缩包数据范围无效。');
    }
    const part = await readBytes(response, length);
    if (part.length !== length) throw new Error('压缩包数据不完整。');
    return part;
  }
  const directory = size ? await read(offset, size, signal) : new Uint8Array();
  return openArchive(readDirectory(directory, count), offset, read);
}
