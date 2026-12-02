import { useEffect, useState } from 'react';
import {
  ArrowClockwise, ArrowDown, DownloadSimple, ArrowSquareOut, Clock, Copy, DotsThree, File,
  FileArchive, FileCode, FilePdf, FileText, Image, PaperPlaneTilt, PencilSimple,
  PushPin, Star, Tag, TextT, Trash, UploadSimple,
} from '@phosphor-icons/react';
import { api, copyImage, copyText, json, recordText, recordUrl } from './api.js';
import { Dialog, IconButton, Notice } from './ui.jsx';

export const kinds = {
  Text: { label: '文本', icon: TextT, color: 'violet' },
  Image: { label: '图片', icon: Image, color: 'blue' },
  File: { label: '文件', icon: File, color: 'mint' },
  Group: { label: '文件组', icon: FileArchive, color: 'mint' },
};

const timeFormatter = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dateFormatter = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' });
const fullFormatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23' });

export function recordDate(record, sort) {
  const date = new Date((sort === 'accessed' ? record.accessed : record.created) ?? '');
  return Number.isNaN(+date) ? null : date;
}

export function dayLabel(date) {
  if (!date) return '日期未知';
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return '今天';
  now.setDate(now.getDate() - 1);
  if (date.toDateString() === now.toDateString()) return '昨天';
  return date.getFullYear() === now.getFullYear() ? dateFormatter.format(date) : date.toLocaleDateString('zh-CN');
}

export function displaySize(bytes) {
  if (bytes === null || !Number.isFinite(bytes)) return '';
  if (bytes < 1024) return bytes + ' B';
  const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), 3);
  return (bytes / 1024 ** unit).toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + ' ' + ['B', 'KB', 'MB', 'GB'][unit];
}

function recordTitle(record) {
  if (record.title) return record.title;
  if (record.type === 'Group') return groupFiles(record)[0] || '文件组';
  if (record.type !== 'Text') return record.text || kinds[record.type].label + '记录';
  if (/^https?:\/\/\S+$/i.test(record.text.trim())) {
    try {
      return new URL(record.text.trim()).hostname;
    } catch { /* Use the text if it is not a valid URL. */ }
  }
  return record.text.trim().split(/\r?\n/)[0]?.slice(0, 120) || '文本记录';
}

function groupFiles(record) {
  return record.text.split(/\r\n|\r|\n/).filter(Boolean);
}

function textPreview(record) {
  const text = record.text.trim();
  const firstLine = text.split(/\r?\n/, 1)[0];
  if (record.title || firstLine.length > 75 || /^https?:\/\/\S+$/i.test(text)) return text.slice(0, 380);
  return text.slice(firstLine.length).trimStart().slice(0, 380);
}

function Thumbnail({ record }) {
  const [failed, setFailed] = useState(false);
  if (!record.hasData || failed) {
    return <div className="image-missing"><Image size={27} /><span>{failed ? '预览不可用' : '无图片附件'}</span></div>;
  }
  return <img src={recordUrl(record, 'preview')} loading="lazy" decoding="async" alt={record.text || '剪贴板图片'}
    onError={() => setFailed(true)} />;
}

function FilePreview({ record }) {
  const extension = record.text.match(/\.([a-z\d]{1,12})$/i)?.[1]?.toLowerCase();
  const Symbol = record.type === 'Group' || ['zip', '7z', 'rar', 'gz'].includes(extension) ? FileArchive
    : extension === 'pdf' ? FilePdf : ['json', 'js', 'py', 'html', 'css', 'yaml', 'yml'].includes(extension) ? FileCode : FileText;
  return <div className="file-preview">
    <div className="file-symbol"><Symbol size={29} weight="duotone" /></div>
    <div>
      <strong>{record.type === 'Group' ? '文件组压缩包' : (extension?.toUpperCase() ?? '文件')}</strong>
      <span>{[record.type === 'Group' ? groupFiles(record).length + ' 个条目' : null,
        displaySize(record.size)].filter(Boolean).join(' · ') || '大小未知'}</span>
    </div>
    {record.hasData && <ArrowDown size={18} className="file-arrow" />}
  </div>;
}

