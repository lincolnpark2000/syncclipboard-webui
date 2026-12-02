export async function request(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { 'X-Clipboard-UI': '1', ...options.headers },
    cache: 'no-store',
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    if (response.status === 401 && url !== '/api/session') {
      window.dispatchEvent(new Event('clipboard:session-expired'));
    }
    const error = new Error(body.error ?? '连接失败（' + response.status + '）。');
    error.status = response.status;
    throw error;
  }
  return response;
}

export async function api(url, options) {
  return (await request(url, options)).json();
}

export function json(method, value) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) };
}

export const recordKey = (record) => record.type + '/' + record.hash;
export const recordUrl = (record, action = '') => '/api/history/' + recordKey(record) + (action && '/' + action);

export async function recordText(record) {
  if (record.hasData) return (await request(recordUrl(record, 'data'))).text();
  return record.text;
}

export async function writeClipboardText(text) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  const field = document.createElement('textarea');
  field.className = 'clipboard-fallback';
  field.readOnly = true;
  field.value = text;
  (document.querySelector('dialog[open]') ?? document.body).append(field);
  field.select();
  field.setSelectionRange(0, text.length);
  try {
    if (!document.execCommand('copy')) throw new Error('浏览器未授权复制，可在详情中手动选择。');
  } finally {
    field.remove();
  }
}

export function copyText(record) {
  if (!record.hasData) return writeClipboardText(record.text);
  if (navigator.clipboard?.write && window.ClipboardItem) {
    const text = recordText(record).then((value) => new Blob([value], { type: 'text/plain' }));
    return navigator.clipboard.write([new ClipboardItem({ 'text/plain': text })]);
  }
  return recordText(record).then(writeClipboardText);
}

export async function copyImage(record) {
  const controller = new AbortController();
  const png = request(recordUrl(record, 'preview'), { signal: controller.signal }).then(async (response) => {
    const source = await response.blob();
    if (source.type === 'image/png') return source;
    const bitmap = await createImageBitmap(source);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    bitmap.close();
    return new Promise((resolve, reject) => canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('无法转换这张图片。'));
    }, 'image/png'));
  });
  // A browser can decline the write before it asks for the image payload.
  png.catch(() => {});
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
  } catch (error) {
    controller.abort();
    throw error;
  }
}
