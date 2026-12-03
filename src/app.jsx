import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  ArrowClockwise, ArrowDown, ArrowsOut, CaretDown, Cards, CheckCircle, ClipboardText, CloudCheck,
  CloudSlash, Database, DeviceMobile, FunnelSimple, GearSix, Globe, ListDashes, MagnifyingGlass, Monitor, Moon,
  Palette, PaperPlaneTilt, Plus, Rows, SignOut, SquaresFour, Star, Sun, Tag, X,
} from '@phosphor-icons/react';
import { api, copyImage, copyText, json, recordKey, recordUrl, writeClipboardText } from './api.js';
import { attachmentFormat } from './attachment-preview.jsx';
import { useHistory } from './history.js';
import { imageSources } from './image-source.js';
import { Masonry } from './masonry.jsx';
import {
  canPreviewRecord, Composer, dayLabel, Detail, displaySize, kinds, RecordCard, RecordOptions, recordDate, ShareAttachment,
} from './records.jsx';
import { Brand, Dialog, Empty, IconButton, Login, Notice } from './ui.jsx';
import { createThumbnailQueue } from './thumbnails.jsx';
import { createThumbnailCache } from './thumbnail-cache.js';

const views = {
  history: { label: '剪贴板历史', short: '历史', icon: ClipboardText },
  stars: { label: '收藏', short: '收藏', icon: Star },
  search: { label: '搜索', short: '搜索', icon: MagnifyingGlass },
  settings: { label: '设置', short: '设置', icon: GearSix },
};

function MenuItem({ item, active, onChoose, compact, standalone }) {
  const { label, short, icon: Icon } = views[item];
  return <button type="button" className={'nav-item' + (standalone ? ' dock-search' : '') + (active ? ' active' : '')}
    onClick={() => onChoose(item)}
    aria-current={active ? 'page' : undefined}>
    <Icon size={compact ? 24 : 20} weight={active && item !== 'search' ? 'fill' : 'bold'} aria-hidden="true" />
    <span>{compact ? short : label}</span>
  </button>;
}

function MobileNavigation({ view, onChoose, onFilter, filterOpen, filtered, onCompose, online }) {
  return (
    <nav className="bottom-nav" aria-label="移动端导航">
      <div className="dock-tabs">
        {['history', 'stars'].map((item) =>
          <MenuItem key={item} {...{ item, onChoose }} compact active={item === view} />)}
        <button type="button" className={'nav-item' + (filtered ? ' active' : '')} onClick={onFilter}
          aria-haspopup="dialog" aria-expanded={filterOpen}>
          <FunnelSimple size={24} weight={filtered ? 'fill' : 'bold'} aria-hidden="true" /><span>筛选</span>
        </button>
        <button type="button" className="nav-item dock-compose" onClick={onCompose} disabled={!online} aria-label="发送剪贴板">
          <PaperPlaneTilt size={24} weight="bold" aria-hidden="true" /><span>发送</span>
        </button>
      </div>
      <MenuItem item="search" active={view === 'search'} onChoose={onChoose} compact standalone />
    </nav>
  );
}

function Topbar({ view, onChoose, onCompose, onFilter, filterOpen, filtered, onRefresh, busy, online }) {
  const { label, icon: ViewIcon } = views[view];
  return <header className="topbar">
    <div className="topbar-inner">
      <div className="desktop-brand"><Brand subtitle={null} /></div>
      <div className="topbar-title"><span className="header-icon"><ViewIcon size={19} weight="duotone" /></span><h1>{label}</h1></div>
      <nav className="desktop-nav" aria-label="桌面导航">
        {Object.keys(views).map((item) => <MenuItem key={item} {...{ item, onChoose }} compact active={item === view} />)}
      </nav>
      <div className="topbar-actions">
        {['history', 'stars'].includes(view) && <IconButton icon={ArrowClockwise} className={busy ? 'refresh spinning' : 'refresh'}
          label="刷新历史" onClick={onRefresh} disabled={busy} />}
        {view !== 'settings' && <button type="button" className={'button neutral desktop-filter' + (filtered ? ' active' : '')}
          onClick={onFilter} aria-haspopup="dialog" aria-expanded={filterOpen}>
          <FunnelSimple size={17} weight={filtered ? 'fill' : 'bold'} aria-hidden="true" />筛选
        </button>}
        <button className="button primary compose-button" aria-label="发送剪贴板" onClick={onCompose} disabled={!online}>
          <Plus size={18} weight="bold" /><span aria-hidden="true">发送</span>
        </button>
        <IconButton icon={GearSix} className={'mobile-settings' + (view === 'settings' ? ' active' : '')}
          label="设置" aria-current={view === 'settings' ? 'page' : undefined} onClick={() => onChoose('settings')} />
      </div>
    </div>
  </header>;
}

