import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/build/pdf.min.mjs';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerUrl;

export async function renderPdfThumbnail(data, signal) {
  signal.throwIfAborted();
  const task = getDocument({
    data, isEvalSupported: false, useWasm: false, enableXfa: false, disableFontFace: true, useSystemFonts: true,
    maxImageSize: 4_000_000,
  });
  const cancel = () => { task.destroy().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const natural = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: 180 / Math.max(natural.width, natural.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(viewport.width));
    canvas.height = Math.max(1, Math.ceil(viewport.height));
    await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport }).promise;
    signal.throwIfAborted();
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.78));
  } finally {
    signal.removeEventListener('abort', cancel);
    if (!signal.aborted) await task.destroy();
  }
}
