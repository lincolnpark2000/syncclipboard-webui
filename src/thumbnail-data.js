import { recordUrl, request } from './api.js';
import { decodeText, readLimited } from './preview-data.js';

const limits = {
  image: [8 * 1024 ** 2, 3 * 1024 ** 2],
  video: [2 * 1024 ** 2, 768 * 1024],
  docx: [1024 ** 2, 512 * 1024],
  pdf: [2 * 1024 ** 2, 768 * 1024],
  text: [2048, 2048],
};
const videoPrefix = 512 * 1024;

async function readThumbnailFile(record, kind, signal, slow) {
  const budget = limits[kind]?.[Number(slow)];
  if (!budget || (kind !== 'video' && kind !== 'text' && record.size > budget)) return null;
  const url = recordUrl(record, record.type === 'Image' ? 'preview' : ['docx', 'pdf', 'text'].includes(kind) ? 'data' : 'inline');
  const range = kind === 'video' && (!Number.isFinite(record.size) || record.size > budget);
  const response = await request(url, {
    signal, ...(range && { headers: { Range: 'bytes=0-' + (videoPrefix - 1) } }),
  });
  const length = response.headers.get('content-length');
  if (!range && kind !== 'text' && length !== null && Number(length) > budget) {
    await response.body?.cancel();
    return null;
  }
  const { chunks, truncated } = await readLimited(response, range ? videoPrefix : budget);
  if (truncated && !range && kind !== 'text') return null;
  const blob = new Blob(chunks, { type: response.headers.get('content-type') ?? '' });
  return blob.size ? { blob, truncated } : null;
}

function frameImage(source, width, height) {
  if (!width || !height) return null;
  const scale = Math.min(1, 180 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d', { alpha: false });
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.78));
}

async function imageFrame(url, signal) {
  const image = new Image();
  const abort = () => image.removeAttribute('src');
  signal.addEventListener('abort', abort, { once: true });
  try {
    image.src = url;
    await image.decode();
    signal.throwIfAborted();
    return await frameImage(image, image.naturalWidth, image.naturalHeight);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function videoFrame(url, signal) {
  const video = document.createElement('video');
  video.preload = 'auto';
  video.muted = true;
  video.playsInline = true;
  let abort;
  let timeout;
  try {
    await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      timeout = setTimeout(() => reject(new Error('Video frame unavailable')), 2500);
      video.onloadeddata = resolve;
      video.onerror = () => reject(new Error('Video frame unavailable'));
      video.src = url;
    });
    signal.throwIfAborted();
    return await frameImage(video, video.videoWidth, video.videoHeight);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
    video.onloadeddata = video.onerror = null;
    video.removeAttribute('src');
    video.load();
  }
}

async function imageThumbnail(blob, kind, signal) {
  signal.throwIfAborted();
  const url = URL.createObjectURL(blob);
  try {
    const image = await (kind === 'video' ? videoFrame(url, signal) : imageFrame(url, signal));
    return image ? { image } : null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function loadThumbnail(record, kind, signal, slow) {
  const file = await readThumbnailFile(record, kind, signal, slow);
  if (!file) return null;
  if (kind === 'image' || kind === 'video') return imageThumbnail(file.blob, kind, signal);
  const bytes = new Uint8Array(await file.blob.arrayBuffer());
  if (kind === 'text') {
    const text = decodeText(bytes, file.truncated).trim().slice(0, 320);
    return text ? { text } : null;
  }
  if (kind === 'docx') {
    const { docxThumbnail } = await import('./docx.js');
    signal.throwIfAborted();
    const thumb = docxThumbnail(bytes);
    return thumb?.image ? imageThumbnail(thumb.image, 'image', signal) : thumb;
  }
  const { renderPdfThumbnail } = await import('./pdf-thumbnail.js');
  const image = await renderPdfThumbnail(bytes, signal);
  return image ? { image } : null;
}