function SearchField({ search, onSearch, inputRef }) {
  return <div className="input-with-icon search-field">
    <MagnifyingGlass size={21} />
    <input ref={inputRef} aria-label="搜索记录" placeholder="搜索文本、文件名、标题…" maxLength={300} value={search}
      onChange={(event) => onSearch(event.target.value)} onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
      }} type="search" autoFocus />
    {search && <IconButton icon={X} size={18} label="清空搜索" onClick={() => { onSearch(''); inputRef.current?.focus(); }} />}
  </div>;
}

const defaultFilters = { type: '', source: '', tag: '', sort: 'created' };

function Filters({ filters, position, onClose, onChange, onClear, active, tagsEnabled }) {
  return <Dialog title="筛选记录" panelClass="filter-dialog" onClose={onClose} style={position}>
    <div className="filter-form">
      <fieldset>
        <legend>记录类型</legend>
        <div className="segmented filter-choices">
          {['', 'Text', 'Image', 'File'].map((value) => {
            const Icon = value && kinds[value].icon;
            return <button type="button" key={value} className={filters.type === value ? 'selected' : ''}
              aria-pressed={filters.type === value} onClick={() => onChange('type', value)}>
              {Icon && <Icon size={16} aria-hidden="true" />}{value ? kinds[value].label : '全部'}
            </button>;
          })}
        </div>
      </fieldset>
      {filters.type !== 'Text' && <fieldset>
        <legend>图片来源</legend>
        <div className="segmented filter-choices">
          {[{ value: '', label: '不限' }, ...imageSources].map(({ value, label }) =>
            <button type="button" key={value} className={filters.source === value ? 'selected' : ''}
              aria-pressed={filters.source === value} onClick={() => onChange('source', value)}>{label}</button>)}
        </div>
        <p className="muted filter-hint">依据原文件名和已有标签识别。</p>
      </fieldset>}
      <div className="filter-fields">
        {tagsEnabled && <label>
          <span>标签</span>
          <span className="input-with-icon tag-field">
            <Tag size={16} aria-hidden="true" />
            <input placeholder="输入标签" maxLength={64} value={filters.tag} onChange={(event) => onChange('tag', event.target.value)} />
          </span>
        </label>}
        <label>
          <span>排序方式</span>
          <span className="select-field">
            <select value={filters.sort} onChange={(event) => onChange('sort', event.target.value)}>
              <option value="created">最新创建</option><option value="accessed">最近使用</option>
            </select>
            <CaretDown size={14} aria-hidden="true" />
          </span>
        </label>
      </div>
      {active && <div className="button-row">
        <button type="button" className="button quiet" onClick={onClear}>清除筛选</button>
      </div>}
    </div>
  </Dialog>;
}

