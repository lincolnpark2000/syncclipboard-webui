import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowClockwise, DownloadSimple, ArrowSquareOut, CaretLeft, CaretRight, ClipboardText, Clock, Copy, DotsThree, Eye, File as FileIcon,
  FileArchive, FileCode, FilePdf, FileText, FileVideo, Image, LinkSimple, PaperPlaneTilt, PencilSimple,
  PlayCircle, PushPin, ShareNetwork, Star, Tag, TextT, Trash, UploadSimple, Waveform,
} from '@phosphor-icons/react';
import { api, json, recordKey, recordText, recordUrl, request } from './api.js';
import { AttachmentPreview, attachmentFormat } from './attachment-preview.jsx';
import { GroupPreview } from './group-preview.jsx';
import { usePreviewNavigation } from './preview-navigation.js';
import { RecordThumbnail } from './thumbnails.jsx';
import { Dialog, IconButton, Notice } from './ui.jsx';

export const kinds = {
  Text: { label: '文本', icon: TextT, color: 'violet' },
  Image: { label: '图片', icon: Image, color: 'blue' },
  File: { label: '文件', icon: FileIcon, color: 'mint' },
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

function fileExtension(filename) {
  return /\.([a-z\d]{1,12})$/i.exec(filename.trim())?.[1].toUpperCase() ?? '';
}

function textPreview(record, detailed) {
  const text = record.text.trim();
  const firstLine = text.split(/\r?\n/, 1)[0];
  const whole = record.title || /^https?:\/\/\S+$/i.test(text) || (detailed && firstLine.length > 120);
  return (whole ? text : text.slice(firstLine.length).trimStart()).slice(0, detailed ? 2200 : 380);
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
  const extension = fileExtension(record.text).toLowerCase();
  const Symbol = record.type === 'Group' || ['zip', '7z', 'rar', 'gz'].includes(extension) ? FileArchive
    : extension === 'pdf' ? FilePdf : ['json', 'js', 'py', 'html', 'css', 'yaml', 'yml'].includes(extension) ? FileCode : FileText;
  return <div className="file-preview">
    <div className="file-symbol"><Symbol size={29} weight="duotone" /></div>
    <div>
      <strong>{record.type === 'Group' ? '文件组压缩包' : (extension.toUpperCase() || '文件')}</strong>
      <span>{displaySize(record.size) || '大小未知'}</span>
    </div>
  </div>;
}

function copyLabel(record) {
  if (record.type === 'Text') return '复制文本';
  if (!record.hasData) return '';
  return record.type === 'Image' ? '复制图片' : '复制分享链接';
}

const thumbnailIcons = { image: Image, video: FileVideo, pdf: FilePdf, docx: FileText, text: FileText, audio: Waveform };
const hoverPointer = '(hover: hover) and (pointer: fine)';

export function RecordCard({ record, sort, onOpen, onCopy, onToggle, busy, layout, thumbnailQueue }) {
  const cardRef = useRef(null);
  const pointer = useRef('');
  const [touchActions, setTouchActions] = useState(false);
  const waterfall = layout === 'waterfall';
  const detailed = layout === 'detailed' || waterfall;
  const medium = layout === 'medium';
  const shortcuts = detailed || medium;
  const { label, icon: KindIcon, color } = kinds[record.type];
  const timestamp = recordDate(record, sort);
  const title = recordTitle(record);
  const preview = record.type === 'Text' ? textPreview(record, detailed) : '';
  const size = record.type === 'Text' ? '' : displaySize(record.size);
  const labelForCopy = copyLabel(record);
  const hasImage = record.type === 'Image' && record.hasData;
  const format = attachmentFormat(record);
  const isVideo = format?.kind === 'video';
  const group = shortcuts && record.type === 'Group';
  const thumbKind = group ? 'group-list' : hasImage ? 'image' : (shortcuts || isVideo ? format?.kind : undefined);
  const isMedia = isVideo || format?.kind === 'audio';
  const canDownload = record.type !== 'Text' && record.hasData;
  const canReadFullText = detailed && record.type === 'Text'
    && (record.hasData || preview.length > 150 || preview.split('\n').length > 5);
  const extension = shortcuts && ['File', 'Image'].includes(record.type) ? fileExtension(record.text) : '';
  const waterfallFile = waterfall && record.type !== 'Text';
  const badge = waterfallFile ? (group ? 'ZIP' : extension) : extension || label;
  const cover = detailed && Boolean(thumbKind);
  const thumbnail = <RecordThumbnail record={record} kind={thumbKind} icon={thumbnailIcons[thumbKind] ?? KindIcon}
    queue={thumbnailQueue} cover={cover} badge={badge} groupNames={group ? groupFiles(record) : undefined} />;
  const previewVerb = hasImage ? '查看原图' : '预览';
  const previewHeading = previewVerb + ' ' + title;
  const coverContent = <>{thumbnail}
    {!waterfall && <span className="cover-preview-action" aria-hidden="true">
      {isMedia ? <PlayCircle size={22} weight="bold" /> : <Eye size={21} weight="bold" />}{previewVerb}
    </span>}
  </>;
  const visibleTags = record.tags.slice(0, detailed ? 3 : medium ? 2 : 1);

  useEffect(() => {
    if (!touchActions) return;
    function dismissOnOutsideTap(event) {
      if (!cardRef.current?.contains(event.target)) setTouchActions(false);
    }
    function dismissOnEscape(event) {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) setTouchActions(false);
    }
    document.addEventListener('pointerdown', dismissOnOutsideTap, true);
    document.addEventListener('keydown', dismissOnEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOnOutsideTap, true);
      document.removeEventListener('keydown', dismissOnEscape);
    };
  }, [touchActions]);

  function openFromCard(event, action) {
    if (waterfall && !touchActions && event.detail > 0
      && (pointer.current === 'touch' || !matchMedia(hoverPointer).matches)) {
      setTouchActions(true);
      return;
    }
    onOpen(record, action);
  }
  function open(event) { openFromCard(event, medium && format ? 'preview' : 'detail'); }
  const coverButton = <button className="record-cover-link" type="button" aria-label={previewHeading}
    onClick={(event) => openFromCard(event, 'preview')}>{coverContent}</button>;
  const actions = <div className={'record-actions' + (waterfall ? ' waterfall-actions' : '')}
    role="group" aria-label="记录快捷操作">
    {labelForCopy && <IconButton icon={labelForCopy === '复制分享链接' && !waterfall ? LinkSimple : Copy} size={19} weight={shortcuts ? 'bold' : 'regular'}
      className="record-action-copy" label={labelForCopy}
      caption={waterfall ? (labelForCopy === '复制分享链接' ? '链接' : '复制') : undefined} onClick={() => onCopy(record)} />}
    {shortcuts && <>
      <IconButton icon={Star} className="record-action-star" caption={waterfall ? '收藏' : undefined} weight={record.starred ? 'fill' : 'bold'}
        label={record.starred ? '取消收藏' : '收藏'} aria-pressed={record.starred} disabled={busy} onClick={() => onToggle(record, 'starred')} />
      <IconButton icon={PushPin} className="record-action-pin" caption={waterfall ? '置顶' : undefined} weight={record.pinned ? 'fill' : 'bold'}
        label={record.pinned ? '取消置顶' : '置顶'} aria-pressed={record.pinned} disabled={busy} onClick={() => onToggle(record, 'pinned')} />
      {canReadFullText && <IconButton icon={Eye} className="record-action-preview" weight="bold" caption="全文"
        label="查看全文" onClick={() => onOpen(record)} />}
      {canDownload && <a className="icon-button record-action-download" href={recordUrl(record, 'download')} download
        aria-label="下载附件" title="下载附件"><DownloadSimple size={19} weight="bold" aria-hidden="true" />
        {detailed && <span className="icon-caption" aria-hidden="true">下载</span>}</a>}
    </>}
    <IconButton icon={DotsThree} className="record-action-more" caption={waterfall ? '更多' : undefined} size={23} weight={shortcuts ? 'bold' : 'regular'} label="更多操作" aria-haspopup="dialog"
      onClick={() => onOpen(record, 'options')} disabled={busy} />
  </div>;
  return <article ref={cardRef} data-actions-open={touchActions || undefined}
    className={'record-card kind-' + color + (cover ? ' record-cover-card' : '') + (waterfall && !cover ? ' waterfall-plain' : '')
      + (waterfallFile ? ' waterfall-file' : '')}
    onPointerDown={waterfall ? (event) => { pointer.current = event.pointerType; } : undefined}>
    {cover && coverButton}
    {waterfallFile && !cover && badge && <span className="record-cover-badge" aria-hidden="true">{badge}</span>}
    {medium && <button className="record-medium-media" type="button" onClick={open}
      aria-label={thumbKind ? previewHeading : '查看 ' + title}>{thumbnail}</button>}
    <button className="record-open" type="button" onClick={open} aria-label={'打开 ' + title}>
      {!cover && !medium && thumbnail}
      <div className="record-copy">
        {!waterfallFile && <h3>{title}</h3>}
        {!shortcuts && preview && <p>{preview}</p>}
        <div className="record-meta">
          {!shortcuts && record.starred && <Star className="record-star" size={12} weight="fill" aria-label="已收藏" />}
          {!shortcuts && record.pinned && <PushPin size={12} weight="fill" aria-label="已置顶" />}
          {timestamp && <time dateTime={timestamp.toISOString()}>
            {waterfall && dateFormatter.format(timestamp) + ' '}{timeFormatter.format(timestamp)}
          </time>}
          {record.type !== 'Text' && <span>{[cover || (waterfallFile && badge) ? '' : extension || label, size].filter(Boolean).join(' · ')}</span>}
          {visibleTags.length > 0 && <span className="record-tag"><Tag size={12} />{visibleTags.join(' · ')}
            {record.tags.length > visibleTags.length && ' +' + (record.tags.length - visibleTags.length)}</span>}
        </div>
        {medium && preview && <p>{preview}</p>}
        {detailed && preview && <p className="record-expanded-text">{preview}</p>}
      </div>
    </button>
    {waterfall ? <div className="waterfall-controls">
      {waterfallFile && <h3 className="waterfall-filename" title={title}>{title}</h3>}
      {actions}
    </div> : actions}
  </article>;
}