export function RecordCard({ record, sort, onOpen, onStar, onCopy, busy }) {
  const kind = kinds[record.type];
  const KindIcon = kind.icon;
  const timestamp = recordDate(record, sort);
  const preview = record.type === 'Text' ? textPreview(record) : '';
  return <article className={'record-card kind-' + kind.color}>
    <div className="record-meta">
      <span className="type-tag"><KindIcon size={15} weight="bold" /> {kind.label}</span>
      <div className="meta-right">
        {record.pinned && <PushPin size={15} weight="fill" aria-label="已置顶" />}
        {timestamp && <time dateTime={timestamp.toISOString()}>{timeFormatter.format(timestamp)}</time>}
      </div>
    </div>
    <button className="record-body" type="button" onClick={() => onOpen(record)} aria-label={'打开 ' + recordTitle(record)}>
      {record.type === 'Image' && !record.deleted && <div className="image-frame"><Thumbnail record={record} /></div>}
      <h3>{recordTitle(record)}</h3>
      {preview && <p>{preview}</p>}
      {!['Text', 'Image'].includes(record.type) && <FilePreview record={record} />}
    </button>
    <footer className="record-footer">
      <div className="record-labels">
        {record.tags.length > 0
          ? <><Tag size={14} /><span>{record.tags[0]}{record.tags.length > 1 && ' +' + (record.tags.length - 1)}</span></>
          : <span>{record.type === 'Text' ? (record.size ?? record.text.length).toLocaleString('zh-CN') + ' 字符'
            : record.type === 'Image' ? displaySize(record.size) : record.hasData && !record.deleted ? '可下载' : '无附件'}</span>}
      </div>
      <div className="record-actions">
        {!record.deleted && <IconButton icon={Star} size={18} label={record.starred ? '取消收藏' : '收藏'}
          className={record.starred ? 'is-starred' : ''} aria-pressed={record.starred} onClick={() => onStar(record)} disabled={busy} />}
        {!record.deleted && record.type === 'Text' &&
          <IconButton icon={Copy} size={18} label="复制文本" onClick={() => onCopy(record)} />}
        {!record.deleted && record.type !== 'Text' && record.hasData && <a className="icon-button"
          href={recordUrl(record, 'download')} download title="下载附件" aria-label="下载附件"><DownloadSimple size={18} /></a>}
        <IconButton icon={DotsThree} size={21} label="打开详情" onClick={() => onOpen(record)} />
      </div>
    </footer>
  </article>;
}

export function Detail({ record, capabilities, onClose, onUpdate, onCopy, onNotify, onPublish }) {
  const [content, setContent] = useState(null);
  const [fullError, setFullError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState('');
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(record.title);
  const [tags, setTags] = useState(record.tags.join('，'));
  const kind = kinds[record.type];
  const time = recordDate(record);

  useEffect(() => {
    let current = true;
    if (record.type === 'Text' && record.hasData && !record.deleted) {
      recordText(record).then((text) => { if (current) setContent(text); })
        .catch(() => { if (current) setFullError('完整文本暂时无法读取，以下为服务器保留的预览。'); });
    }
    return () => { current = false; };
  }, [record.type, record.hash, record.hasData, record.deleted]);

  async function change(task) {
    setBusy(true);
    setError('');
    try {
      await task();
      setConfirm('');
    } catch (issue) {
      setError(issue.message);
    } finally {
      setBusy(false);
    }
  }

  return <Dialog title="记录详情" onClose={onClose} busy={busy} panelClass="detail-dialog">
    <div className="detail-content">
      <div className="detail-meta kind-violet">
        <span className={'type-tag kind-' + kind.color}><kind.icon size={15} />{kind.label}</span>
        {time && <span><Clock size={15} />{fullFormatter.format(time)}</span>}
      </div>
      <h3 className="detail-title">{recordTitle(record)}</h3>
      {record.tags.length > 0 && <div className="tags">{record.tags.map((tag) => <span key={tag}><Tag size={13} />{tag}</span>)}</div>}
      {record.type === 'Text' && <>
        {fullError && <Notice>{fullError}</Notice>}
        {record.hasData && content === null && !record.deleted && !fullError && <p className="muted">正在读取完整文本…</p>}
        <pre className="detail-text">{content ?? record.text}</pre>
      </>}
      {record.type === 'Image' && !record.deleted && <div className="detail-image"><Thumbnail record={record} /></div>}
      {!['Text', 'Image'].includes(record.type) && <FilePreview record={record} />}
      {record.type === 'Group' && <ul className="group-files" aria-label="文件组内容">
        {groupFiles(record).map((name, index) => <li key={index}><File size={16} />{name}</li>)}
      </ul>}
      {editing && <form className="edit-form" onSubmit={(event) => {
        event.preventDefault();
        const values = [...new Set(tags.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean))];
        if (values.length > 32 || values.some((tag) => tag.length > 64)) {
          setError('最多 32 个标签，每个标签不超过 64 个字符。');
          return;
        }
        change(async () => {
          await onUpdate(record, {
            ...(capabilities.title && title.trim() ? { title: title.trim() } : {}),
            ...(capabilities.tags ? { tags: values } : {}),
          });
          setEditing(false);
        });
      }}>
        {capabilities.title && <label>自定义标题<input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={256} required={Boolean(record.title)} /></label>}
        {capabilities.tags && <label>标签<input value={tags} onChange={(event) => setTags(event.target.value)} placeholder="用逗号分隔标签" /></label>}
        <div className="button-row">
          <button type="button" className="button quiet" onClick={() => setEditing(false)} disabled={busy}>取消</button>
          <button className="button primary" disabled={busy}>保存</button>
        </div>
      </form>}
      {error && <Notice>{error}</Notice>}
      {confirm && <div className="confirm">
        <p>{confirm === 'delete' ? '从服务器历史中删除这条记录？部分服务端可能同时清理附件。'
          : '将这条记录设为服务器当前剪贴板？已连接的设备可能随之更新。'}</p>
        <div className="button-row">
          <button className="button quiet" disabled={busy} onClick={() => setConfirm('')}>取消</button>
          <button className={'button ' + (confirm === 'delete' ? 'danger' : 'primary')} disabled={busy}
            onClick={() => change(() => confirm === 'delete' ? onUpdate(record, { isDelete: true }) : onPublish(record))}>
            {confirm === 'delete' ? '确认删除' : '确认同步'}
          </button>
        </div>
      </div>}
    </div>
    {!confirm && !editing && <footer className="detail-actions">
      {record.deleted ? <>
        {record.type === 'Text' && !record.hasData && <button className="button neutral" disabled={busy}
          onClick={() => change(() => onUpdate(record, { isDelete: false }))}>尝试恢复文本</button>}
        <span className="muted">可恢复范围由 SyncClipboard 服务端决定。</span>
      </> : <>
        {record.type === 'Text' && <button className="button primary" onClick={() => onCopy(record)}><Copy size={17} />复制文本</button>}
        {record.type !== 'Text' && record.hasData &&
          <a className="button primary" href={recordUrl(record, 'download')} download><DownloadSimple size={17} />下载附件</a>}
        {record.type === 'Image' && record.hasData && navigator.clipboard?.write && window.ClipboardItem &&
          <button className="button neutral" disabled={busy} onClick={() => change(async () => {
            await copyImage(record);
            onNotify('图片已复制');
          })}><Copy size={17} />复制图片</button>}
        <button className="button neutral" disabled={busy} onClick={() => change(() => onUpdate(record, { starred: !record.starred }))}>
          <Star size={17} weight={record.starred ? 'fill' : 'regular'} />{record.starred ? '取消收藏' : '收藏'}
        </button>
        <button className="button neutral" disabled={busy} onClick={() => change(() => onUpdate(record, { pinned: !record.pinned }))}>
          <PushPin size={17} weight={record.pinned ? 'fill' : 'regular'} />{record.pinned ? '取消置顶' : '置顶'}
        </button>
        {(capabilities.title || capabilities.tags) && <button className="button neutral" onClick={() => setEditing(true)} disabled={busy}>
          <PencilSimple size={17} />编辑信息
        </button>}
        {(record.type === 'Text' || record.hasData) && <button className="button neutral" onClick={() => setConfirm('publish')} disabled={busy}>
          <ArrowSquareOut size={17} />同步到设备
        </button>}
        <button className="button danger-quiet" disabled={busy} onClick={() => setConfirm('delete')}><Trash size={17} />删除</button>
      </>}
    </footer>}
  </Dialog>;
}

