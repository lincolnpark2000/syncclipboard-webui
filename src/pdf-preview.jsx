import { useEffect, useState } from 'react';
import { ArrowSquareOut, CaretLeft, CaretRight } from '@phosphor-icons/react';
import { recordUrl, request } from './api.js';
import { readLimited } from './preview-data.js';
import { IconButton, Notice } from './ui.jsx';

const maxBytes = 16 * 1024 ** 2;
const largePdf = '此 PDF 较大，请在新窗口打开原件。';

export function PdfPreview({ record, file, fileUrl }) {
  const url = record ? recordUrl(record, 'data') : fileUrl;
  const size = record?.size ?? file?.size;
  const [loaded, setLoaded] = useState(null);
  const [page, setPage] = useState(1);
  const [frame, setFrame] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let task;
    async function load() {
      if (size > maxBytes) throw new Error(largePdf);
      let bytes;
      if (file) {
        bytes = new Uint8Array(await file.arrayBuffer());
      } else {
        const response = await request(url, { signal });
        if (Number(response.headers.get('content-length')) > maxBytes) {
          await response.body?.cancel();
          throw new Error(largePdf);
        }
        const { chunks, truncated } = await readLimited(response, maxBytes);
        if (truncated) throw new Error(largePdf);
        bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
      }
      const { openPdf, renderPdfPage } = await import('./pdf-thumbnail.js');
      signal.throwIfAborted();
      task = openPdf(bytes);
      const pdf = await task.promise;
      if (!signal.aborted) setLoaded({ pdf, renderPdfPage });
    }
    load().catch((issue) => {
      if (!signal.aborted) setError(issue.message === largePdf ? largePdf : 'PDF 暂时无法在这里预览，可打开原件查看。');
    });
    return () => {
      controller.abort();
      task?.destroy().catch(() => {});
    };
  }, [url, size, file]);

  useEffect(() => {
    if (!loaded) return;
    const controller = new AbortController();
    const { signal } = controller;
    let objectUrl;
    async function showPage() {
      const source = await loaded.pdf.getPage(page);
      const image = await loaded.renderPdfPage(source, 1450, signal);
      if (!image || signal.aborted) return;
      objectUrl = URL.createObjectURL(image);
      setFrame({ src: objectUrl, page });
    }
    showPage().catch(() => {
      if (!signal.aborted) setError('这一页暂时无法显示，可打开 PDF 原件。');
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [loaded, page]);

  return <section className="attachment-preview attachment-pdf" aria-label="PDF 预览">
    <div className="pdf-toolbar">
      {loaded?.pdf.numPages > 1 && <div className="preview-controls" role="group" aria-label="PDF 翻页">
        <IconButton icon={CaretLeft} label="上一页 PDF" disabled={page <= 1} onClick={() => { setError(''); setPage(page - 1); }} />
        <span className="preview-position" aria-live="polite">{page} / {loaded.pdf.numPages}</span>
        <IconButton icon={CaretRight} label="下一页 PDF" disabled={page >= loaded.pdf.numPages}
          onClick={() => { setError(''); setPage(page + 1); }} />
      </div>}
      <a className="button neutral" href={record ? recordUrl(record, 'inline') : fileUrl} target="_blank" rel="noopener">
        <ArrowSquareOut size={17} />打开 PDF 原件
      </a>
    </div>
    {error && <Notice>{error}</Notice>}
    {!error && frame?.page !== page && <p className="muted" role="status">正在渲染 PDF…</p>}
    {!error && frame?.page === page && <div className="pdf-page" tabIndex={0} aria-label="PDF 页面内容">
      <img src={frame.src} alt={'PDF 第 ' + page + ' 页'} decoding="async" />
    </div>}
  </section>;
}