function ActionButton({ icon: Icon, label, active, danger, onClick, disabled }) {
  return <button type="button" className={'record-menu-item' + (danger ? ' destructive' : '')}
    onClick={onClick} disabled={disabled} aria-pressed={active}>
    <Icon size={18} weight={active ? 'fill' : 'regular'} />{label}
  </button>;
}

export function RecordOptions({ record, capabilities, onClose, onOpen, onUpdate, onCopy, onCopyLink }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const attachment = record.type !== 'Text' && record.hasData;
  const labelForCopy = copyLabel(record);
  const editable = capabilities.title || capabilities.tags;
  const canShareFile = attachment && typeof navigator.share === 'function' && typeof navigator.canShare === 'function';

  async function toggle(field) {
    setBusy(true);
    setError('');
    try {
      await onUpdate(record, { [field]: !record[field] });
    } catch (issue) {
      setError(issue.message);
    } finally {
      setBusy(false);
    }
  }

  return <Dialog title="记录操作" onClose={onClose} busy={busy} panelClass="record-menu">
    <div className="record-menu-content">
      <p className="record-menu-title">{recordTitle(record)}</p>
      {error && <Notice>{error}</Notice>}
      <div className="record-menu-grid">
        <ActionButton icon={ArrowSquareOut} label="查看详情" disabled={busy} onClick={() => onOpen(record)} />
        {labelForCopy && <ActionButton icon={labelForCopy === '复制分享链接' ? LinkSimple : Copy} label={labelForCopy}
          disabled={busy} onClick={() => { onClose(); onCopy(record); }} />}
        {attachment && <a className="record-menu-item" href={recordUrl(record, 'download')} download
          aria-disabled={busy || undefined} onClick={(event) => { if (busy) event.preventDefault(); }}>
          <DownloadSimple size={18} />下载附件
        </a>}
        {canShareFile && <ActionButton icon={ShareNetwork} label="系统分享" disabled={busy} onClick={() => onOpen(record, 'share')} />}
        {attachment && record.type === 'Image' && <ActionButton icon={LinkSimple} label="复制分享链接" disabled={busy}
          onClick={() => { onClose(); onCopyLink(record); }} />}
        <ActionButton icon={Star} active={record.starred} label={record.starred ? '取消收藏' : '收藏'}
          disabled={busy} onClick={() => toggle('starred')} />
        <ActionButton icon={PushPin} active={record.pinned} label={record.pinned ? '取消置顶' : '置顶'}
          disabled={busy} onClick={() => toggle('pinned')} />
        {editable && <ActionButton icon={Tag} label={capabilities.title && capabilities.tags ? '编辑标题和标签' : capabilities.tags ? '编辑标签' : '编辑标题'}
          disabled={busy} onClick={() => onOpen(record, 'edit')} />}
        {(record.type === 'Text' || record.hasData) && <ActionButton icon={PaperPlaneTilt} label="同步到设备"
          disabled={busy} onClick={() => onOpen(record, 'publish')} />}
        <ActionButton icon={Trash} label="删除记录" danger disabled={busy} onClick={() => onOpen(record, 'delete')} />
      </div>
    </div>
  </Dialog>;
}

