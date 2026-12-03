import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowClockwise, ArrowDown, Trash } from '@phosphor-icons/react';
import { api, json, recordUrl } from './api.js';
import { displaySize, kinds } from './records.jsx';
import { Dialog, IconButton, Notice } from './ui.jsx';

const endpoint = '/api/file-management';
const pageSize = 25;
const noFormat = ':none';
const categories = {
  image: ['图片', 'png jpg jpeg webp gif avif bmp ico svg heic heif tiff tif'],
  document: ['文档', 'md markdown txt pdf doc docx xls xlsx ppt pptx csv rtf odt ods epub log json xml yaml yml'],
  video: ['视频', 'mp4 mov mkv avi webm m4v wmv flv ts'],
  audio: ['音频', 'mp3 wav flac m4a aac ogg opus aiff wma'],
  archive: ['压缩包', 'zip rar 7z tar gz bz2 xz'],
  group: ['文件组', ''],
  other: ['其他文件', ''],
};
const categoryFor = new Map(Object.entries(categories).flatMap(([key, [, values]]) =>
  values ? values.split(' ').map((value) => [value, key]) : []));
const formatLabel = (value) => value ? value.toUpperCase() : '无扩展名';
const timeFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23' });

function catalogEntry(record) {
  const name = record.type === 'Group' ? record.text.split(/\r\n|\r|\n/).find(Boolean) || '文件组' : record.text;
  const dot = name.lastIndexOf('.');
  const format = record.type === 'Group' ? 'zip' : dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  const category = record.type === 'Group' ? 'group' : record.type === 'Image' ? 'image' : categoryFor.get(format) ?? 'other';
  return { record, id: record.type + '-' + record.hash, name: name || '未命名文件', format, category };
}

function FileRow({ item, selected, disabled, onSelect, onOpen, onRemove }) {
  const { record, name, category, format } = item;
  const Icon = kinds[record.type].icon;
  const date = Date.parse(record.created);
  return <li className="managed-file-row">
    <input type="checkbox" aria-label={'选择 ' + name} checked={selected} disabled={disabled || record.current}
      onChange={(event) => onSelect(item.id, event.target.checked)} />
    <Icon size={21} weight="duotone" aria-hidden="true" />
    <div className="managed-file-name">
      <button type="button" className="managed-file-open" onClick={() => onOpen(record)}>{name}</button>
      <span className="muted">{[categories[category][0], formatLabel(format),
        Number.isFinite(date) && timeFormat.format(date), record.current && '当前剪贴板'].filter(Boolean).join(' · ')}</span>
    </div>
    <span className="managed-file-size">{displaySize(record.size) || '—'}</span>
    {record.hasData && <a className="icon-button managed-download" href={recordUrl(record, 'download')} aria-label={'下载 ' + name} title="下载">
      <ArrowDown size={17} aria-hidden="true" />
    </a>}
    <IconButton icon={Trash} className="danger-quiet" label={'删除 ' + name} disabled={disabled || record.current}
      onClick={() => onRemove(item)} />
  </li>;
}

