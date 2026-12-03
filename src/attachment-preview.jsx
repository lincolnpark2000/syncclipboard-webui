import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Eye, PlayCircle } from '@phosphor-icons/react';
import { filePreviewFormat, groupPreviewFormat } from '../server/preview-formats.mjs';
import { recordUrl, request } from './api.js';
import { decodeText, readLimited } from './preview-data.js';
import { PdfPreview } from './pdf-preview.jsx';
import { Notice } from './ui.jsx';

const textLimit = 512 * 1024;
const wordLimit = 12 * 1024 ** 2;
const playbackLimit = 32 * 1024 ** 2;

export function attachmentFormat(record) {
  if (!record.hasData || record.deleted) return null;
  if (record.type === 'Group') return { kind: 'group' };
  return record.type === 'File' ? filePreviewFormat(record.text) : null;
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

async function loadGroup(record, signal) {
  const { readZipPreview } = await import('./zip-preview.js');
  const response = await request(recordUrl(record, 'data'), { signal });
  const limit = 12 * 1024 ** 2;
  const member = await readZipPreview(response, limit, (name) => {
    const format = groupPreviewFormat(name);
    if (format?.kind === 'text') return { bytes: textLimit, prefix: true };
    if (format?.kind === 'image') return { bytes: limit };
    return null;
  }, signal);
  if (!member) throw new Error('这个文件组的当前读取范围内没有可预览的图片或文本，可下载查看。');
  const name = member.name.split(/[\\/]/).pop();
  const format = groupPreviewFormat(member.name);
  if (format.kind === 'text') {
    return { name, text: decodeText(new Uint8Array(await member.blob.arrayBuffer()), member.truncated), truncated: member.truncated };
  }
  return { name, image: member.blob.slice(0, member.blob.size, format.mime) };
}

async function loadPlaybackFallback(url, size, signal) {
  const response = await request(url, { signal, headers: { Range: 'bytes=0-0', 'X-Clipboard-Playback': 'fallback' } });
  const length = response.headers.get('content-length');
  const knownSize = length === null ? size : Number(length);
  if (response.status === 200 && Number.isFinite(knownSize) && knownSize <= playbackLimit) {
    const { chunks, truncated } = await readLimited(response, playbackLimit);
    if (!truncated) {
      return new Blob(chunks, { type: response.headers.get('content-type') || '' });
    }
  } else {
    await response.body?.cancel();
  }
  throw new Error('当前浏览器无法播放此附件，可以下载后查看。');
}

function MediaPlayback({ kind, url, size, cacheScope, autoPlay }) {
  const [fallback, setFallback] = useState(false);
  const [localUrl, setLocalUrl] = useState('');
  const [error, setError] = useState('');
  const player = useRef(null);
  const failure = '当前浏览器无法播放此附件，可以下载后查看。';
  const streamingUrl = cacheScope ? url + '?playback=' + cacheScope : url;
  const src = localUrl || streamingUrl;

  useLayoutEffect(() => {
    if (!autoPlay || !player.current) return;
    const media = player.current;
    media.play().catch(() => {});
    return () => media.pause();
  }, [autoPlay, src]);

  useEffect(() => {
    if (!fallback) return;
    const controller = new AbortController();
    let objectUrl;
    loadPlaybackFallback(streamingUrl, size, controller.signal).then((blob) => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setLocalUrl(objectUrl);
    }).catch((issue) => {
      if (!controller.signal.aborted) setError(issue instanceof TypeError ? failure : issue.message);
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [fallback, streamingUrl, size]);

  function onMediaError() {
    if (!fallback && (!Number.isFinite(size) || size <= playbackLimit)) setFallback(true);
    else setError(failure);
  }

  if (error) return <Notice>{error}</Notice>;
  if (fallback && !localUrl) return <p className="muted" role="status">正在准备兼容播放…</p>;
  const props = { crossOrigin: 'anonymous', src, controls: true, preload: 'metadata', onError: onMediaError };
  return kind === 'video' ? <video {...props} ref={player} className="attachment-video" playsInline /> : <audio {...props} />;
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

export function AttachmentPreview({ record, startOpen = false, cacheScope, autoPlay = false }) {
  const kind = attachmentFormat(record)?.kind;
  const media = kind === 'audio' || kind === 'video';
  const [open, setOpen] = useState(startOpen);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const url = recordUrl(record, 'inline');

  useEffect(() => {
    if (!open || !['docx', 'text', 'group'].includes(kind)) return;
    const controller = new AbortController();
    let objectUrl;
    const signal = controller.signal;
    const task = kind === 'group' ? loadGroup(record, signal) : loadDocument(record, kind, signal);
    task.then((data) => {
      if (controller.signal.aborted) return;
      if (data.image) objectUrl = URL.createObjectURL(data.image);
      setResult(objectUrl ? { src: objectUrl, name: data.name } : data);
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
  if (kind === 'pdf' && open) return <PdfPreview record={record} />;
  if (!open) return <div className="attachment-preview">
    <button className="button neutral" type="button" onClick={() => setOpen(true)}>
      {media ? <PlayCircle size={18} /> : <Eye size={18} />}
      {media ? '在线播放' : '在线预览'}
    </button>
  </div>;
  return <section className="attachment-preview" aria-label="附件预览">
    {media && <MediaPlayback {...{ kind, url, cacheScope, autoPlay }} size={record.size} />}
    {error && <Notice>{error}</Notice>}
    {kind === 'image' && !error && <div className="detail-image">
      <img src={url} alt={record.text} decoding="async" onError={() => setError('无法预览此图片，可以下载查看。')} />
    </div>}
    {kind !== 'image' && !media && !error && !result && <p className="muted" role="status">正在读取附件…</p>}
    {result?.name && <p className="muted attachment-caption">{result.name}</p>}
    {result && (kind === 'text' || (kind === 'group' && !result.src)) && <>
      <pre className="detail-text" tabIndex={0} aria-label="文件正文">{result.text || '此文件没有文字。'}</pre>
      {result.truncated && <p className="muted attachment-caption">已显示文件开头的 512 KB。下载可查看全文。</p>}
    </>}
    {kind === 'group' && result?.src && !error && <div className="detail-image">
      <img src={result.src} alt={result.name} decoding="async" onError={() => setError('当前浏览器无法预览组内的图片，可下载查看。')} />
    </div>}
    {result && kind === 'docx' && <WordDocument {...result} />}
  </section>;
}
