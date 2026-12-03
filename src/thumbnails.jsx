import { useEffect, useRef, useState } from 'react';
import { File, Folder } from '@phosphor-icons/react';
import { loadThumbnail } from './thumbnail-data.js';

export function createThumbnailQueue(persistentCache) {
  const entries = new Map();
  const waiting = new Set();
  const cache = new Map();
  let observer;
  let timer;
  let active = 0;
  let slowUntil = 0;
  let paused = false;
  let listening = false;

  function slowConnection() {
    const connection = navigator.connection;
    return Date.now() < slowUntil || Boolean(connection && (connection.saveData
      || ['slow-2g', '2g', '3g'].includes(connection.effectiveType)
      || (connection.downlink > 0 && connection.downlink < 1.5)
      || connection.rtt > 500));
  }

  function wake() {
    clearTimeout(timer);
    if (paused || document.hidden || navigator.onLine === false || waiting.size === 0) return;
    const slow = slowConnection();
    if (active >= (slow ? 1 : 2)) return;
    const entry = waiting.values().next().value;
    const delay = (slow ? 800 : 110) - (performance.now() - entry.visibleSince);
    if (delay > 0) {
      timer = setTimeout(wake, delay);
      return;
    }
    waiting.delete(entry);
    run(entry, slow);
    wake();
  }

  function showThumbnail(entry, result) {
    if (cache.size >= 96) cache.delete(cache.keys().next().value);
    cache.set(entry.key, result);
    entry.show(result);
  }

  async function checkCache(entry) {
    const result = await persistentCache.get(entry.key);
    entry.cacheStatus = 'checked';
    if (entries.get(entry.element) !== entry) return;
    if (result) {
      entry.done = true;
      showThumbnail(entry, result);
    } else if (entry.visible) {
      waiting.add(entry);
      wake();
    }
  }

  async function run(entry, slow) {
    const controller = new AbortController();
    const start = performance.now();
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 8000);
    entry.task = controller;
    active++;
    try {
      const result = await entry.load(controller.signal, slow);
      if (!controller.signal.aborted && result) {
        showThumbnail(entry, result);
        persistentCache?.put(entry.key, result);
      }
    } catch {
      // The file icon remains visible when transfer or decoding is unavailable.
    } finally {
      clearTimeout(timeout);
      active--;
      entry.task = null;
      entry.done = !controller.signal.aborted || timedOut;
      if (entry.done && performance.now() - start > 1500) slowUntil = Date.now() + 30_000;
      if (entry.visible && !entry.done && entries.get(entry.element) === entry) waiting.add(entry);
      wake();
    }
  }

  function setVisible(entry, visible) {
    entry.visible = visible;
    if (entry.done) return;
    if (visible) {
      entry.visibleSince = performance.now();
      if (entry.cacheStatus === 'unchecked') {
        entry.cacheStatus = 'checking';
        checkCache(entry);
      } else if (entry.cacheStatus === 'checked' && !entry.task) {
        waiting.add(entry);
      }
    } else {
      waiting.delete(entry);
      entry.task?.abort();
    }
  }

  function begin() {
    if (listening) return;
    listening = true;
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    navigator.connection?.addEventListener?.('change', wake);
    if ('IntersectionObserver' in window) observer = new IntersectionObserver((changes) => {
      for (const change of changes) {
        const entry = entries.get(change.target);
        if (entry) setVisible(entry, change.isIntersecting);
      }
      wake();
    }, { rootMargin: '44px 0px' });
  }

  return {
    watch(element, key, load, show) {
      if (cache.has(key)) {
        show(cache.get(key));
        return () => {};
      }
      begin();
      const entry = { element, key, load, show, visible: false, done: false, task: null,
        cacheStatus: persistentCache ? 'unchecked' : 'checked' };
      entries.set(element, entry);
      if (observer) observer.observe(element);
      else { setVisible(entry, true); wake(); }
      return () => {
        observer?.unobserve(element);
        entries.delete(element);
        setVisible(entry, false);
        wake();
      };
    },
    setPaused(value) {
      paused = value;
      if (paused) {
        for (const entry of entries.values()) entry.task?.abort();
      }
      wake();
    },
    dispose() {
      clearTimeout(timer);
      observer?.disconnect();
      observer = undefined;
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      navigator.connection?.removeEventListener?.('change', wake);
      listening = false;
      for (const entry of entries.values()) entry.task?.abort();
      entries.clear();
      waiting.clear();
      cache.clear();
    },
  };
}

const supportedKinds = new Set(['image', 'video', 'pdf', 'docx', 'text', 'group-list']);

function previewDuration(seconds) {
  const value = Math.floor(seconds);
  const hours = Math.floor(value / 3600);
  const minutes = String(Math.floor(value / 60) % 60);
  const remaining = String(value % 60).padStart(2, '0');
  return hours ? hours + ':' + minutes.padStart(2, '0') + ':' + remaining : minutes + ':' + remaining;
}

export function RecordThumbnail({ record, kind, icon: Icon, queue, cover, badge, groupNames }) {
  const ref = useRef(null);
  const [preview, setPreview] = useState(null);
  const { hash, type, size, hasData } = record;
  useEffect(() => {
    if (!supportedKinds.has(kind) || !hasData) return;
    let imageUrl;
    const stop = queue.watch(ref.current, type + '/' + hash + '/' + kind,
      (signal, slow) => loadThumbnail({ hash, type, size }, kind, signal, slow),
      (result) => {
        if (result.image) imageUrl = URL.createObjectURL(result.image);
        setPreview(imageUrl ? { imageUrl, duration: result.duration } : result);
      });
    return () => {
      stop();
      if (imageUrl) URL.revokeObjectURL(imageUrl);
    };
  }, [queue, hash, type, size, kind, hasData]);

  const names = preview?.groupNames ?? groupNames;
  const extra = (preview?.groupCount ?? groupNames?.length ?? 0) - 3;
  const appearance = cover ? ' record-cover' + (kind === 'image' || kind === 'video' ? ' record-cover-media' : '') : '';
  return <span className={'record-visual' + appearance + (preview ? ' record-visual-ready' : '')} aria-hidden="true" ref={ref}>
    {preview?.imageUrl ? <img src={preview.imageUrl} alt="" decoding="async" />
      : names?.length ? <span className="record-group-sheet">
        {names.slice(0, 3).map((path, index) => {
          const EntryIcon = /[\\/]$/.test(path) ? Folder : File;
          return <span className="record-group-line" key={index}>
            <EntryIcon size={14} aria-hidden="true" /><span>{path.replace(/[\\/]+$/, '').split(/[\\/]/).pop()}</span>
          </span>;
        })}
        {extra > 0 && <span className="record-group-count">还有 {extra} 项</span>}
      </span>
        : preview?.text ? <span className="record-visual-text">{preview.text}</span>
        : <Icon size={cover ? 36 : 22} weight="duotone" />}
    {cover && badge && <span className="record-cover-badge">{badge}</span>}
    {cover && preview?.duration > 0 && <span className="record-cover-duration">{previewDuration(preview.duration)}</span>}
  </span>;
}
