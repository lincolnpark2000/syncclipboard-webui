import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Eye, File, Folder } from '@phosphor-icons/react';
import { filePreviewFormat } from '../server/preview-formats.mjs';
import { WordDocument } from './attachment-preview.jsx';
import { loadGroupArchive } from './group-contents.js';
import { PdfPreview } from './pdf-preview.jsx';
import { decodeText } from './preview-data.js';
import { Dialog, Notice } from './ui.jsx';

const pageSize = 100;
const previewLimits = { text: 512 * 1024, docx: 12 * 1024 ** 2, pdf: 16 * 1024 ** 2 };
const memberLimit = 32 * 1024 ** 2;
const previewFailure = '无法预览这个文件，请下载文件组查看。';

function memberName(path) {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
}

function MemberPreview({ archive, entry, onClose }) {
  const format = filePreviewFormat(entry.path);
  const kind = format?.kind;
  const name = memberName(entry.path);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!archive || !kind) return;
    const limit = previewLimits[kind] ?? memberLimit;
    const controller = new AbortController();
    const { signal } = controller;
    let src;
    async function load() {
      const bytes = await archive.readEntry(entry, limit, signal);
      signal.throwIfAborted();
      if (kind === 'text') return { text: decodeText(bytes, false) };
      if (kind === 'docx') {
        const { parseDocx } = await import('./docx.js');
        signal.throwIfAborted();
        return { word: parseDocx(bytes) };
      }
      const file = new Blob([bytes], { type: format.mime });
      src = URL.createObjectURL(file);
      return { file, src };
    }
    load().then((result) => {
      if (!signal.aborted) setPreview(result);
    }).catch((issue) => {
      if (!signal.aborted) setError(issue instanceof Error && !('code' in issue) && !(issue instanceof TypeError)
        ? issue.message : previewFailure);
    });
    return () => {
      controller.abort();
      if (src) URL.revokeObjectURL(src);
    };
  }, [archive, entry, kind, format?.mime]);

  const unavailable = !kind ? '此文件格式暂不支持在线预览，请下载文件组查看。'
    : !archive ? '暂时无法读取压缩包内的文件，请下载文件组查看。' : '';
  function onMediaError() { setError(previewFailure); }
  function keepGroupOpen(event) { event.stopPropagation(); }

  return createPortal(<Dialog title={name} panelClass="group-member-dialog" onClose={onClose}
    onTouchStart={keepGroupOpen} onTouchMove={keepGroupOpen} onTouchEnd={keepGroupOpen}>
    <div className="detail-content attachment-preview">
      {(unavailable || error) && <Notice>{unavailable || error}</Notice>}
      {!unavailable && !error && !preview && <p className="muted" role="status">正在读取组内文件…</p>}
      {!error && preview && <>
        {kind === 'text' && <pre className="detail-text" tabIndex={0} aria-label="文件正文">{preview.text || '此文件没有文字。'}</pre>}
        {kind === 'docx' && <WordDocument {...preview.word} />}
        {kind === 'pdf' && <PdfPreview file={preview.file} fileUrl={preview.src} />}
        {kind === 'image' && <div className="detail-image">
          <img src={preview.src} alt={name} decoding="async" onError={onMediaError} />
        </div>}
        {kind === 'video' && <video className="attachment-video" src={preview.src} controls playsInline onError={onMediaError} />}
        {kind === 'audio' && <audio src={preview.src} controls onError={onMediaError} />}
      </>}
    </div>
  </Dialog>, document.body);
}

export function GroupPreview({ record, savedNames }) {
  const [archive, setArchive] = useState(null);
  const [error, setError] = useState('');
  const [limit, setLimit] = useState(pageSize);
  const [selected, setSelected] = useState(null);
  const { hash, size, hasData } = record;

  useEffect(() => {
    if (!hasData) return;
    const task = new AbortController();
    loadGroupArchive({ type: 'Group', hash, size }, task.signal).then((contents) => {
      if (!task.signal.aborted) setArchive(contents);
    }).catch((issue) => {
      if (!task.signal.aborted) setError(issue.message || '当前无法读取压缩包目录。');
    });
    return () => task.abort();
  }, [hash, size, hasData]);

  const saved = savedNames.map((path) => ({ path, directory: /[\\/]$/.test(path) }));
  const displayed = archive?.entries ?? saved;
  return <section className="group-preview" aria-label="文件组内容">
    <header>
      <h4>{archive ? '压缩包内容' : '记录中的文件'}</h4>
      {displayed.length > 0 && <span>{displayed.length} 项</span>}
    </header>
    {hasData && !archive && !error && <p className="muted" role="status">正在读取压缩包目录…</p>}
    {error && <p className="muted" role="status">{error}</p>}
    {displayed.length === 0 && (archive || !hasData || error) && <p className="muted">没有可列出的条目。</p>}
    {displayed.length > 0 && <ul className="group-files">
      {displayed.slice(0, limit).map((entry, index) => {
        const { path, directory } = entry;
        const name = memberName(path);
        const parent = path.replace(/[\\/]+$/, '').slice(0, -name.length);
        const Icon = directory ? Folder : File;
        return <li key={index} title={path}>
          <Icon size={16} role="img" aria-label={directory ? '目录' : '文件'} />
          <div><span>{name}</span>{parent && <small>{parent}</small>}</div>
          {!directory && <button type="button" className="button quiet group-preview-button"
            aria-label={'预览 ' + name} aria-haspopup="dialog" disabled={hasData && !archive && !error}
            onClick={() => setSelected(entry)}><Eye size={16} aria-hidden="true" />预览</button>}
        </li>;
      })}
    </ul>}
    {displayed.length > limit && <button type="button" className="button neutral" onClick={() => setLimit(limit + pageSize)}>
      显示更多条目
    </button>}
    {selected && <MemberPreview archive={archive} entry={selected} onClose={() => setSelected(null)} />}
  </section>;
}
