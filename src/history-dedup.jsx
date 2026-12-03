import { useEffect, useRef, useState } from 'react';
import { api, json, recordUrl } from './api.js';
import { displaySize, kinds } from './records.jsx';
import { Dialog, Notice } from './ui.jsx';

const endpoint = '/api/history-dedup';

function DuplicateGroup({ group, marked, kept, onMark, onKeep }) {
  const keeper = group.copies.find(({ hash }) => hash === kept) ?? group.copies[0];
  const { label, icon: KindIcon, color } = kinds[keeper.type];
  const hasProtected = group.copies.some((record) => record.protected);
  return <section className="dedup-group">
    <label className="dedup-group-select">
      <input type="checkbox" checked={marked} disabled={!group.removable} onChange={(event) => onMark(event.target.checked)} />
      <span>选择此组</span>
      <span className={'kind-' + color + ' dedup-kind'}>{label}</span>
      <span className="muted">{group.copies.length} 条 · 可清理 {group.removable} 条</span>
    </label>
    <div className="dedup-group-body">
      {keeper.type === 'Image'
        ? <img className="dedup-group-thumb" src={recordUrl(keeper, 'preview')} alt="" loading="lazy" decoding="async" />
        : <span className="dedup-group-thumb dedup-kind-icon" aria-hidden="true"><KindIcon size={30} weight="duotone" /></span>}
      <fieldset className="dedup-keep-options">
        <legend>保留</legend>
        {group.copies.map((record) => <label key={record.hash}>
          <input type="radio" name={'keep-' + group.id} checked={record.hash === kept}
            disabled={!group.removable || (hasProtected && !record.protected)} onChange={() => onKeep(record.hash)} />
          <span>
            <span className="dedup-file-name">{(record.title || record.text).slice(0, 240) || label}</span>
            <span className="muted dedup-file-meta">{[
              displaySize(record.size),
              record.created && new Date(record.created).toLocaleString('zh-CN', { hour12: false }),
              record.protected && '受保护',
            ].filter(Boolean).join(' · ')}</span>
          </span>
        </label>)}
      </fieldset>
    </div>
  </section>;
}

