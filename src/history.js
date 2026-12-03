import { useCallback, useEffect, useRef, useState } from 'react';
import { api, recordKey } from './api.js';
import { imageSource } from './image-source.js';

const fresh = { records: [], page: 0, more: true, error: '', busy: true, connection: null };

export function useHistory({ view, enabled, type, search, sort, tag, source }) {
  const params = new URLSearchParams();
  if (type) params.set('type', type);
  if (search) params.set('q', search);
  if (sort === 'accessed') params.set('sort', sort);
  if (tag) params.set('tag', tag);
  if (view === 'stars') params.set('starred', 'true');
  const query = params.toString();
  const key = view + '/' + source + '?' + query;

  const [snapshot, setSnapshot] = useState({ ...fresh, key: '' });
  const current = useRef(null);

  const load = useCallback(async (from, existing, scroll = false) => {
    current.current?.abort();
    const task = new AbortController();
    current.current = task;
    setSnapshot({ ...fresh, key, records: existing, page: from - 1 });
    try {
      let page = from;
      let result;
      let matches;
      // Deleted records and local source filtering can leave a server page empty.
      // Skip empty batches without blocking the interface on a very large history.
      do {
        result = await api('/api/history?' + query + '&page=' + page, { signal: task.signal });
        matches = result.records.filter((record) => !record.deleted && (!source || imageSource(record) === source));
        if (matches.length || !result.more || page >= from + 3) break;
        page++;
      } while (!task.signal.aborted);

      if (task.signal.aborted) return;
      setSnapshot((state) => {
        const visible = state.key === key ? state.records : existing;
        const records = new Map(visible.map((record) => [recordKey(record), record]));
        for (const record of matches) {
          if (!records.has(recordKey(record))) records.set(recordKey(record), record);
        }
        return { key, records: [...records.values()], page, more: result.more, error: '', busy: false, connection: true };
      });
      if (scroll) window.scrollTo({ top: 0 });
    } catch (error) {
      if (task.signal.aborted) return;
      const connection = !error.status || error.status >= 500 ? false : null;
      setSnapshot((state) => ({
        key, records: state.key === key ? state.records : existing,
        page: from - 1, more: true, error: error.message, busy: false, connection,
      }));
    } finally {
      if (current.current === task) current.current = null;
    }
  }, [key, query, source]);

  useEffect(() => {
    if (!enabled) return;
    load(1, []);
    return () => current.current?.abort();
  }, [enabled, load]);

  const displayed = snapshot.key === key ? snapshot : fresh;
  const loadMore = useCallback(() => {
    if (enabled && displayed.more && !displayed.busy && !current.current) {
      return load(displayed.page + 1, displayed.records);
    }
  }, [enabled, displayed, load]);

  return {
    ...displayed,
    refresh: () => load(1, [], true),
    loadMore,
    replace: (updated) => setSnapshot((value) => ({
      ...value,
      records: value.records.map((record) => recordKey(record) === recordKey(updated) ? updated : record)
        .filter((record) => !record.deleted && (view !== 'stars' || record.starred)
          && (!source || imageSource(record) === source)),
    })),
  };
}
