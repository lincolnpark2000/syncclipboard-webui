import { useEffect, useRef, useState } from 'react';
import { Images } from '@phosphor-icons/react';
import { api, json } from './api.js';
import { HistoryDedupDialog } from './history-dedup.jsx';
import { Dialog, Notice } from './ui.jsx';

export function ImageDedupSettings({ onCleanup }) {
  const [state, setState] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [history, setHistory] = useState(false);
  const change = useRef(0);
  useEffect(() => {
    const task = new AbortController();
    async function refresh() {
      const revision = change.current;
      try {
        const result = await api('/api/image-dedup', { signal: task.signal });
        if (revision !== change.current || task.signal.aborted) return;
        setState(result);
        setLoadError('');
      } catch (error) {
        if (revision === change.current && !task.signal.aborted) setLoadError(error.message);
      }
    }
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => {
      task.abort();
      clearInterval(timer);
    };
  }, []);

  async function save(mode) {
    change.current++;
    setBusy(true);
    setSaveError('');
    try {
      const result = await api('/api/image-dedup', json('PUT', { mode, confirm: mode === 'clean' }));
      change.current++;
      setState(result);
      setLoadError('');
    } catch (error) {
      setSaveError(error.message);
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  }

  return <section className="settings-card dedup-settings">
    <div className="settings-heading"><span className="setting-icon kind-mint"><Images size={20} weight="duotone" /></span><h2>去重</h2></div>
    <button type="button" className="dedup-switch-row" role="switch" aria-checked={state?.mode === 'clean'}
      disabled={!state || busy} onClick={() => state.mode === 'clean' ? save('off') : setConfirm(true)}>
      <span>自动清理</span><span className="dedup-switch-track" aria-hidden="true" />
    </button>
    <p className="muted layout-description">自动清理 {state?.windowSeconds ?? 10} 秒内上传的同画面 PNG。</p>
    {state?.mode === 'clean' && <p className="muted dedup-status" role="status">
      本次运行已清理 {state.removed} 条{state.checked ? ' · 最近检查 ' + new Date(state.checked).toLocaleTimeString('zh-CN') : ''}
    </p>}
    <button type="button" className="button neutral" onClick={() => setHistory(true)}>手动去重</button>
    {(saveError || loadError || state?.error) && <Notice>{saveError || loadError || state.error}</Notice>}
    {confirm && <Dialog title="启用自动清理" busy={busy} onClose={() => setConfirm(false)}>
      <div className="detail-content">
        <div className="confirm">
          <p>启用后，符合条件的新 PNG 副本及其附件会从服务器删除。当前剪贴板、收藏、置顶、已分享及带标题或标签的记录会保留。</p>
          <div className="button-row">
            <button type="button" className="button quiet" disabled={busy} autoFocus onClick={() => setConfirm(false)}>取消</button>
            <button type="button" className="button danger" disabled={busy} onClick={() => save('clean')}>{busy ? '正在启用…' : '启用自动清理'}</button>
          </div>
        </div>
      </div>
    </Dialog>}
    {history && <HistoryDedupDialog onClose={() => setHistory(false)} onCleanup={onCleanup} />}
  </section>;
}