export function HistoryDedupDialog({ onClose, onCleanup }) {
  const [state, setState] = useState(null);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(() => new Map());
  const [kept, setKept] = useState(() => new Map());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState('');
  const revision = useRef(0);
  const sending = useRef(false);
  const notified = useRef('');
  const scanning = state?.phase === 'scanning';
  const cleaning = state?.phase === 'cleaning';
  const activeJob = scanning || cleaning;

  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      if (sending.current) return;
      const active = revision.current;
      try {
        const result = await api(endpoint + '?page=' + page, { signal: controller.signal });
        if (active !== revision.current || controller.signal.aborted) return;
        setState(result);
        if (result.page !== page) setPage(result.page);
      } catch (issue) {
        if (active === revision.current && !controller.signal.aborted) setError(issue.message);
      }
    }
    refresh();
    const timer = setInterval(refresh, activeJob ? 750 : 8000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [page, activeJob]);

  useEffect(() => {
    if (!state?.removed || state.phase === 'cleaning') return;
    const key = state.id + '/' + state.removed + '/' + state.requested;
    if (notified.current === key) return;
    notified.current = key;
    onCleanup?.();
  }, [state, onCleanup]);

  async function run(route, options) {
    sending.current = true;
    revision.current++;
    setPending(true);
    setError('');
    try {
      const result = await api(endpoint + route, options);
      setState(result);
      return result;
    } catch (issue) {
      setError(issue.message);
      return null;
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  async function start(mode) {
    const result = await run('', json('POST', { mode }));
    if (result) {
      setPage(1);
      setSelected(new Map());
      setKept(new Map());
      setConfirm('');
      notified.current = '';
    }
  }

  async function remove() {
    const choices = [...selected.values()];
    const result = await run('/clean', json('POST', { id: state.id, all: confirm === 'all', selected: choices, confirm: true }));
    if (result) {
      setConfirm('');
      setSelected(new Map());
      notified.current = '';
    }
  }

  function selectGroup(group, marked, keep) {
    setSelected((previous) => {
      const next = new Map(previous);
      if (marked) next.set(group.id, { group: group.id, keep });
      else next.delete(group.id);
      return next;
    });
  }

  const done = state && ['ready', 'error'].includes(state.phase);
  const modeLabel = state?.mode === 'deep' ? '深度扫描' : '快速扫描';
  const labels = scanning
    ? state.total === null ? modeLabel + '正在读取历史，已读取 ' + state.listed + ' 条。'
      : modeLabel + '已比对 ' + state.scanned + ' / ' + state.total + ' 条候选记录。'
    : cleaning ? '正在清理，已移除 ' + state.removed + ' / ' + state.requested + ' 条。'
    : done ? modeLabel + '已读取 ' + state.listed + ' 条历史记录，找到 ' + state.groupCount + ' 组重复记录。'
    : state?.phase === 'cancelled' ? '扫描已取消。' : '扫描文本、图片、文件和文件组。';

  return <Dialog title="手动去重" panelClass="dedup-history-dialog" onClose={onClose} busy={pending}>
    <div className="detail-content">
      <div className="dedup-history-toolbar">
        <p className="muted" role="status">{labels}</p>
        {scanning
          ? <button type="button" className="button neutral" disabled={pending} onClick={() => run('', { method: 'DELETE' })}>取消扫描</button>
          : <div className="button-row">
            <button type="button" className="button primary" disabled={pending || cleaning || !state} onClick={() => start('quick')}>快速扫描</button>
            <button type="button" className="button neutral" disabled={pending || cleaning || !state} onClick={() => start('deep')}>深度扫描</button>
          </div>}
      </div>
      {!scanning && !cleaning && <p className="muted">快速扫描优先核对已有校验值。深度扫描还会比较 PNG 像素，并读取缺少校验值的候选附件。</p>}
      {(error || state?.error) && <Notice>{error || state.error}</Notice>}
      {done && state.skipped > 0 && <p className="muted">有 {state.skipped} 条无法校验，已跳过。</p>}
      {done && state.requested > 0 && <p className="muted" role="status">已清理 {state.removed} 条{state.notRemoved > 0 ? '，跳过 ' + state.notRemoved + ' 条受保护或已变动的记录' : ''}。</p>}
      {done && state.groupCount > 0 && <>
        <p className="muted">每组可选择保留的记录。当前剪贴板、收藏、置顶、分享及有标题或标签的记录受保护。</p>
        {state.groups.map((group) => {
          const keep = kept.get(group.id) ?? group.keep;
          const marked = selected.has(group.id);
          return <DuplicateGroup key={group.id} group={group} kept={keep} marked={marked}
            onMark={(value) => selectGroup(group, value, keep)} onKeep={(value) => {
              setKept((previous) => new Map(previous).set(group.id, value));
              if (marked) selectGroup(group, true, value);
            }} />;
        })}
        {state.pages > 1 && <nav className="dedup-history-page" aria-label="重复记录分页">
          <button type="button" className="button neutral" disabled={page <= 1 || pending} onClick={() => setPage(page - 1)}>上一页</button>
          <span>{page} / {state.pages}</span>
          <button type="button" className="button neutral" disabled={page >= state.pages || pending} onClick={() => setPage(page + 1)}>下一页</button>
        </nav>}
      </>}
      {confirm && <div className="confirm">
        <p>{confirm === 'all'
          ? '将按推荐方式保留每组的一条记录及受保护的记录，删除其余副本和附件。'
          : '将清理已选的 ' + selected.size + ' 组。保留所选记录及受保护的记录，删除其余副本和附件。'}</p>
        <div className="button-row">
          <button type="button" className="button quiet" disabled={pending} onClick={() => setConfirm('')}>取消</button>
          <button type="button" className="button danger" disabled={pending} onClick={remove}>确认清理</button>
        </div>
      </div>}
    </div>
    {done && !confirm && state.groupCount > 0 && <footer className="detail-actions dedup-history-actions">
      <button type="button" className="button neutral" disabled={!selected.size || pending} onClick={() => setConfirm('selected')}>清理所选{selected.size ? '（' + selected.size + ' 组）' : ''}</button>
      <button type="button" className="button danger-quiet" disabled={!state.removableCount || pending} onClick={() => setConfirm('all')}>一键清理</button>
    </footer>}
  </Dialog>;
}