function sharedFilename(response, record) {
  const disposition = response.headers.get('x-clipboard-content-disposition') ?? '';
  const utf8 = /filename\*=utf-8''([^;]+)/i.exec(disposition)?.[1];
  let name = /filename="([^"]+)"/i.exec(disposition)?.[1];
  if (utf8) {
    try { name = decodeURIComponent(utf8.trim()); } catch { /* Use the regular filename. */ }
  }
  return (name || (record.type === 'Group' ? 'clipboard-files.zip' : record.text.trim()))
    .split(/[\\/]/).pop() || 'clipboard-attachment';
}

const shareMediaTypes = new Map([
  ['pdf', 'application/pdf'], ['zip', 'application/zip'], ['txt', 'text/plain'], ['csv', 'text/csv'],
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['heic', 'image/heic'],
  ['gif', 'image/gif'], ['webp', 'image/webp'], ['mp4', 'video/mp4'], ['mp3', 'audio/mpeg'],
]);

export function ShareAttachment({ record, onClose }) {
  const [attachment, setAttachment] = useState(null);
  const [preparing, setPreparing] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    async function prepare() {
      try {
        const response = await request(recordUrl(record, 'data'), { signal: controller.signal });
        if (response.status === 204) throw new Error('服务器没有返回附件数据。');
        const name = sharedFilename(response, record);
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        const extension = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase();
        const file = new File([blob], name, { type: shareMediaTypes.get(extension) ?? blob.type });
        if (navigator.canShare({ files: [file] })) setAttachment(file);
        else setError('浏览器不支持分享此文件格式，可以下载附件。');
      } catch (issue) {
        if (!controller.signal.aborted) setError(issue.message);
      } finally {
        if (!controller.signal.aborted) setPreparing(false);
      }
    }
    prepare();
    return () => controller.abort();
  }, [record]);

  async function share() {
    setError('');
    try {
      await navigator.share({ files: [attachment] });
      onClose();
    } catch (issue) {
      if (issue.name !== 'AbortError') setError('系统分享失败，可以下载附件。');
    }
  }

  return <Dialog title="分享附件" onClose={onClose} panelClass="record-menu">
    <div className="record-menu-content">
      <p className="record-menu-title">{attachment?.name ?? recordTitle(record)}</p>
      {preparing && <p className="muted" role="status">正在准备附件…</p>}
      {error && <Notice>{error}</Notice>}
      <div className="button-row">
        <a className="button neutral" href={recordUrl(record, 'download')} download><DownloadSimple size={17} />下载附件</a>
        <button className="button primary" disabled={!attachment} onClick={share}><ShareNetwork size={17} />打开系统分享</button>
      </div>
    </div>
  </Dialog>;
}

