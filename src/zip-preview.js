import { Unzip, UnzipInflate } from 'fflate';

export async function readZipPreview(response, wireLimit, select, signal) {
  if (!response.body) return null;
  const reader = response.body.getReader();
  let result;
  let selected;
  const archive = new Unzip((file) => {
    if (selected || result) return;
    const policy = select(file.name);
    if (!policy || (!policy.prefix && file.originalSize > policy.bytes)) return;
    selected = file;
    let total = 0;
    const parts = [];
    file.ondata = (issue, data, final) => {
      if (selected !== file) return;
      if (issue || (!policy.prefix && total + data.length > policy.bytes)) {
        file.terminate();
        selected = null;
        return;
      }
      const piece = data.subarray(0, policy.bytes - total);
      total += piece.length;
      parts.push(piece);
      if (final || (policy.prefix && total === policy.bytes)) {
        result = { name: file.name, blob: new Blob(parts), truncated: !final || data.length > piece.length };
        if (!final) file.terminate();
      }
    };
    file.start();
  });
  archive.register(UnzipInflate);

  try {
    let total = 0;
    while (!result && total < wireLimit) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) {
        archive.push(new Uint8Array(), true);
        break;
      }
      const take = Math.min(value.length, wireLimit - total);
      // Bound the amount of compressed data one synchronous decode can expand.
      for (let offset = 0; offset < take && !result; offset += 4096) {
        archive.push(value.subarray(offset, Math.min(offset + 4096, take)), false);
      }
      total += take;
    }
    return result ?? null;
  } finally {
    selected?.terminate();
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
