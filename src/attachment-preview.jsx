import { useEffect, useState } from 'react';
import { ArrowSquareOut, Eye, PlayCircle } from '@phosphor-icons/react';
import { filePreviewFormat } from '../server/preview-formats.mjs';
import { recordUrl, request } from './api.js';
import { Notice } from './ui.jsx';

const textLimit = 512 * 1024;
const wordLimit = 12 * 1024 ** 2;
const playbackLimit = 32 * 1024 ** 2;

export function attachmentFormat(record) {
  return record.type === 'File' && record.hasData && !record.deleted && filePreviewFormat(record.text);
}

async function readLimited(response, limit) {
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

function decodeText(bytes, truncated) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: truncated });
  } catch {
    return new TextDecoder('gb18030').decode(bytes);
  }
}

async function loadDocument(record, kind, signal) {
  if (kind === 'docx' && record.size > wordLimit) throw new Error('Word 文件超过 12 MB，请下载查看。');
  const response = await request(recordUrl(record, 'data'), { signal });
  const { chunks, truncated } = await readLimited(response, kind === 'docx' ? wordLimit : textLimit);
  const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
  if (kind === 'text') return { text: decodeText(bytes, truncated), truncated };
  if (truncated) throw new Error('Word 文件超过 12 MB，请下载查看。');
  const { parseDocx } = await import('./docx.js');
  try {
    return parseDocx(bytes);
  } catch (error) {
    if (error instanceof Error && !('code' in error)) throw error;
    throw new Error('无法读取这份 Word 文档，请下载查看。');
  }
}

async function loadPlayback(url, size, signal) {
  const response = await request(url, { signal, headers: { Range: 'bytes=0-0' } });
  if (response.status === 206) {
    await response.body?.cancel();
    return { src: url };
  }
  const length = response.headers.get('content-length');
  const knownSize = length === null ? size : Number(length);
  if (Number.isFinite(knownSize) && knownSize <= playbackLimit) {
    const { chunks, truncated } = await readLimited(response, playbackLimit);
    if (!truncated) {
      const blob = new Blob(chunks, { type: response.headers.get('content-type') || '' });
      return { blob };
    }
  } else {
    await response.body?.cancel();
  }
  return { src: url, sequential: true };
}

function WordDocument({ blocks, truncated }) {
  return <>
    <div className="attachment-document" tabIndex={0} aria-label="Word 正文">
      {blocks.length === 0 && <p className="muted">文档没有可预览的正文。</p>}
      {blocks.map((block, index) => {
        if (block.kind === 'heading') return <p className="document-heading" key={index}>{block.value}</p>;
        if (block.kind === 'table') return <table key={index}><tbody>
          {block.rows.map((row, rowIndex) => <tr key={rowIndex}>
            {row.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}
          </tr>)}
        </tbody></table>;
        return <p key={index}>{block.value}</p>;
      })}
    </div>
    <p className="muted attachment-caption">{truncated ? '仅展示部分正文。' : '优先展示正文和表格。'}图片和原始排版请下载查看。</p>
  </>;
}

export function AttachmentPreview({ record, startOpen = false }) {
  const kind = attachmentFormat(record)?.kind;
  const [open, setOpen] = useState(startOpen);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const url = recordUrl(record, 'inline');

  useEffect(() => {
    if (!open || !['audio', 'video', 'docx', 'text'].includes(kind)) return;
    const controller = new AbortController();
    let objectUrl;
    const task = kind === 'audio' || kind === 'video'
      ? loadPlayback(url, record.size, controller.signal)
      : loadDocument(record, kind, controller.signal);
    task.then((data) => {
      if (controller.signal.aborted) return;
      if (data.blob) objectUrl = URL.createObjectURL(data.blob);
      setResult(objectUrl ? { src: objectUrl } : data);
    }).catch((issue) => {
      if (!controller.signal.aborted) {
        setError(issue instanceof TypeError ? '无法读取此附件，请下载查看。' : issue.message);
      }
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [kind, open, url, record.size]);

  if (!kind) return null;
  if (kind === 'pdf') return <div className="attachment-preview">
    <a className="button neutral" href={url} target="_blank" rel="noopener"><ArrowSquareOut size={17} />打开 PDF 预览</a>
  </div>;
  if (!open) return <div className="attachment-preview">
    <button className="button neutral" type="button" onClick={() => setOpen(true)}>
      {kind === 'audio' || kind === 'video' ? <PlayCircle size={18} /> : <Eye size={18} />}
      {kind === 'audio' || kind === 'video' ? '在线播放' : '在线预览'}
    </button>
  </div>;
  const onMediaError = () => setError('当前浏览器无法播放此附件，可以下载后查看。');
  return <section className="attachment-preview" aria-label="附件预览">
    {error && <Notice>{error}</Notice>}
    {kind === 'image' && !error && <div className="detail-image">
      <img src={url} alt={record.text} decoding="async" onError={() => setError('无法预览此图片，可以下载查看。')} />
    </div>}
    {kind !== 'image' && !error && !result && <p className="muted" role="status">正在读取附件…</p>}
    {result && kind === 'text' && <>
      <pre className="detail-text" tabIndex={0} aria-label="文件正文">{result.text || '此文件没有文字。'}</pre>
      {result.truncated && <p className="muted attachment-caption">已显示文件开头的 512 KB。下载可查看全文。</p>}
    </>}
    {result && kind === 'docx' && <WordDocument {...result} />}
    {result && !error && kind === 'video' &&
      <video src={result.src} className="attachment-video" controls playsInline
        preload={result.sequential ? 'none' : 'metadata'} onError={onMediaError} />}
    {result && !error && kind === 'audio' &&
      <audio src={result.src} controls preload={result.sequential ? 'none' : 'metadata'} onError={onMediaError} />}
    {result?.sequential && !error &&
      <p className="muted attachment-caption">服务端按顺序传输此文件，拖动进度的效果取决于浏览器。</p>}
  </section>;
}