export function canPreviewRecord(record) {
  return !record.deleted && (record.type === 'Text' || (record.type === 'Image' && record.hasData) || Boolean(attachmentFormat(record)));
}

export function Detail({ record, initialAction, onClose, navigation, ...actions }) {
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(initialAction === 'delete' || initialAction === 'publish' ? initialAction : '');
  const [editing, setEditing] = useState(initialAction === 'edit');
  const blocked = Boolean(busy || editing || confirm);
  const dialogRef = useRef(null);
  const active = recordKey(record);
  const keyboardAndTouch = usePreviewNavigation(dialogRef, navigation, blocked);
  const heading = {
    edit: '编辑记录', publish: '同步到设备', delete: '删除记录',
  }[initialAction] ?? '记录详情';

  useLayoutEffect(() => {
    if (dialogRef.current) dialogRef.current.scrollTop = 0;
  }, [active]);

  const tools = navigation && <div className="preview-controls" role="group" aria-label="切换预览记录">
    <IconButton icon={CaretLeft} label="上一条" disabled={blocked || !navigation.previous}
      onClick={() => navigation.step(-1)} />
    <span className="preview-position" aria-live="polite">{navigation.position} / {navigation.total}</span>
    <IconButton icon={navigation.loading ? ArrowClockwise : CaretRight} label={navigation.loading ? '正在加载下一条' : '下一条'}
      className={navigation.loading ? 'spinning' : ''} disabled={blocked || !navigation.next || navigation.loading}
      onClick={() => navigation.step(1)} />
  </div>;
  function holdNavigation(set, value) {
    if (value) navigation?.cancel();
    set(value);
  }
  return <Dialog title={heading} onClose={onClose} busy={busy} dialogRef={dialogRef} tools={tools}
    panelClass={'detail-dialog' + (navigation ? ' preview-gallery' : '')} {...keyboardAndTouch}>
    <DetailContent key={active} {...{ record, initialAction, onClose, busy, confirm, editing }} {...actions}
      setBusy={(value) => holdNavigation(setBusy, value)} setConfirm={(value) => holdNavigation(setConfirm, value)}
      setEditing={(value) => holdNavigation(setEditing, value)} />
  </Dialog>;
}

