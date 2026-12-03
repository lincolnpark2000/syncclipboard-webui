import { Worker } from 'node:worker_threads';
import { accountKey, cleanCopy, keepRecord, sharedRecord } from './dedup-records.mjs';
import { ApiError, SyncClipboard } from './syncclipboard.mjs';

const windowMs = 10_000;
const recentMs = 120_000;
const pollMs = 3_000;
const maxBytes = 20 * 1024 * 1024;
const modes = new Set(['off', 'clean']);
const expires = Number.MAX_SAFE_INTEGER;
const emptyStatus = () => ({ checked: null, identified: 0, removed: 0, examples: [], error: '' });
const workerFile = new URL('./png-pixels.mjs', import.meta.url);

export function png(record) {
  return !record.deleted && record.hasData && Number.isSafeInteger(record.size)
    && record.size > 0 && record.size <= maxBytes
    && /\.png$/i.test(record.text);
}

async function recentImages(client, since, now) {
  const after = new Date(Math.max(since - recentMs, now - recentMs)).toISOString();
  const before = new Date(now + recentMs).toISOString();
  const rows = new Map();
  for (let page = 1; page <= 6; page++) {
    const result = await client.history({ page, type: 'Image', after, before });
    for (const record of result.records) if (record.type === 'Image') rows.set(record.hash, record);
    if (!result.more) return rows;
  }
  throw new ApiError(409, '近期图片太多，去重暂时跳过。');
}

async function readImage(client, record) {
  let reader;
  try {
    const response = await client.attachment(record, false);
    if (!response.body) return null;
    reader = response.body.getReader();
    const bytes = new Uint8Array(record.size);
    let offset = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) return offset === bytes.length ? bytes : null;
      if (offset + value.length > bytes.length) return null;
      bytes.set(value, offset);
      offset += value.length;
    }
  } catch (error) {
    if ([404, 422].includes(error.status)) return null;
    throw error;
  } finally {
    await reader?.cancel().catch(() => {});
  }
}

function digestInWorker(bytes, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerFile, { workerData: bytes, transferList: [bytes.buffer] });
    const abort = () => { worker.terminate().catch(() => {}); reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => {
      signal.removeEventListener('abort', abort);
      if (code !== 0) reject(new Error('PNG 解码中断。'));
    });
  });
}

export async function imageDigest(client, record) {
  const bytes = await readImage(client, record);
  return bytes ? digestInWorker(bytes, client.signal) : null;
}

// Use the first image in each group as the time anchor. A steady stream of
// separate copies of one image must not create an indefinitely growing group.
export function* duplicateGroups(rows, digests) {
  const sets = new Map();
  for (const record of rows) {
    const digest = digests.get(record.hash);
    if (!digest) continue;
    if (!sets.has(digest)) sets.set(digest, []);
    sets.get(digest).push(record);
  }
  for (const records of sets.values()) {
    let group = [];
    for (const record of records) {
      if (group.length && Date.parse(record.created) - Date.parse(group[0].created) > windowMs) {
        if (group.length > 1) yield group;
        group = [];
      }
      group.push(record);
    }
    if (group.length > 1) yield group;
  }
}

function runState() {
  return { control: new AbortController(), seen: new Map(), digests: new Map(),
    reported: new Set(), status: emptyStatus(), next: 0 };
}

