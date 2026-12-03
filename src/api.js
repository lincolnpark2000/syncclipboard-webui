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

export async function recordText(record, signal) {
  if (record.hasData) return (await request(recordUrl(record, 'data'), { signal })).text();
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
  if (!window.isSecureContext) throw new Error('当前是 HTTP 地址，请用 HTTPS 打开 WebUI 后复制图片。');
  if (!navigator.clipboard?.write || !window.ClipboardItem) {
    throw new Error('当前浏览器不支持直接复制图片。');
  }
  const controller = new AbortController();
  let loadError;
  const png = loadPng(record, controller.signal).catch((error) => {
    loadError = error;
    throw error;
  });
  png.catch(() => {});
  try {
    // Safari must start the write in the click handler, before the image finishes loading.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
  } catch (error) {
    controller.abort();
    if (loadError) throw loadError;
    if (error.name === 'NotAllowedError') throw new Error('浏览器未允许复制图片，请再点一次复制。');
    throw error;
  }
}

async function loadPng(record, signal) {
  const response = await request(recordUrl(record, 'preview'), { signal });
  const source = await response.blob();
  if (!source.size) throw new Error('服务器没有返回图片数据。');
  if (source.type.split(';')[0] === 'image/png') return source.slice(0, source.size, 'image/png');
  const url = URL.createObjectURL(source);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    signal.throwIfAborted();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    canvas.getContext('2d').drawImage(image, 0, 0);
    return await new Promise((resolve, reject) => canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('无法转换这张图片。'));
    }, 'image/png'));
  } finally {
    URL.revokeObjectURL(url);
  }
}
