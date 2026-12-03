import { useEffect, useState } from 'react';
import { File, Folder } from '@phosphor-icons/react';
import { AttachmentPreview } from './attachment-preview.jsx';
import { loadGroupContents } from './group-contents.js';

const pageSize = 100;

export function GroupPreview({ record, savedNames }) {
  const [entries, setEntries] = useState(null);
  const [error, setError] = useState('');
  const [limit, setLimit] = useState(pageSize);
  const [showSample, setShowSample] = useState(false);
  const { hash, size, hasData } = record;

  useEffect(() => {
    if (!hasData) return;
    const task = new AbortController();
    loadGroupContents({ type: 'Group', hash, size }, task.signal).then((contents) => {
      if (!task.signal.aborted) setEntries(contents);
    }).catch((issue) => {
      if (!task.signal.aborted) setError(issue.message || '当前无法读取压缩包目录。');
    });
    return () => task.abort();
  }, [hash, size, hasData]);

  const saved = savedNames.map((path) => ({ path, directory: /[\\/]$/.test(path) }));
  const displayed = entries ?? saved;
  return <section className="group-preview" aria-label="文件组内容">
    <header>
      <h4>{entries ? '压缩包内容' : '记录中的文件'}</h4>
      {displayed.length > 0 && <span>{displayed.length} 项</span>}
    </header>
    {hasData && !entries && !error && <p className="muted" role="status">正在读取压缩包目录…</p>}
    {error && <p className="muted" role="status">{error}</p>}
    {displayed.length === 0 && (entries || !hasData || error) && <p className="muted">没有可列出的条目。</p>}
    {displayed.length > 0 && <ul className="group-files">
      {displayed.slice(0, limit).map(({ path, directory }, index) => {
        const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/);
        const name = parts.pop() || path;
        const Icon = directory ? Folder : File;
        return <li key={index} title={path}>
          <Icon size={16} role="img" aria-label={directory ? '目录' : '文件'} />
          <div><span>{name}</span>{parts.length > 0 && <small>{parts.join('/')}/</small>}</div>
        </li>;
      })}
    </ul>}
    {displayed.length > limit && <button type="button" className="button neutral" onClick={() => setLimit(limit + pageSize)}>
      显示更多条目
    </button>}
    {hasData && <details className="group-sample" onToggle={(event) => setShowSample(event.currentTarget.open)}>
      <summary>预览组内第一份图片或文本</summary>
      {showSample && <AttachmentPreview record={record} startOpen />}
    </details>}
  </section>;
}
