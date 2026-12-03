export async function readLimited(response, limit) {
  if (!response.body || response.status === 204) throw new Error('服务器没有返回附件数据。');
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return { chunks, truncated: false };
      if (total + value.length > limit) {
        chunks.push(value.subarray(0, limit - total));
        await reader.cancel();
        return { chunks, truncated: true };
      }
      chunks.push(value);
      total += value.length;
    }
  } finally {
    reader.releaseLock();
  }
}

export function decodeText(bytes, truncated) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: truncated });
  } catch {
    return new TextDecoder('gb18030').decode(bytes);
  }
}