function DetailContent({
  record, capabilities, cacheScope, initialAction, onClose, onUpdate, onCopy, onCopyLink, onPublish,
  busy, setBusy, confirm, setConfirm, editing, setEditing,
}) {
  const [content, setContent] = useState(null);
  const [fullError, setFullError] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const [title, setTitle] = useState(record.title);
  const [tags, setTags] = useState(record.tags.join('，'));
  const kind = kinds[record.type];
  const time = recordDate(record);
  const autoPlay = initialAction === 'play';
  const showPreview = initialAction === 'detail' || initialAction === 'preview' || autoPlay;

  useEffect(() => {
    if (!showPreview || record.type !== 'Text' || !record.hasData || record.deleted) return;
    const controller = new AbortController();
    recordText(record, controller.signal).then((text) => {
      if (!controller.signal.aborted) setContent(text);
    }).catch(() => {
      if (!controller.signal.aborted) setFullError('完整文本暂时无法读取，以下为服务器保留的预览。');
    });
    return () => controller.abort();
  }, [record.type, record.hash, record.hasData, record.deleted, showPreview]);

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

  function copyContent() {
    setCopied('');
    setError('');
    onCopy(record, (message, failed) => (failed ? setError : setCopied)(message));
  }

  return <>
    <div className="detail-content">
      <div className="detail-meta kind-violet">
        <span className={'type-tag kind-' + kind.color}><kind.icon size={15} />{kind.label}</span>
        {time && <span><Clock size={15} />{fullFormatter.format(time)}</span>}
      </div>
      <h3 className="detail-title">{recordTitle(record)}</h3>
      {record.tags.length > 0 && <div className="tags">{record.tags.map((tag) => <span key={tag}><Tag size={13} />{tag}</span>)}</div>}
      {showPreview && record.type === 'Text' && <>
        {fullError && <Notice>{fullError}</Notice>}
        {record.hasData && content === null && !record.deleted && !fullError && <p className="muted">正在读取完整文本…</p>}
        <pre className="detail-text">{content ?? record.text}</pre>
      </>}
      {showPreview && record.type === 'Image' && !record.deleted && <div className="detail-image"><Thumbnail record={record} /></div>}
      {showPreview && !['Text', 'Image'].includes(record.type) && <FilePreview record={record} />}
      {showPreview && (record.type === 'Group'
        ? <GroupPreview record={record} savedNames={groupFiles(record)} />
        : <AttachmentPreview record={record} cacheScope={cacheScope} autoPlay={autoPlay}
          startOpen={initialAction === 'preview' || autoPlay} />)}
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
          if (initialAction === 'edit') onClose();
        });
      }}>
        {capabilities.title && <label>自定义标题<input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={256} required={Boolean(record.title)} /></label>}
        {capabilities.tags && <label>标签<input value={tags} onChange={(event) => setTags(event.target.value)} placeholder="用逗号分隔标签" /></label>}
        <div className="button-row">
          <button type="button" className="button quiet" onClick={initialAction === 'edit' ? onClose : () => setEditing(false)} disabled={busy}>取消</button>
          <button className="button primary" disabled={busy}>保存</button>
        </div>
      </form>}
      {error && <Notice>{error}</Notice>}
      {copied && <p className="muted" role="status">{copied}</p>}
      {confirm && <div className="confirm">
        <p>{confirm === 'delete' ? '从服务器历史中删除这条记录？部分服务端可能同时清理附件。'
          : '将这条记录设为服务器当前剪贴板？已连接的设备可能随之更新。'}</p>
        <div className="button-row">
          <button className="button quiet" disabled={busy} onClick={initialAction === confirm ? onClose : () => setConfirm('')}>取消</button>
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
        {record.type === 'Text' && <button className="button primary" onClick={copyContent}><Copy size={17} />复制文本</button>}
        {record.type !== 'Text' && record.hasData &&
          <a className="button primary" href={recordUrl(record, 'download')} download><DownloadSimple size={17} />下载附件</a>}
        {record.type === 'Image' && record.hasData &&
          <button className="button neutral" disabled={busy} onClick={copyContent}><Copy size={17} />复制图片</button>}
        {record.type !== 'Text' && record.hasData &&
          <button className="button neutral" disabled={busy} onClick={() => { onClose(); onCopyLink(record); }}><LinkSimple size={17} />复制分享链接</button>}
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
  </>;
}

