import { useEffect, useRef, useState } from 'react';
import {
  ArrowClockwise, ArrowDown, CaretDown, CheckCircle, ClockCounterClockwise, CloudCheck,
  CloudSlash, Database, DeviceMobile, FunnelSimple, GearSix, Globe, MagnifyingGlass, Plus,
  SignOut, Star, Tag, Trash, User, X,
} from '@phosphor-icons/react';
import { api, copyText, json, recordKey, recordUrl } from './api.js';
import { useHistory } from './history.js';
import { Composer, dayLabel, Detail, displaySize, kinds, RecordCard, recordDate } from './records.jsx';
import { Brand, Empty, IconButton, Login, Notice } from './ui.jsx';

const views = {
  history: { label: '剪贴板历史', short: '历史', icon: ClockCounterClockwise },
  stars: { label: '收藏', short: '收藏', icon: Star },
  trash: { label: '已删除', short: '已删除', icon: Trash },
  settings: { label: '连接设置', short: '设置', icon: GearSix },
};

function MenuItem({ item, active, onChoose, compact }) {
  const { label, short, icon: Icon } = views[item];
  return <button type="button" className={'nav-item' + (active ? ' active' : '')} onClick={() => onChoose(item)}
    aria-current={active ? 'page' : undefined}>
    <Icon size={compact ? 21 : 20} weight={active ? 'fill' : 'regular'} />
    <span>{compact ? short : label}</span>
  </button>;
}

function Navigation({ view, onChoose, session, online }) {
  const hostname = new URL(session.server).hostname;
  return <>
    <aside className="sidebar">
      <Brand />
      <nav aria-label="剪贴板管理" className="side-nav">
        {Object.keys(views).map((item) => <MenuItem key={item} {...{ item, onChoose }} active={item === view} />)}
      </nav>
      <button type="button" className="server-link" onClick={() => onChoose('settings')}>
        <span className={'server-light' + (online ? '' : ' disconnected')} />
        <span><strong>{online ? '服务器已连接' : '连接不可用'}</strong><small>{hostname}</small></span>
        <GearSix size={17} />
      </button>
    </aside>
    <nav className="bottom-nav" aria-label="移动端导航">
      {Object.keys(views).map((item) => <MenuItem key={item} {...{ item, onChoose }} compact active={item === view} />)}
    </nav>
  </>;
}

function Topbar({ view, onCompose, onRefresh, busy, online }) {
  const { label, icon: ViewIcon } = views[view];
  return <header className="topbar">
    <div className="topbar-inner">
      <div className="mobile-brand"><Brand subtitle={null} /></div>
      <div className="topbar-title"><ViewIcon size={19} /><span>{label}</span></div>
      <div className="topbar-actions">
        {view !== 'settings' && <IconButton icon={ArrowClockwise} className={busy ? 'refresh spinning' : 'refresh'}
          label="刷新历史" onClick={onRefresh} disabled={busy} />}
        <button className="button primary compose-button" onClick={onCompose} disabled={!online}><Plus size={20} weight="bold" /><span>发送剪贴板</span></button>
      </div>
    </div>
  </header>;
}

function Summary({ stats, onChoose }) {
  const number = (value) => value == null ? '—' : value.toLocaleString('zh-CN');
  const tiles = [
    { label: '历史记录', value: number(stats?.active), icon: ClockCounterClockwise, color: 'violet', view: 'history' },
    { label: '已收藏', value: number(stats?.starred), icon: Star, color: 'gold', view: 'stars' },
    { label: '附件空间', value: stats?.sizeMB == null ? '—' : displaySize(Math.round(stats.sizeMB * 1024 ** 2)),
      icon: Database, color: 'blue', view: 'settings' },
  ];
  return <div className="summary">
    {tiles.map(({ label, value, icon: Icon, color, view }) => <button type="button" className={'summary-card kind-' + color}
      onClick={() => onChoose(view)} key={label}>
      <span className="summary-icon"><Icon size={23} weight="duotone" /></span>
      <span className="summary-text"><span>{label}</span><strong>{value}</strong></span>
    </button>)}
  </div>;
}