async function scan(client, rule, state, now, isShared) {
  const recent = await recentImages(client, rule.since, now);
  const baseline = new Set(rule.baseline);
  const rows = [...recent.values()].filter((record) => png(record) && !baseline.has(record.hash)
      && Date.parse(record.created) >= rule.since - recentMs)
    .sort((a, b) => Date.parse(a.created) - Date.parse(b.created));
  const keys = new Set(rows.map((record) => record.hash));
  state.seen = new Map(rows.map(({ hash }) => [hash, state.seen.get(hash) ?? now]));
  state.digests = new Map([...state.digests].filter(([hash]) => keys.has(hash)));
  state.reported = new Set([...state.reported].filter((hash) => keys.has(hash)));

  // Only download images with a neighbour close enough in time to duplicate.
  const close = (left, right) => left && right && Date.parse(right.created) - Date.parse(left.created) <= windowMs;
  for (const [index, record] of rows.entries()) {
    if (state.digests.has(record.hash) || (!close(rows[index - 1], record) && !close(record, rows[index + 1]))) continue;
    state.digests.set(record.hash, await imageDigest(client, record));
  }

  for (const group of duplicateGroups(rows, state.digests)) {
    if (group.some((record) => now - state.seen.get(record.hash) < windowMs)) continue;
    const current = await client.currentImage();
    const retained = group.filter((record) => record.hash === current || keepRecord(record) || isShared(record));
    if (!retained.length) retained.push(group.reduce((smallest, record) => record.size < smallest.size ? record : smallest));
    const keep = retained[0];
    for (const copy of group) {
      if (retained.includes(copy) || state.reported.has(copy.hash)) continue;
      if (!await cleanCopy(client, keep, copy, isShared)) continue;
      state.reported.add(copy.hash);
      state.status.identified++;
      state.status.removed++;
      state.status.examples.unshift({ id: copy.hash, copy: copy.text, kept: keep.text, size: copy.size });
      state.status.examples.length = Math.min(state.status.examples.length, 4);
    }
  }
}

export class ImageDedup {
  #running = false;
  #states = new Map();
  #changes = new Map();

  constructor(store, allowedServers, shares) {
    this.store = store;
    this.allowedServers = allowedServers;
    this.shares = shares;
    for (const [key, rule] of store.entries()) if (rule.mode === 'preview') store.delete(key);
    this.timer = setInterval(() => this.tick(), pollMs).unref();
  }

  state(session) {
    const key = accountKey(session);
    return { mode: this.store.get(key)?.mode ?? 'off', windowSeconds: windowMs / 1000,
      ...(this.#states.get(key)?.status ?? emptyStatus()) };
  }

  invalidate(key) {
    this.#states.get(key)?.control.abort();
    this.#states.delete(key);
  }

  close() {
    clearInterval(this.timer);
    for (const key of this.#states.keys()) this.invalidate(key);
  }

  renew(session) {
    const key = accountKey(session);
    const rule = this.store.get(key);
    if (rule && rule.authorization !== session.authorization) {
      this.store.save(key, { ...rule, authorization: session.authorization });
      this.invalidate(key);
    }
  }

  async configure(session, { mode, confirm }, client) {
    if (!modes.has(mode)) throw new ApiError(400, '图片去重模式无效。');
    if (mode === 'clean' && confirm !== true) throw new ApiError(400, '请确认自动清理重复图片。');
    const key = accountKey(session);
    const change = Symbol();
    this.#changes.set(key, change);
    try {
      if (this.store.get(key)?.mode === mode) return this.state(session);
      this.invalidate(key);
      if (mode === 'off') {
        this.store.delete(key);
      } else {
        const since = Date.now();
        const [existing] = await Promise.all([recentImages(client, since, since), client.currentImage()]);
        if (this.#changes.get(key) !== change) return this.state(session);
        this.store.save(key, { mode, since, baseline: [...existing.keys()], expires,
          server: session.server, authorization: session.authorization });
      }
      return this.state(session);
    } finally {
      if (this.#changes.get(key) === change) this.#changes.delete(key);
    }
  }

  async tick() {
    if (this.#running) return;
    const now = Date.now();
    const jobs = this.store.entries(now).filter(([key, rule]) => !this.#changes.has(key)
      && modes.has(rule.mode) && rule.mode !== 'off'
      && (!this.allowedServers.size || this.allowedServers.has(rule.server)));
    jobs.sort(([left], [right]) => (this.#states.get(left)?.next ?? 0) - (this.#states.get(right)?.next ?? 0));
    const job = jobs[0];
    if (!job) return;
    const [key, rule] = job;
    const state = this.#states.get(key) ?? runState();
    if (state.next > now) return;
    this.#states.set(key, state);
    this.#running = true;
    try {
      const isShared = (record) => sharedRecord(this.shares, rule.server, record);
      await scan(new SyncClipboard(rule.server, rule.authorization, state.control.signal), rule, state, now, isShared);
      state.status.error = '';
    } catch (error) {
      if (!state.control.signal.aborted) {
        state.status.error = error instanceof ApiError ? error.message : '图片去重暂时无法完成。';
      }
    } finally {
      state.status.checked = Date.now();
      state.next = state.status.error ? state.status.checked + 15_000 : now + pollMs;
      this.#running = false;
    }
  }
}