function ActiveFilters({ type, source, tag, sort, onClear }) {
  const labels = [
    type && kinds[type].label,
    imageSources.find(({ value }) => value === source)?.label,
    tag.trim() && '标签 · ' + tag.trim(),
    sort === 'accessed' && '最近使用',
  ].filter(Boolean);
  return <div className="active-filters" role="group" aria-label="当前筛选">
    <div className="active-filter-values">
      {labels.map((label, index) => <span key={index}>{label}</span>)}
    </div>
    <button type="button" className="button quiet clear-filters" onClick={onClear}><X size={15} aria-hidden="true" />清除筛选</button>
  </div>;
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

function timelineGroups(records, sort) {
  const groups = groupRecords(records.filter((record) => !record.pinned), sort);
  const pinned = records.filter((record) => record.pinned);
  if (pinned.length) groups.unshift({ label: '置顶', records: pinned });
  return groups;
}

function HistoryTail({ history }) {
  const marker = useRef(null);
  const { busy, error, loadMore } = history;
  const canObserve = typeof IntersectionObserver === 'function';

  useEffect(() => {
    if (!canObserve || busy || error) return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      loadMore();
    }, { rootMargin: '0px 0px 280px 0px' });
    observer.observe(marker.current);
    return () => observer.disconnect();
  }, [busy, canObserve, error, loadMore]);

  return <div className="history-tail" ref={marker}>
    {busy && <p className="history-progress" role="status"><ArrowClockwise size={16} className="spin" />正在加载…</p>}
    {!busy && (error || !canObserve) && <div className="load-more">
      <button className="button neutral" onClick={loadMore}>
        {error ? <ArrowClockwise size={16} /> : <ArrowDown size={16} />}{error ? '重试加载' : '加载更多'}
      </button>
    </div>}
  </div>;
}

function Timeline({ history, groups, view, sort, filtered, onOpen, onCopy, onToggle, busy, layout, thumbnailQueue }) {
  const { records, more, busy: loading, error, page } = history;
  const waterfall = layout === 'waterfall';
  const grid = 'record-grid record-grid-' + layout + (waterfall ? ' record-grid-detailed' : '');
  if (loading && page === 0) {
    return <div role="status" className="timeline-loading">
      <span className="sr-only">正在读取历史…</span>
      <div className={grid + ' skeletons'} aria-hidden="true">{[0, 1, 2, 3].map((key) => <div key={key}><i /><i /><i /></div>)}</div>
    </div>;
  }
  if (error && !records.length) {
    return <Empty offline title="历史记录加载失败" action={<button className="button neutral" onClick={history.refresh}><ArrowClockwise size={16} />重试</button>}>
      {error}
    </Empty>;
  }
  if (!records.length && !more) {
    return <Empty title={filtered ? '没有找到记录' : view === 'stars' ? '还没有收藏' : '还没有剪贴板记录'}>
      {filtered ? '试试其他关键词或筛选条件。' : view === 'stars' ? '点击记录上的星标即可收藏。'
        : '从已连接的设备复制内容，或发送一条新记录。'}
    </Empty>;
  }
  function card(record) {
    const key = recordKey(record);
    return <RecordCard key={key} {...{ record, sort, onOpen, onCopy, onToggle, layout, thumbnailQueue }} busy={busy?.has(key)} />;
  }
  return <div className="timeline">
    {waterfall ? <Masonry className={grid}>
      {groups.flatMap((group) => group.records).map((record) => <div className="waterfall-item" key={recordKey(record)}>{card(record)}</div>)}
    </Masonry> : groups.map(({ label, date, records: items }) => <section key={label ?? date?.toDateString() ?? 'unknown'} className="day">
      <header className="day-heading"><h2>{label ?? dayLabel(date)}</h2></header>
      <div className={grid}>{items.map(card)}</div>
    </section>)}
    {error && <Notice>{error}</Notice>}
    {more && <HistoryTail history={history} />}
  </div>;
}

const themeOptions = [
  { value: 'system', label: '跟随系统', icon: Monitor },
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
];