function Filters({ type, onType, search, onSearch, sort, onSort, tag, onTag, tagsEnabled }) {
  const searchInput = useRef(null);
  const [advanced, setAdvanced] = useState(false);
  useEffect(() => {
    function shortcut(event) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        searchInput.current?.focus();
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);

  return <section className="filters" aria-label="搜索与筛选">
    <div className="filter-main">
      <div className="segmented types" role="group" aria-label="筛选类型">
        {['', 'Text', 'Image', 'File'].map((value) => {
          const Icon = value ? kinds[value].icon : FunnelSimple;
          return <button type="button" className={type === value ? 'selected' : ''} aria-pressed={type === value}
            onClick={() => onType(value)} key={value}><Icon size={16} />{value ? kinds[value].label : '全部'}</button>;
        })}
      </div>
      <div className="search-controls">
        <div className="input-with-icon search-field">
          <MagnifyingGlass size={18} />
          <input ref={searchInput} aria-label="搜索记录" placeholder="搜索文本、文件名…" maxLength={300} value={search}
            onChange={(event) => onSearch(event.target.value)} type="search" />
          {search && <IconButton icon={X} size={16} label="清空搜索" onClick={() => { onSearch(''); searchInput.current?.focus(); }} />}
        </div>
        <IconButton icon={FunnelSimple} label={advanced ? '隐藏筛选选项' : '显示筛选选项'}
          className={'mobile-filters' + (tag || sort !== 'created' ? ' has-filter' : '')}
          aria-expanded={advanced} aria-controls="advanced-filters" onClick={() => setAdvanced(!advanced)} />
      </div>
    </div>
    <div id="advanced-filters" className={'filter-secondary' + (advanced ? ' is-expanded' : '')}>
      {tagsEnabled && <div className="input-with-icon tag-field">
        <Tag size={15} />
        <input aria-label="按标签筛选" placeholder="标签" maxLength={64} value={tag}
          onChange={(event) => onTag(event.target.value)} />
        {tag && <IconButton icon={X} size={15} label="清除标签筛选" onClick={() => onTag('')} />}
      </div>}
      <label className="select-field">
        <span className="sr-only">排序方式</span>
        <select value={sort} onChange={(event) => onSort(event.target.value)}>
          <option value="created">最新创建</option><option value="accessed">最近使用</option>
        </select>
        <CaretDown size={14} />
      </label>
    </div>
  </section>;
}

function groupRecords(records, sort) {
  const days = new Map();
  for (const record of records) {
    const date = recordDate(record, sort);
    const day = date?.toDateString() ?? '';
    if (!days.has(day)) days.set(day, { date, records: [] });
    days.get(day).records.push(record);
  }
  return [...days.values()];
}

function Timeline({ history, view, sort, search, type, tag, onOpen, onStar, onCopy, busy }) {
  const { records, more, busy: loading, error, page } = history;
  if (loading && page === 0) {
    return <div role="status" className="timeline-loading">
      <span className="sr-only">正在读取历史…</span>
      <div className="record-grid skeletons" aria-hidden="true">{[0, 1, 2].map((key) => <div key={key}><i /><i /><i /></div>)}</div>
    </div>;
  }
  if (error && !records.length) {
    return <Empty offline title="历史记录加载失败" action={<button className="button neutral" onClick={history.refresh}><ArrowClockwise size={16} />重试</button>}>
      {error}
    </Empty>;
  }
  if (!records.length && !more) {
    const filtered = search || type || tag;
    return <Empty title={filtered ? '没有符合条件的记录' : view === 'stars' ? '还没有收藏' : view === 'trash' ? '没有已删除的记录' : '还没有剪贴板记录'}>
      {filtered ? '试试其他关键词或筛选条件。' : view === 'stars' ? '点击记录上的星标即可收藏。'
        : view === 'trash' ? '支持保留删除标记的服务器会在此显示记录。' : '从已同步的设备复制内容，或在这里发送一条新记录。'}
    </Empty>;
  }
  return <div className="timeline">
    {groupRecords(records, sort).map(({ date, records: items }) => <section key={date?.toDateString() ?? 'unknown'} className="day">
      <header className="day-heading"><h2>{dayLabel(date)}</h2><span>{items.length} 条</span></header>
      <div className="record-grid">
        {items.map((record) => <RecordCard key={recordKey(record)} {...{ record, sort, onOpen, onStar, onCopy }}
          busy={busy?.has(recordKey(record))} />)}
      </div>
    </section>)}
    {error && <Notice>{error}</Notice>}
    {more && <div className="load-more">
      {!records.length && !loading && <p className="muted">已读取的页面没有符合条件的记录。</p>}
      <button className="button neutral" disabled={loading} onClick={history.loadMore}>
        {loading ? <ArrowClockwise size={16} className="spin" /> : <ArrowDown size={16} />}{loading ? '加载中…' : error ? '重试加载' : '加载更多'}
      </button>
    </div>}
  </div>;
}

function Settings({ session, stats, config, online, onSignOut, install, installed }) {
  return <div className="settings-grid">
    <section className="settings-card">
      <div className="settings-heading"><span className="summary-icon kind-violet"><Globe size={23} weight="duotone" /></span><h2>SyncClipboard 服务器</h2></div>
      <dl>
        <div><dt>地址</dt><dd>{session.server}</dd></div>
        <div><dt>账号</dt><dd><User size={17} />{session.username}</dd></div>
        <div><dt>连接状态</dt><dd className={online ? 'text-green' : 'text-danger'}>{online ? <CloudCheck size={19} /> : <CloudSlash size={19} />}{online ? '已连接' : '暂不可用'}</dd></div>
        <div><dt>服务端版本</dt><dd>{session.capabilities.version || '未提供'}</dd></div>
        <div><dt>附件空间</dt><dd>{stats?.sizeMB == null ? '未提供' : displaySize(Math.round(stats.sizeMB * 1024 ** 2))}</dd></div>
        <div><dt>WebUI 单文件上限</dt><dd>{config.uploadMB} MB</dd></div>
      </dl>
      <div className="settings-actions"><button className="button neutral" onClick={onSignOut}><SignOut size={18} />退出连接</button></div>
    </section>
    <section className="settings-card">
      <div className="settings-heading"><span className="summary-icon kind-blue"><DeviceMobile size={23} weight="duotone" /></span><h2>安装到主屏幕</h2></div>
      {installed ? <p className="muted">已在独立窗口运行。</p> : !window.isSecureContext
        ? <p className="muted">请通过 HTTPS 打开 WebUI，即可在支持的浏览器中安装。</p> : <>
          <p className="muted">iPhone 在 Safari 的分享菜单选择「添加到主屏幕」。Android 在 Chrome 菜单选择「安装应用」或「添加到主屏幕」。</p>
          {install && <button className="button primary" onClick={install}><DeviceMobile size={18} />安装应用</button>}
        </>}
    </section>
  </div>;
}

function useInstall() {
  const [prompt, setPrompt] = useState(null);
  const [installed, setInstalled] = useState(() => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true);
  useEffect(() => {
    const available = (event) => { event.preventDefault(); setPrompt(event); };
    const complete = () => { setPrompt(null); setInstalled(true); };
    window.addEventListener('beforeinstallprompt', available);
    window.addEventListener('appinstalled', complete);
    return () => {
      window.removeEventListener('beforeinstallprompt', available);
      window.removeEventListener('appinstalled', complete);
    };
  }, []);
  return {
    installed,
    install: prompt && (async () => {
      try {
        await prompt.prompt();
      } finally {
        setPrompt(null);
      }
    }),
  };
}

function useDebounce(input) {
  const [value, setValue] = useState(input);
  useEffect(() => {
    const task = setTimeout(() => setValue(input), 250);
    return () => clearTimeout(task);
  }, [input]);
  return value;
}

function Workspace({ session, config, onSignOut }) {
  const [view, setView] = useState('history');
  const [type, setType] = useState('');
  const [search, setSearch] = useState('');
  const [tag, setTag] = useState('');
  const [sort, setSort] = useState('created');
  const [stats, setStats] = useState(null);
  const [detail, setDetail] = useState(null);
  const [compose, setCompose] = useState(false);
  const [pending, setPending] = useState(new Set());
  const [toast, setToast] = useState(null);
  const [browserOnline, setBrowserOnline] = useState(navigator.onLine);
  const [serverOnline, setServerOnline] = useState(true);
  const debounceSearch = useDebounce(search.trim());
  const debounceTag = useDebounce(tag.trim());
  const install = useInstall();
  const history = useHistory({ view, type, search: debounceSearch, sort, tag: debounceTag });
  const online = browserOnline && serverOnline;
  const toastTimer = useRef(null);
  const statsRequest = useRef(null);

  function refreshStats() {
    statsRequest.current?.abort();
    const task = new AbortController();
    statsRequest.current = task;
    api('/api/statistics', { signal: task.signal }).then((result) => {
      setStats(result);
      setServerOnline(true);
    }).catch((error) => {
      if (!task.signal.aborted && (!error.status || error.status >= 500)) setServerOnline(false);
    });
  }

  useEffect(() => {
    if (history.connection !== null) setServerOnline(history.connection);
  }, [history.connection]);

  useEffect(() => {
    refreshStats();
    const connection = () => setBrowserOnline(navigator.onLine);
    window.addEventListener('online', connection);
    window.addEventListener('offline', connection);
    return () => {
      window.removeEventListener('online', connection);
      window.removeEventListener('offline', connection);
      clearTimeout(toastTimer.current);
      statsRequest.current?.abort();
    };
  }, []);

  function notify(text, danger = false) {
    setToast({ text, danger });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3600);
  }

  function selectView(item) {
    setView(item);
    setType('');
    setSearch('');
    setTag('');
    window.scrollTo({ top: 0 });
  }

  function refresh() {
    history.refresh();
    refreshStats();
  }

  async function update(record, changes) {
    const id = recordKey(record);
    setPending((current) => new Set(current).add(id));
    try {
      const updated = await api(recordUrl(record), json('PATCH', changes));
      history.replace(updated);
      if (updated.deleted !== record.deleted) {
        setDetail(null);
        notify(updated.deleted ? '记录已删除' : '记录已恢复');
        history.refresh();
      } else {
        setDetail((open) => open && recordKey(open) === id ? updated : open);
        notify('修改已保存');
        if ((debounceTag && changes.tags) || (debounceSearch && changes.title)) history.refresh();
      }
      refreshStats();
    } finally {
      setPending((current) => {
        const result = new Set(current);
        result.delete(id);
        return result;
      });
    }
  }

  function donePublishing() {
    setCompose(false);
    setDetail(null);
    notify('已发送到剪贴板');
    if (view === 'history') refresh();
    else {
      selectView('history');
      refreshStats();
    }
  }

  async function onPublish(record) {
    await api(recordUrl(record, 'publish'), { method: 'POST' });
    donePublishing();
  }

  function onCopy(record) {
    copyText(record).then(() => notify('文本已复制')).catch((error) => {
      notify(error.name === 'NotAllowedError' ? '浏览器未授权复制，可在详情中手动复制。' : (error.message || '复制失败'), true);
    });
  }

  return <div className="app">
    <Navigation {...{ view, session, online }} onChoose={selectView} />
    <div className="workspace">
      <Topbar {...{ view, online }} onCompose={() => setCompose(true)} onRefresh={refresh} busy={history.busy} />
      <main className="main-content" id="content">
        <header className="page-heading">
          <div><h1>{views[view].label}</h1>
            <p>{view === 'history' ? '浏览和管理来自已连接设备的剪贴板记录。' : view === 'stars' ? '快速找到常用的剪贴板内容。'
              : view === 'trash' ? '查看服务器保留的删除记录。' : '管理服务器连接和主屏幕应用。'}</p></div>
        </header>
        {!browserOnline && <Notice>网络已断开。重新联网后可刷新记录。</Notice>}
        {view === 'settings' ? <Settings {...{ session, stats, config, online, onSignOut }} {...install} /> : <>
          {view === 'history' && <Summary stats={stats} onChoose={selectView} />}
          <Filters {...{ type, search, sort, tag }} tagsEnabled={session.capabilities.tags}
            onType={setType} onSearch={setSearch} onSort={setSort} onTag={setTag} />
          <Timeline {...{ history, view, sort, search, type, tag, onCopy }} busy={pending} onOpen={setDetail}
            onStar={(record) => update(record, { starred: !record.starred }).catch((error) => notify(error.message, true))} />
        </>}
      </main>
    </div>
    {detail && <Detail key={recordKey(detail)} record={detail} capabilities={session.capabilities} onClose={() => setDetail(null)}
      onUpdate={update} onCopy={onCopy} onNotify={notify} onPublish={onPublish} />}
    {compose && <Composer uploadMB={config.uploadMB} onClose={() => setCompose(false)} onDone={donePublishing} />}
    {toast && <div className={'toast' + (toast.danger ? ' toast-danger' : '')} role="status">
      {toast.danger ? <X size={20} /> : <CheckCircle size={20} weight="fill" />}{toast.text}
    </div>}
  </div>;
}

