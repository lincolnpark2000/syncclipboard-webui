import { useCallback, useEffect, useRef, useState } from 'react';
import { api, recordKey } from './api.js';

const fresh = { records: [], page: 0, more: true, error: '', busy: true, connection: null };

export function useHistory({ view, type, search, sort, tag }) {
  const params = new URLSearchParams();
  if (type) params.set('type', type);
  if (search) params.set('q', search);
  if (sort === 'accessed') params.set('sort', sort);
  if (tag) params.set('tag', tag);
  if (view === 'stars') params.set('starred', 'true');
  const query = params.toString();
  const key = view + '?' + query;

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
      // The upstream returns deletion markers on the same pages as active records.
      // Skip empty batches without blocking the interface on a very large history.
      do {
        result = await api('/api/history?' + query + '&page=' + page, { signal: task.signal });
        matches = result.records.filter((record) => record.deleted === (view === 'trash'));
        if (matches.length || !result.more || page >= from + 3) break;
        page++;
      } while (!task.signal.aborted);

      if (task.signal.aborted) return;
      const records = new Map(existing.map((record) => [recordKey(record), record]));
      for (const record of matches) records.set(recordKey(record), record);
      setSnapshot({ key, records: [...records.values()], page, more: result.more, error: '', busy: false, connection: true });
      if (scroll) window.scrollTo({ top: 0 });
    } catch (error) {
      if (task.signal.aborted) return;
      const connection = !error.status || error.status >= 500 ? false : null;
      setSnapshot({ key, records: existing, page: from - 1, more: true, error: error.message, busy: false, connection });
    }
  }, [key, query, view]);

  useEffect(() => {
    if (view === 'settings') return;
    load(1, []);
    return () => current.current?.abort();
  }, [load, view]);

  const displayed = snapshot.key === key ? snapshot : fresh;
  return {
    ...displayed,
    refresh: () => load(1, [], true),
    loadMore: () => load(displayed.page + 1, displayed.records),
    replace: (updated) => setSnapshot((value) => ({
      ...value,
      records: value.records.map((record) => recordKey(record) === recordKey(updated) ? updated : record)
        .filter((record) => record.deleted === (view === 'trash') && (view !== 'stars' || record.starred)),
    })),
  };
}
