import { recordUrl, request } from './api.js';
import { decodeText, readLimited } from './preview-data.js';
import { groupPreviewFormat } from '../server/preview-formats.mjs';

const limits = {
  image: [8 * 1024 ** 2, 3 * 1024 ** 2],
  video: [2 * 1024 ** 2, 768 * 1024],
  pdf: [2 * 1024 ** 2, 768 * 1024],
  text: [2048, 2048],
};
const videoPrefix = 512 * 1024;

async function readThumbnailFile(record, kind, signal, slow) {
  const budget = limits[kind]?.[Number(slow)];
  if (!budget || (kind !== 'video' && kind !== 'text' && record.size > budget)) return null;
  const url = recordUrl(record, record.type === 'Image' ? 'preview' : ['pdf', 'text'].includes(kind) ? 'data' : 'inline');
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
  const scale = Math.min(1, 560 / Math.max(width, height));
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
    const image = await frameImage(video, video.videoWidth, video.videoHeight);
    const duration = Number.isFinite(video.duration) ? video.duration : null;
    return image ? { image, duration } : null;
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
    if (kind === 'video') return await videoFrame(url, signal);
    const image = await imageFrame(url, signal);
    return image ? { image } : null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function archiveThumbnail(record, kind, signal, slow) {
  const { readZipPreview } = await import('./zip-preview.js');
  const response = await request(recordUrl(record, 'data'), { signal });
  const member = await readZipPreview(response, (slow ? 3 : 5) * 1024 ** 2, (name) => {
    if (kind === 'docx') {
      if (/^word\/document\.xml$/i.test(name)) return { bytes: 2 * 1024 ** 2 };
      if (/^docProps\/thumbnail\.(?:png|jpe?g)$/i.test(name)) return { bytes: 192 * 1024 };
      return null;
    }
    const format = groupPreviewFormat(name);
    if (format?.kind === 'text') return { bytes: 2048, prefix: true };
    if (format?.kind === 'image') return { bytes: (slow ? 512 : 1536) * 1024 };
    return null;
  }, signal);
  if (!member) return null;
  if (kind === 'docx' && /\.xml$/i.test(member.name)) {
    const { wordBodyThumbnail } = await import('./docx.js');
    return wordBodyThumbnail(new Uint8Array(await member.blob.arrayBuffer()));
  }
  if (kind === 'group' && groupPreviewFormat(member.name)?.kind === 'text') {
    const text = decodeText(new Uint8Array(await member.blob.arrayBuffer()), member.truncated).trim().slice(0, 430);
    return text ? { text } : null;
  }
  return imageThumbnail(member.blob, 'image', signal);
}

export async function loadThumbnail(record, kind, signal, slow) {
  if (kind === 'docx' || kind === 'group') return archiveThumbnail(record, kind, signal, slow);
  const file = await readThumbnailFile(record, kind, signal, slow);
  if (!file) return null;
  if (kind === 'image' || kind === 'video') return imageThumbnail(file.blob, kind, signal);
  const bytes = new Uint8Array(await file.blob.arrayBuffer());
  if (kind === 'text') {
    const text = decodeText(bytes, file.truncated).trim().slice(0, 320);
    return text ? { text } : null;
  }
  const { renderPdfThumbnail } = await import('./pdf-thumbnail.js');
  const image = await renderPdfThumbnail(bytes, signal);
  return image ? { image } : null;
}