export function App() {
  const [session, setSession] = useState(null);
  const [config, setConfig] = useState(null);
  const [issue, setIssue] = useState('');
  const [expired, setExpired] = useState(false);

  function load() {
    setIssue('');
    Promise.all([api('/api/config'), api('/api/session')])
      .then(([settings, auth]) => { setSession(auth.session); setConfig(settings); })
      .catch((error) => setIssue(error.message));
  }

  useEffect(() => {
    load();
    const logout = () => { setSession(null); setExpired(true); };
    window.addEventListener('clipboard:session-expired', logout);
    return () => window.removeEventListener('clipboard:session-expired', logout);
  }, []);

  async function signOut() {
    try {
      await api('/api/session', { method: 'DELETE' });
      setSession(null);
      setExpired(false);
    } catch (error) {
      setIssue(error.message);
    }
  }

  if (issue) return <main className="login-shell"><Empty title="WebUI 连接失败" offline
    action={<button className="button neutral" onClick={load}>重试</button>}>{issue}</Empty></main>;
  if (!config) return <div className="login-shell" role="status"><ArrowClockwise size={24} className="spin" /><span className="sr-only">正在连接</span></div>;
  if (!session) return <Login config={config} sessionEnded={expired} onSignIn={(connected) => { setSession(connected); setExpired(false); }} />;
  return <Workspace session={session} config={config} onSignOut={signOut} />;
}