export function FileManagement({ onOpen, onCleanup }) {
  const [snapshot, setSnapshot] = useState(null);
  const [reload, setReload] = useState(0);
  const [job, setJob] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [statusError, setStatusError] = useState('');
  const [listError, setListError] = useState('');
  const [category, setCategory] = useState('');
  const [extension, setExtension] = useState('');
  const [minimum, setMinimum] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  const [page, setPage] = useState(1);
  const completed = useRef('');
  const deleting = job?.phase === 'deleting';
  const busy = pending || deleting || !job || !snapshot;

  function refresh() {
    setSnapshot(null);
    setListError('');
    setReload((value) => value + 1);
  }

  useEffect(() => {
    const controller = new AbortController();
    api(endpoint, { signal: controller.signal }).then(setSnapshot).catch((issue) => {
      if (!controller.signal.aborted) setListError(issue.message);
    });
    return () => controller.abort();
  }, [reload]);

  useEffect(() => {
    if (job && !deleting && !statusError) return;
    const controller = new AbortController();
    async function status() {
      try {
        const result = await api(endpoint + '/delete', { signal: controller.signal });
        if (controller.signal.aborted) return;
        setJob(result);
        setStatusError('');
      } catch (issue) {
        if (!controller.signal.aborted) setStatusError(issue.message);
      }
    }
    status();
    const timer = setInterval(status, 900);
    return () => { controller.abort(); clearInterval(timer); };
  }, [Boolean(job), deleting, Boolean(statusError)]);

  useEffect(() => {
    if (job?.phase !== 'done' || completed.current === job.id) return;
    completed.current = job.id;
    setSelected(new Set());
    refresh();
    if (job.removed) onCleanup?.();
  }, [job, onCleanup]);

  const files = useMemo(() => snapshot?.records.map(catalogEntry) ?? [], [snapshot]);
  const formats = useMemo(() => [...new Set(files.map(({ format }) => format))].sort(), [files]);
  const filtered = files.filter(({ record, category: kind, format }) => (
    (!category || category === kind) && (!extension || extension === (format || noFormat))
    && (!minimum || (record.size !== null && record.size > Number(minimum) * 1024 ** 2))
  ));
  const removable = filtered.filter(({ record }) => !record.current);
  const allChecked = removable.length > 0 && removable.every(({ id }) => selected.has(id));
  const totalRemovable = files.filter(({ record }) => !record.current).length;
  const hiddenSelected = selected.size - filtered.filter(({ id }) => selected.has(id)).length;
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const visiblePage = Math.min(page, pages);
  const visible = filtered.slice((visiblePage - 1) * pageSize, visiblePage * pageSize);

  function changeFilter(setter, value) {
    setter(value);
    setPage(1);
  }

  function select(ids, marked) {
    setSelected((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (marked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  async function remove() {
    setPending(true);
    setError('');
    try {
      const result = await api(endpoint + '/delete', json('POST', {
        id: snapshot.id, all: confirm.all, keys: confirm.keys, confirm: true,
      }));
      setConfirm(null);
      setJob(result);
    } catch (issue) {
      setError(issue.message);
      setConfirm(null);
      if (issue.status === 409) {
        setJob(null);
        setSelected(new Set());
        refresh();
      }
    } finally {
      setPending(false);
    }
  }

  return <section className="file-management" aria-label="文件管理">
    <div className="file-management-filters">
      <label>类别<select aria-label="类别" value={category} onChange={(event) => changeFilter(setCategory, event.target.value)}>
        <option value="">全部类别</option>
        {Object.entries(categories).map(([value, [label]]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>格式<select aria-label="格式" value={extension} onChange={(event) => changeFilter(setExtension, event.target.value)}>
        <option value="">全部格式</option>
        {extension && !formats.includes(extension === noFormat ? '' : extension) && <option value={extension}>{formatLabel(extension === noFormat ? '' : extension)}</option>}
        {formats.map((format) => <option key={format} value={format || noFormat}>{formatLabel(format)}</option>)}
      </select></label>
      <label>大于（MB）<input type="number" min="0" step="any" inputMode="decimal" placeholder="不限"
        value={minimum} onChange={(event) => changeFilter(setMinimum, event.target.value.startsWith('-') ? '' : event.target.value)} /></label>
      <button type="button" className="button neutral" aria-pressed={minimum === '20'} onClick={() => changeFilter(setMinimum, minimum === '20' ? '' : '20')}>大于 20 MB</button>
      <IconButton icon={ArrowClockwise} label="刷新文件列表" disabled={pending || deleting} onClick={() => { setSelected(new Set()); refresh(); }} />
    </div>
    <div className="file-management-toolbar">
      <label><input type="checkbox" checked={allChecked} disabled={busy || !removable.length}
        onChange={(event) => select(removable.map(({ id }) => id), event.target.checked)} />全选筛选结果</label>
      <span className="muted" role="status">{snapshot ? filtered.length + ' 个文件 · 已选 ' + selected.size + ' 个'
        + (hiddenSelected > 0 ? '（' + hiddenSelected + ' 个在筛选结果外）' : '') : listError ? '文件列表加载失败' : '正在读取文件列表…'}</span>
      <div className="button-row">
        <button type="button" className="button neutral" disabled={busy || !selected.size}
          onClick={() => setConfirm({ keys: [...selected], count: selected.size })}>删除所选</button>
        <button type="button" className="button danger-quiet" disabled={busy || !totalRemovable}
          onClick={() => setConfirm({ all: true, count: totalRemovable })}>清除全部文件</button>
      </div>
    </div>
    {(error || listError || statusError || job?.error) && <Notice>{error || listError || statusError || job.error}</Notice>}
    {deleting && <p className="muted" role="status">正在删除，已处理 {job.removed + job.skipped + job.failed} / {job.total} 个。</p>}
    {job?.phase === 'done' && <p className="muted" role="status">已删除 {job.removed} 个文件
      {job.skipped > 0 && '，跳过 ' + job.skipped + ' 个当前剪贴板、已变动或已删除的文件'}
      {job.failed > 0 && '，有 ' + job.failed + ' 个未能删除'}。</p>}
    {visible.length > 0 && <ul className="managed-file-list">
      {visible.map((item) => <FileRow key={item.id} item={item} selected={selected.has(item.id)} disabled={busy}
        onSelect={(id, checked) => select([id], checked)} onOpen={onOpen}
        onRemove={({ id, name }) => setConfirm({ keys: [id], count: 1, name })} />)}
    </ul>}
    {snapshot && !visible.length && <p className="muted">没有符合条件的文件。</p>}
    {pages > 1 && <nav className="file-management-pages" aria-label="文件分页">
      <button type="button" className="button neutral" disabled={visiblePage <= 1} onClick={() => setPage(visiblePage - 1)}>上一页</button>
      <span>{visiblePage} / {pages}</span>
      <button type="button" className="button neutral" disabled={visiblePage >= pages} onClick={() => setPage(visiblePage + 1)}>下一页</button>
    </nav>}
    {confirm && <Dialog title={confirm.all ? '清除全部文件' : '删除文件'} panelClass="record-menu" busy={pending} onClose={() => setConfirm(null)}>
      <div className="detail-content">
        <p>{confirm.all ? '将清除列表中的 ' + confirm.count + ' 个可删除文件，包括筛选结果外、收藏和置顶的文件。'
          : confirm.name ? '将删除「' + confirm.name + '」。' : '将删除所选的 ' + confirm.count + ' 个文件。'}</p>
        <p className="muted">对应的历史记录和 NAS 附件会被删除，现有分享链接将失效。当前剪贴板中的附件会保留。</p>
        <div className="button-row">
          <button type="button" className="button quiet" autoFocus disabled={pending} onClick={() => setConfirm(null)}>取消</button>
          <button type="button" className="button danger" disabled={pending} onClick={remove}>确认删除</button>
        </div>
      </div>
    </Dialog>}
  </section>;
}
