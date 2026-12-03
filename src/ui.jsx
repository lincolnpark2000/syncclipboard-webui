import { useEffect, useRef, useState } from 'react';
import {
  ArrowClockwise, ArrowRight, ClipboardText, CloudSlash, Eye, EyeSlash, Globe, Key,
  User, WarningCircle, X,
} from '@phosphor-icons/react';
import { api, json } from './api.js';

export function Brand({ subtitle = '剪贴板管理' }) {
  return <div className="brand">
    <img src="/icons/icon-192.png?v=3" alt="" width="40" height="40" />
    <div><strong>SyncClipboard</strong>{subtitle && <span>{subtitle}</span>}</div>
  </div>;
}

export function IconButton({ icon: Icon, label, className = '', size = 19, weight = 'regular', caption, ...props }) {
  return <button type="button" className={'icon-button ' + className} title={label} aria-label={label} {...props}>
    <Icon size={size} weight={weight} aria-hidden="true" />
    {caption && <span className="icon-caption" aria-hidden="true">{caption}</span>}
  </button>;
}

export function Notice({ children }) {
  return <div className="notice" role="alert"><WarningCircle size={20} /><span>{children}</span></div>;
}

export function Empty({ offline = false, title, children, action }) {
  const Symbol = offline ? CloudSlash : ClipboardText;
  return <section className="empty">
    <div className="empty-icon"><Symbol size={31} weight="duotone" /></div>
    <h2>{title}</h2>
    <p>{children}</p>
    {action}
  </section>;
}

export function Dialog({ title, children, onClose, busy = false, panelClass = '', dialogRef, tools, ...interactions }) {
  const localRef = useRef(null);
  const ref = dialogRef ?? localRef;
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className={'dialog ' + panelClass} aria-label={title} {...interactions} onCancel={(event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!busy) onClose();
  }} onClick={(event) => {
    if (event.target === ref.current && !busy) onClose();
  }}>
    <section className="dialog-inner">
      <header className="dialog-heading">
        <h2>{title}</h2>
        <div className="dialog-heading-tools">
          {tools}
          <IconButton icon={X} label="关闭" onClick={onClose} disabled={busy} />
        </div>
      </header>
      {children}
    </section>
  </dialog>;
}

export function Login({ config, onSignIn, sessionEnded }) {
  const [server, setServer] = useState(() => {
    let previous;
    try {
      previous = localStorage.getItem('syncclip.last-server');
    } catch { /* Storage can be disabled by the browser. */ }
    if (previous && previous.replace(/\/+$/, '') !== window.location.origin
      && (!config.servers.length || config.servers.includes(previous))) return previous;
    return config.defaultServer || config.servers[0] || '';
  });
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const result = await api('/api/session', json('POST', {
        server, username: form.get('username'), password: form.get('password'),
        remember: form.has('remember'),
      }));
      try {
        localStorage.setItem('syncclip.last-server', result.session.server);
      } catch { /* Login still works without storage. */ }
      onSignIn(result.session);
    } catch (issue) {
      setError(issue.message);
    } finally {
      setBusy(false);
    }
  }
  return <main className="login-shell">
    <div className="login-panel">
      <div className="login-brand"><Brand subtitle="Web 管理台" /></div>
      <h1>连接剪贴板服务器</h1>
      <p className="login-intro">使用 SyncClipboard 账号查看和管理同步历史。</p>
      <form onSubmit={submit}>
        <label htmlFor="server">SyncClipboard 服务端地址</label>
        <div className="input-with-icon">
          <Globe size={19} />
          <input id="server" name="server" list={config.servers.length ? 'servers' : undefined} type="text" required value={server}
            onChange={(event) => setServer(event.target.value)} spellCheck="false" autoCapitalize="none" autoComplete="url"
            inputMode="url" placeholder="https://clipboard.example.com" maxLength={512} />
          {config.servers.length > 0 &&
            <datalist id="servers">{config.servers.map((address) => <option key={address} value={address} />)}</datalist>}
        </div>
        <label htmlFor="username">账号</label>
        <div className="input-with-icon">
          <User size={19} />
          <input id="username" name="username" required placeholder="SyncClipboard 用户名" autoComplete="username" autoCapitalize="none" />
        </div>
        <label htmlFor="password">密码</label>
        <div className="input-with-icon">
          <Key size={19} />
          <input id="password" name="password" type={showPassword ? 'text' : 'password'} required placeholder="SyncClipboard 密码" autoComplete="current-password" />
          <IconButton icon={showPassword ? EyeSlash : Eye} label={showPassword ? '隐藏密码' : '显示密码'} onClick={() => setShowPassword(!showPassword)} size={18} />
        </div>
        <label className="remember"><input name="remember" type="checkbox" defaultChecked /> 保持登录</label>
        {error && <Notice>{error}</Notice>}
        {!error && sessionEnded && <Notice>会话已结束，请重新连接。</Notice>}
        <button className="button primary connect" disabled={busy}>
          {busy ? <ArrowClockwise className="spin" size={18} /> : <ArrowRight size={18} />}
          {busy ? '正在连接…' : '连接服务器'}
        </button>
      </form>
    </div>
  </main>;
}