const textLimit = 250_000;
const textClipboardTypes = new Set(['text/plain', 'text/html', 'text/uri-list']);

function clipboardFile(blob, type) {
  const mime = type.replace(/^web /, '');
  const subtype = mime.split('/')[1]?.split('+')[0]?.replace(/^x-/, '');
  const extension = subtype === 'jpeg' ? 'jpg'
    : /^[a-z0-9]{1,12}$/i.test(subtype ?? '') ? subtype : 'bin';
  return new File([blob], 'clipboard-' + Date.now() + '.' + extension, { type: mime });
}

export function Composer({ uploadMB, onClose, onDone }) {
  const [mode, setMode] = useState('Text');
  const [text, setText] = useState('');
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState('');
  const [reading, setReading] = useState(false);
  const [manualPaste, setManualPaste] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const textInput = useRef(null);
  const limit = uploadMB * 1024 ** 2;
  const textMode = mode === 'Text';
  const imageMode = mode === 'Image';
  const working = busy || reading;

  useEffect(() => {
    if (!imageMode || !file?.type.startsWith('image/') || file.size > limit) {
      setPreview('');
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file, imageMode, limit]);

  useEffect(() => {
    if (textMode && manualPaste && !working) textInput.current?.focus();
  }, [manualPaste, textMode, working]);

  function chooseFile(selected) {
    setFile(selected);
    setManualPaste(false);
    setError(selected?.size > limit ? '文件超过 WebUI 上传限制。' : '');
  }

  async function readClipboard() {
    setError('');
    const clipboard = navigator.clipboard;
    if (textMode ? !clipboard?.readText : !clipboard?.read) {
      setManualPaste(true);
      return;
    }
    const start = textInput.current?.selectionStart ?? text.length;
    const end = textInput.current?.selectionEnd ?? start;
    setManualPaste(false);
    setReading(true);
    try {
      if (textMode) {
        const value = await clipboard.readText();
        const next = text.slice(0, start) + value + text.slice(end);
        if (!value) setError('剪贴板中没有可用的文字。');
        else if (next.length > textLimit) setError('文字最多支持 250,000 个字符。');
        else setText(next);
        return;
      }
      const items = await clipboard.read();
      for (const item of items) {
        const type = imageMode
          ? item.types.find((value) => value === 'image/png') ?? item.types.find((value) => value.startsWith('image/'))
          : item.types.find((value) => value.includes('/') && !textClipboardTypes.has(value.replace(/^web /, '')));
        if (type) {
          const blob = await item.getType(type);
          if (!imageMode || blob.size) {
            chooseFile(clipboardFile(blob, type));
            return;
          }
        }
      }
      if (imageMode) setError('剪贴板中没有可用的图片，请先复制截图。');
      else setManualPaste(true);
    } catch {
      setManualPaste(true);
    } finally {
      setReading(false);
    }
  }

  function pasteAttachment(event) {
    event.preventDefault();
    if (working) return;
    const data = event.clipboardData;
    const matches = (entry) => !imageMode || entry.type.startsWith('image/');
    const pasted = Array.from(data?.files ?? []).find(matches)
      ?? Array.from(data?.items ?? []).find((entry) => entry.kind === 'file' && matches(entry))?.getAsFile();
    if (!pasted || (imageMode && pasted.size === 0)) {
      setError(imageMode ? '剪贴板中没有可用的图片，请先复制截图。'
        : '浏览器没有提供可粘贴的文件，可以使用「选择文件」。');
      return;
    }
    chooseFile(pasted);
  }

  async function submit(event) {
    event.preventDefault();
    if (working || (mode === 'Text' ? !text.trim() : !file || file.size > limit)) return;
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
    <form className="composer" onSubmit={submit} onPaste={textMode ? undefined : pasteAttachment}>
      <p className="muted">发送后将更新服务器当前剪贴板，并同步到已连接的设备。</p>
      <div className="segmented" role="group" aria-label="发送类型">
        {['Text', 'Image', 'File'].map((value) => {
          const { label, icon: Icon } = kinds[value];
          return <button className={mode === value ? 'selected' : ''} aria-pressed={mode === value} disabled={working} key={value}
            type="button" onClick={() => {
              if (mode === value) return;
              setMode(value);
              chooseFile(null);
            }}><Icon size={17} />{label}</button>;
        })}
      </div>
      <div className="composer-content">
        <button className="button neutral" type="button" onClick={readClipboard} disabled={working}>
          {reading ? <ArrowClockwise size={17} className="spin" /> : <ClipboardText size={17} />}
          {reading ? '正在读取…' : '从剪贴板粘贴' + (textMode ? '文字' : kinds[mode].label)}
        </button>
        {!textMode && manualPaste && <div className="paste-target" contentEditable role="textbox" tabIndex={0}
          aria-label="长按这里，选择粘贴" data-placeholder="长按这里，选择「粘贴」"
          onDrop={(event) => event.preventDefault()} onInput={(event) => event.currentTarget.replaceChildren()} />}
        {textMode
          ? <textarea ref={textInput} className="compose-text" aria-label="要同步的文本" value={text}
            placeholder={manualPaste ? '长按输入框，选择「粘贴」' : '输入或粘贴文本…'}
            onChange={(event) => { setText(event.target.value); setError(''); }}
            spellCheck="false" maxLength={textLimit} disabled={working} />
          : <label className="file-input" key={mode}>
            <input type="file" aria-label={imageMode ? '选择图片' : '选择文件'} accept={imageMode ? 'image/*' : undefined}
              disabled={working} onChange={(event) => {
                chooseFile(event.target.files[0] ?? null);
                event.target.value = '';
              }} />
            {imageMode && preview
              ? <img className="compose-preview" src={preview} alt="待发送图片预览" onError={() => setPreview('')} />
              : <UploadSimple size={25} />}
            <strong>{file?.name ?? (imageMode ? '选择图片' : '选择文件')}</strong>
            <span>{file ? displaySize(file.size) : '单个文件最多 ' + uploadMB + ' MB'}</span>
          </label>}
      </div>
      {error && <Notice>{error}</Notice>}
      <div className="button-row">
        <button className="button quiet" type="button" onClick={onClose} disabled={busy}>取消</button>
        <button className="button primary" disabled={working || (mode === 'Text' ? !text.trim() : !file || file.size > limit)}>
          {busy ? <ArrowClockwise size={17} className="spin" /> : <PaperPlaneTilt size={17} />}{busy ? '发送中…' : '发送并同步'}
        </button>
      </div>
    </form>
  </Dialog>;
}