const layoutOptions = [
  { value: 'compact', label: '紧凑', icon: ListDashes, description: '小缩略图和单行摘要，一屏浏览更多记录。' },
  { value: 'medium', label: '适中', icon: Rows, description: '左侧缩略图适度放大，右侧显示信息和快捷操作。' },
  { value: 'detailed', label: '详细', icon: Cards, description: '封面预览、多行文字和快捷操作。' },
  { value: 'waterfall', label: '瀑布流', icon: SquaresFour, description: '混排所有记录，卡片随内容调整高度，滚动继续加载。' },
];
const layoutStorageKey = 'syncclip.record-layout';
const widthStorageKey = 'syncclip.content-width';
const fullWidthStorageKey = 'syncclip.full-width';
const defaultContentWidth = 1440;
const minContentWidth = 320;
const maxContentWidth = 7680;

function readContentWidth() {
  try {
    const value = Number(localStorage.getItem(widthStorageKey));
    if (Number.isInteger(value) && value >= minContentWidth && value <= maxContentWidth) return value;
  } catch { /* Storage can be disabled by the browser. */ }
  return defaultContentWidth;
}

function Settings({ session, stats, config, online, onSignOut, install, installed, recordLayout, onRecordLayout,
  contentWidth, onContentWidth, fullWidth, onFullWidth }) {
  const [appearance, setAppearance] = useState(() => document.documentElement.dataset.appearance ?? 'system');
  const [widthInput, setWidthInput] = useState(() => String(contentWidth));
  const number = (value) => value == null ? '—' : value.toLocaleString('zh-CN');
  return <div className="settings-grid">
    <section className="settings-card">
      <div className="settings-heading"><span className="setting-icon kind-violet"><Palette size={20} weight="duotone" /></span><h2>外观</h2></div>
      <div className="segmented theme-options" role="group" aria-label="颜色模式">
        {themeOptions.map(({ value, label, icon: Icon }) => <button type="button" key={value}
          className={appearance === value ? 'selected' : ''} aria-pressed={appearance === value} onClick={() => {
            setAppearance(value);
            window.dispatchEvent(new CustomEvent('syncclip:appearance', { detail: value }));
          }}><Icon size={17} />{label}</button>)}
      </div>
      <form className="width-setting" onSubmit={(event) => {
        event.preventDefault();
        const width = widthInput === '' ? defaultContentWidth : Number(widthInput);
        onContentWidth(width);
        setWidthInput(String(width));
      }}>
        <label htmlFor="content-width">页面最大宽度</label>
        <div className="width-controls">
          <div className="input-with-icon width-field">
            <input id="content-width" aria-describedby="width-hint" type="number" min={minContentWidth} max={maxContentWidth}
              step="1" inputMode="numeric" value={widthInput} placeholder={String(defaultContentWidth)} onChange={(event) => setWidthInput(event.target.value)} />
            <span aria-hidden="true">px</span>
          </div>
          <button type="submit" className="button neutral" disabled={widthInput === String(contentWidth)}>保存</button>
          <button type="button" className={'button neutral width-full-toggle' + (fullWidth ? ' active' : '')}
            aria-pressed={fullWidth} onClick={() => onFullWidth(!fullWidth)}><ArrowsOut size={16} />全屏</button>
        </div>
        <p className="muted" id="width-hint">默认 1440 px，窗口更窄时自动适应。</p>
      </form>
    </section>
    <section className="settings-card settings-layout">
      <div className="settings-heading">
        <span className="setting-icon kind-blue"><Cards size={20} weight="duotone" /></span><h2>首页记录</h2>
      </div>
      <div className="segmented theme-options layout-options" role="group" aria-label="首页记录布局">
        {layoutOptions.map(({ value, label, icon: Icon }) => <button type="button" key={value}
          className={recordLayout === value ? 'selected' : ''} aria-pressed={recordLayout === value}
          onClick={() => onRecordLayout(value)}><Icon size={17} />{label}</button>)}
      </div>
      <p className="muted layout-description">{layoutOptions.find(({ value }) => value === recordLayout)?.description}</p>
    </section>
    <section className="settings-card settings-connection">
      <div className="settings-heading"><span className="setting-icon kind-violet"><Globe size={20} weight="duotone" /></span><h2>服务器连接</h2></div>
      <dl>
        <div><dt>地址</dt><dd>{session.server}</dd></div>
        <div><dt>账号</dt><dd>{session.username}</dd></div>
        <div><dt>连接状态</dt><dd className={online ? 'text-green' : 'text-danger'}>{online ? <CloudCheck size={17} /> : <CloudSlash size={17} />}{online ? '已连接' : '暂不可用'}</dd></div>
        <div><dt>版本</dt><dd>{session.capabilities.version || '未提供'}</dd></div>
      </dl>
      <button className="button neutral" onClick={onSignOut}><SignOut size={17} />退出连接</button>
    </section>
    <section className="settings-card">
      <div className="settings-heading"><span className="setting-icon kind-mint"><Database size={20} weight="duotone" /></span><h2>数据与存储</h2></div>
      <dl>
        <div><dt>历史记录</dt><dd>{number(stats?.active)}{stats?.active != null && ' 条'}</dd></div>
        <div><dt>收藏</dt><dd>{number(stats?.starred)}{stats?.starred != null && ' 条'}</dd></div>
        <div><dt>附件占用</dt><dd>{stats?.sizeMB == null ? '—' : displaySize(Math.round(stats.sizeMB * 1024 ** 2))}</dd></div>
        <div><dt>单文件上传上限</dt><dd>{config.uploadMB} MB</dd></div>
      </dl>
    </section>
    <section className="settings-card">
      <div className="settings-heading"><span className="setting-icon kind-blue"><DeviceMobile size={20} weight="duotone" /></span><h2>安装到主屏幕</h2></div>
      {installed ? <p className="muted">已在独立窗口运行。</p> : !window.isSecureContext
        ? <p className="muted">通过 HTTPS 打开 WebUI 后，可将它添加到主屏幕。</p> : <>
          <p className="muted">iPhone 在 Safari 的分享菜单选择「添加到主屏幕」。Android 在 Chrome 菜单选择「安装应用」。</p>
          {install && <button className="button primary" onClick={install}><DeviceMobile size={17} />安装应用</button>}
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

function Workspace({ session, config, onSignOut, thumbnailCache }) {
  const [view, setView] = useState('history');
  const thumbnailQueue = useMemo(() => createThumbnailQueue(thumbnailCache), [thumbnailCache]);
  const [recordLayout, setRecordLayout] = useState(() => {
    try {
      const saved = localStorage.getItem(layoutStorageKey);
      if (layoutOptions.some(({ value }) => value === saved)) return saved;
    } catch { /* Storage can be disabled by the browser. */ }
    return 'compact';
  });
  const [contentWidth, setContentWidth] = useState(readContentWidth);
  const [fullWidth, setFullWidth] = useState(() => {
    try { return localStorage.getItem(fullWidthStorageKey) === 'true'; }
    catch { return false; }
  });
  const [filters, setFilters] = useState(defaultFilters);
  const [filterPosition, setFilterPosition] = useState(null);
  const { type, source, tag, sort } = filters;
  const [search, setSearch] = useState('');
  const [stats, setStats] = useState(null);
  const [detail, setDetail] = useState(null);
  const [pendingPreview, setPendingPreview] = useState(null);
  const [compose, setCompose] = useState(false);
  const [pending, setPending] = useState(new Set());
  const [toast, setToast] = useState(null);
  const [shareLink, setShareLink] = useState(null);
  const [browserOnline, setBrowserOnline] = useState(navigator.onLine);
  const [serverOnline, setServerOnline] = useState(true);
  useEffect(() => () => thumbnailQueue.dispose(), [thumbnailQueue]);
  useEffect(() => { thumbnailQueue.setPaused(Boolean(detail || compose)); }, [thumbnailQueue, detail, compose]);
  const debounceSearch = useDebounce(search.trim());
  const debounceTag = useDebounce(tag.trim());
  const install = useInstall();
  const activeSearch = view === 'search' && search.trim() ? debounceSearch : '';
  const activeTag = tag.trim() ? debounceTag : '';
  const cardLayout = view === 'history' ? recordLayout : 'compact';
  const filtered = Boolean(type || source || activeTag);
  const hasFilter = Boolean(type || source || tag.trim() || sort !== 'created');
  const enabled = view !== 'settings' && (view !== 'search' || Boolean(activeSearch || filtered));
  const history = useHistory({ view, enabled, type, search: activeSearch, sort, tag: activeTag, source });
  const groups = useMemo(() => timelineGroups(history.records, sort), [history.records, sort]);
  const previewRecords = useMemo(() => groups.flatMap((group) => group.records).filter(canPreviewRecord), [groups]);
  const gallery = detail && ['detail', 'preview', 'play'].includes(detail.action) && canPreviewRecord(detail.record);
  const galleryKey = gallery ? recordKey(detail.record) : null;
  const previewIndex = galleryKey ? previewRecords.findIndex((record) => recordKey(record) === galleryKey) : -1;
  const online = browserOnline && serverOnline;
  const toastTimer = useRef(null);
  const statsRequest = useRef(null);
  const searchBox = useRef(null);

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

  useEffect(() => {
    if (view === 'settings') refreshStats();
  }, [view]);

  useEffect(() => {
    if (!pendingPreview) return;
    if (pendingPreview !== galleryKey) {
      setPendingPreview(null);
      return;
    }
    const next = previewIndex < 0 ? null : previewRecords[previewIndex + 1];
    if (next) {
      setDetail({ record: next, action: 'preview' });
      setPendingPreview(null);
    } else if (!history.busy) {
      setPendingPreview(null);
    }
  }, [pendingPreview, galleryKey, previewIndex, previewRecords, history.busy]);

  function notify(text, danger = false) {
    setToast({ text, danger });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3600);
  }

  function openRecord(record, action = 'detail') {
    // Mount the player before the card's click handler returns so play() can use the gesture.
    if (action === 'detail' && cardLayout === 'compact' && attachmentFormat(record)?.kind === 'video') {
      flushSync(() => setDetail({ record, action: 'play' }));
    } else setDetail({ record, action });
  }

  function stepPreview(direction) {
    if (previewIndex < 0) return;
    const next = previewRecords[previewIndex + direction];
    if (next) {
      setPendingPreview(null);
      setDetail({ record: next, action: 'preview' });
    } else if (direction > 0 && history.more && !pendingPreview) {
      setPendingPreview(galleryKey);
      if (!history.busy) history.loadMore();
    }
  }

  function chooseRecordLayout(value) {
    setRecordLayout(value);
    try { localStorage.setItem(layoutStorageKey, value); } catch { /* The current tab still applies the layout. */ }
  }

  function chooseFullWidth(value) {
    setFullWidth(value);
    try { localStorage.setItem(fullWidthStorageKey, String(value)); }
    catch { /* The current tab still applies the choice. */ }
  }

  function chooseContentWidth(value) {
    if (!Number.isInteger(value) || value < minContentWidth || value > maxContentWidth) return;
    setContentWidth(value);
    if (fullWidth) chooseFullWidth(false);
    try { localStorage.setItem(widthStorageKey, String(value)); }
    catch { /* The current tab still applies the width. */ }
  }

  const selectView = useCallback((item) => {
    if (item === view) {
      if (item === 'search') searchBox.current?.focus();
      else window.scrollTo({ top: 0 });
      return;
    }
    setView(item);
    setFilters((current) => ({ ...defaultFilters, sort: current.sort }));
    window.scrollTo({ top: 0 });
  }, [view]);

  function openFilters(event) {
    const anchor = event.currentTarget.getBoundingClientRect();
    setFilterPosition({
      '--filter-top': Math.round(anchor.bottom + 8) + 'px',
      '--filter-right': Math.max(12, Math.round(document.documentElement.clientWidth - anchor.right)) + 'px',
    });
    if (view === 'settings') selectView('history');
  }

  function changeFilter(field, value) {
    setFilters((current) => ({ ...current, [field]: value, ...(field === 'type' && value === 'Text' ? { source: '' } : {}) }));
    window.scrollTo({ top: 0 });
  }

  function clearFilters() {
    setFilters(defaultFilters);
    window.scrollTo({ top: 0 });
  }

  useEffect(() => {
    function shortcut(event) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        selectView('search');
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [selectView]);

  async function update(record, changes) {
    const id = recordKey(record);
    setPending((current) => new Set(current).add(id));
    try {
      const updated = await api(recordUrl(record), json('PATCH', changes));
      history.replace(updated);
      if (updated.deleted) {
        setDetail(null);
        notify('记录已删除');
        history.refresh();
      } else {
        setDetail((open) => open && recordKey(open.record) === id ? { ...open, record: updated } : open);
        if ('pinned' in changes) notify(updated.pinned ? '已置顶' : '已取消置顶');
        else if ('starred' in changes) notify(updated.starred ? '已收藏' : '已取消收藏');
        else notify('修改已保存');
        if (((activeTag || source) && changes.tags) || (activeSearch && changes.title)) history.refresh();
      }
    } finally {
      setPending((current) => {
        const result = new Set(current);
        result.delete(id);
        return result;
      });
    }
  }

  function toggleRecord(record, field) {
    update(record, { [field]: !record[field] }).catch((issue) => notify(issue.message || '修改失败', true));
  }

  function donePublishing() {
    setCompose(false);
    setDetail(null);
    notify('已发送到剪贴板');
    if (view === 'history') history.refresh();
    else selectView('history');
  }

  async function onPublish(record) {
    await api(recordUrl(record, 'publish'), { method: 'POST' });
    donePublishing();
  }

  async function copyLink(record) {
    const link = api(recordUrl(record, 'share'), { method: 'POST' })
      .then(({ url }) => new URL(url, window.location.origin).href);
    try {
      if (navigator.clipboard?.write && window.ClipboardItem) {
        const text = link.then((url) => new Blob([url], { type: 'text/plain' }));
        text.catch(() => {});
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text })]);
      } else {
        await writeClipboardText(await link);
      }
      notify('免登录下载链接已复制，7 天内有效');
    } catch {
      try {
        setShareLink({ url: await link, error: '' });
      } catch (error) {
        notify(error.message || '下载链接生成失败', true);
      }
    }
  }

  async function onCopy(record, report = notify) {
    if (record.type !== 'Text' && record.type !== 'Image') return copyLink(record);
    try {
      await (record.type === 'Image' ? copyImage(record) : copyText(record));
      report(record.type === 'Image' ? '图片已复制，可直接粘贴' : '文本已复制');
    } catch (error) {
      report(error.name === 'NotAllowedError' ? '浏览器未授权复制文本。' : (error.message || '复制失败'), true);
    }
  }

  const onCompose = () => setCompose(true);
  const navActions = { view, online, onCompose, onChoose: selectView, onFilter: openFilters,
    filterOpen: Boolean(filterPosition), filtered: hasFilter };
  return <div className="app" style={fullWidth ? undefined : { '--workspace-width': contentWidth + 'px' }}>
    <MobileNavigation {...navActions} />
    <div className="workspace">
      <Topbar {...navActions} onRefresh={history.refresh} busy={history.busy} />
      <main className="main-content" id="content">
        {!browserOnline && <Notice>网络已断开。重新联网后可刷新记录。</Notice>}
        {view === 'settings' ? <Settings {...{ session, stats, config, online, onSignOut, recordLayout, contentWidth, fullWidth }} {...install}
          onRecordLayout={chooseRecordLayout} onContentWidth={chooseContentWidth} onFullWidth={chooseFullWidth} /> : <>
          {view === 'search' && <SearchField search={search} onSearch={setSearch} inputRef={searchBox} />}
          {hasFilter && <ActiveFilters {...filters} onClear={clearFilters} />}
          {enabled && <Timeline {...{ history, groups, view, sort, onCopy, thumbnailQueue }} filtered={filtered || Boolean(activeSearch)} onToggle={toggleRecord}
            busy={pending} onOpen={openRecord} layout={cardLayout} />}
        </>}
      </main>
    </div>
    {filterPosition && <Filters filters={filters} position={filterPosition} tagsEnabled={session.capabilities.tags}
      onChange={changeFilter} onClear={clearFilters} active={hasFilter} onClose={() => setFilterPosition(null)} />}
    {detail?.action === 'options' && <RecordOptions key={recordKey(detail.record)} record={detail.record}
      capabilities={session.capabilities} onClose={() => setDetail(null)} onOpen={openRecord}
      onUpdate={update} onCopy={onCopy} onCopyLink={copyLink} />}
    {detail?.action === 'share' && <ShareAttachment key={recordKey(detail.record)} record={detail.record} onClose={() => setDetail(null)} />}
    {detail && !['options', 'share'].includes(detail.action) && <Detail key={gallery ? 'preview-gallery' : recordKey(detail.record) + '/' + detail.action}
      record={detail.record} initialAction={detail.action} capabilities={session.capabilities} cacheScope={session.thumbnailScope}
      onClose={() => setDetail(null)}
      navigation={previewIndex < 0 ? null : {
        position: previewIndex + 1, total: previewRecords.length, previous: previewIndex > 0,
        next: previewIndex + 1 < previewRecords.length || history.more, loading: pendingPreview === galleryKey,
        step: stepPreview, cancel: () => setPendingPreview(null),
      }}
      onUpdate={update} onCopy={onCopy} onCopyLink={copyLink} onPublish={onPublish} />}
    {compose && <Composer uploadMB={config.uploadMB} onClose={() => setCompose(false)} onDone={donePublishing} />}
    {shareLink && <Dialog title="免登录下载链接" onClose={() => setShareLink(null)} panelClass="record-menu">
      <div className="record-menu-content edit-form">
        <p className="muted">持有链接的人可在 7 天内下载附件。</p>
        <input aria-label="下载链接" value={shareLink.url} readOnly onFocus={(event) => event.target.select()} />
        {shareLink.error && <Notice>{shareLink.error}</Notice>}
        <div className="button-row">
          <button className="button primary" onClick={async () => {
            try {
              await writeClipboardText(shareLink.url);
              setShareLink(null);
              notify('免登录下载链接已复制，7 天内有效');
            } catch {
              setShareLink((current) => current && { ...current, error: '请选中上方链接并手动复制。' });
            }
          }}>复制链接</button>
        </div>
      </div>
    </Dialog>}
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
  const thumbnailScope = session?.thumbnailScope;
  const thumbnailCache = useMemo(() => thumbnailScope ? createThumbnailCache(thumbnailScope) : null, [thumbnailScope]);

  function load() {
    setIssue('');
    Promise.all([api('/api/config'), api('/api/session')])
      .then(([settings, auth]) => { setSession(auth.session); setConfig(settings); })
      .catch((error) => setIssue(error.message));
  }

  useEffect(load, []);

  useEffect(() => {
    const logout = () => {
      thumbnailCache?.clear();
      if (thumbnailScope) navigator.serviceWorker?.controller?.postMessage({ clearPlayback: thumbnailScope });
      setSession(null);
      setExpired(true);
    };
    window.addEventListener('clipboard:session-expired', logout);
    return () => window.removeEventListener('clipboard:session-expired', logout);
  }, [thumbnailCache, thumbnailScope]);

  async function signOut() {
    try {
      await api('/api/session', { method: 'DELETE' });
      thumbnailCache?.clear();
      if (thumbnailScope) navigator.serviceWorker?.controller?.postMessage({ clearPlayback: thumbnailScope });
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
  return <Workspace {...{ session, config, thumbnailCache }} onSignOut={signOut} />;
}