export function Composer({ uploadMB, onClose, onDone }) {
  const [mode, setMode] = useState('Text');
  const [text, setText] = useState('');
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (mode === 'Text') await api('/api/current', json('PUT', { text }));
      else await api('/api/current/file', {
        method: 'PUT',
        headers: { 'X-File-Name': encodeURIComponent(file.name), 'X-File-Type': mode },
        body: file,
      });
      onDone();
    } catch (issue) {
      setError(issue.message);
    } finally {
      setBusy(false);
    }
  }

  return <Dialog title="发送到剪贴板" onClose={onClose} busy={busy}>
    <form className="composer" onSubmit={submit}>
      <p className="muted">发送后将更新服务器当前剪贴板，并同步到已连接的设备。</p>
      <div className="segmented" role="group" aria-label="发送类型">
        {['Text', 'Image', 'File'].map((value) => {
          const { label, icon: Icon } = kinds[value];
          return <button className={mode === value ? 'selected' : ''} aria-pressed={mode === value} disabled={busy} key={value}
            type="button" onClick={() => { setMode(value); setFile(null); setError(''); }}><Icon size={17} />{label}</button>;
        })}
      </div>
      {mode === 'Text' ? <textarea className="compose-text" aria-label="要同步的文本" placeholder="输入或粘贴文本…" value={text}
        onChange={(event) => setText(event.target.value)} spellCheck="false" maxLength={250_000} disabled={busy} />
        : <label className="file-input" key={mode}>
          <input type="file" aria-label={mode === 'Image' ? '选择图片' : '选择文件'} accept={mode === 'Image' ? 'image/*' : undefined} disabled={busy}
            onChange={(event) => {
              const selected = event.target.files[0] ?? null;
              setFile(selected);
              setError(selected?.size > uploadMB * 1024 ** 2 ? '文件超过 WebUI 上传限制。' : '');
            }} />
          <UploadSimple size={25} />
          <strong>{file?.name ?? (mode === 'Image' ? '选择图片' : '选择文件')}</strong>
          <span>{file ? displaySize(file.size) : '单个文件最多 ' + uploadMB + ' MB'}</span>
        </label>}
      {error && <Notice>{error}</Notice>}
      <div className="button-row">
        <button className="button quiet" type="button" onClick={onClose} disabled={busy}>取消</button>
        <button className="button primary" disabled={busy || (mode === 'Text' ? !text.trim() : !file || file.size > uploadMB * 1024 ** 2)}>
          {busy ? <ArrowClockwise size={17} className="spin" /> : <PaperPlaneTilt size={17} />}{busy ? '发送中…' : '发送并同步'}
        </button>
      </div>
    </form>
  </Dialog>;
}
