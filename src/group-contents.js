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
    entries.push({ path, directory: /[\\/]$/.test(path) });
    cursor = next;
  }
  return entries;
}

async function readBytes(response, limit) {
  const { chunks, truncated } = await readLimited(response, limit);
  if (truncated) throw new Error('压缩包目录超过了在线读取范围。');
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

async function readWhole(response, size) {
  const length = response.headers.get('content-length');
  if ((length === null ? size : Number(length)) > wholeLimit) {
    await response.body?.cancel();
    throw new Error('服务器需要整包传输，超过 24 MB 的文件组请下载查看完整目录。');
  }
  const bytes = await readBytes(response, wholeLimit);
  const directory = findDirectory(bytes, 0);
  return readDirectory(bytes.subarray(directory.offset, directory.offset + directory.size), directory.count);
}

export async function loadGroupContents(record, signal) {
  const url = recordUrl(record, 'data');
  const tail = await request(url, { signal, headers: { Range: 'bytes=-' + tailLimit } });
  if (tail.status !== 206) return readWhole(tail, record.size);
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(tail.headers.get('content-range') || '');
  if (!range || Number(range[2]) !== Number(range[3]) - 1) {
    await tail.body?.cancel();
    throw new Error('服务器返回的压缩包目录范围无效。');
  }
  const start = Number(range[1]);
  const bytes = await readBytes(tail, tailLimit);
  if (bytes.length !== Number(range[3]) - start) throw new Error('压缩包目录不完整。');
  const { count, size, offset } = findDirectory(bytes, start);
  if (offset >= start) return readDirectory(bytes.subarray(offset - start, offset - start + size), count);
  const central = await request(url, { signal, headers: { Range: 'bytes=' + offset + '-' + (offset + size - 1) } });
  if (central.status !== 206) return readWhole(central, record.size);
  if (central.headers.get('content-range') !== 'bytes ' + offset + '-' + (offset + size - 1) + '/' + range[3]) {
    await central.body?.cancel();
    throw new Error('服务器返回的压缩包目录范围无效。');
  }
  const directory = await readBytes(central, size);
  if (directory.length !== size) throw new Error('压缩包目录不完整。');
  return readDirectory(directory, count);
}
