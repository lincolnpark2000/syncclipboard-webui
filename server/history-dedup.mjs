import { createHash, randomUUID } from 'node:crypto';
import { accountKey, cleanCopy, keepRecord, recordKey, sameRecord, sharedRecord, usableRecord } from './dedup-records.mjs';
import { imageDigest, png } from './image-dedup.mjs';
import { ApiError, SyncClipboard } from './syncclipboard.mjs';

const pageSize = 12;
const resultLifetime = 30 * 60_000;
const running = (job) => job && ['scanning', 'cleaning'].includes(job.phase);
const sha256 = () => createHash('sha256');

function publicGroup({ id, records }) {
  const protectedRecords = records.filter((record) => record.protected);
  const suggested = protectedRecords[0] ?? records.reduce((smallest, item) => item.size < smallest.size ? item : smallest);
  return { id, keep: suggested.hash, copies: records,
    removable: records.length - Math.max(1, protectedRecords.length) };
}

async function listHistory(client, job) {
  const before = new Date().toISOString();
  const records = new Map();
  for (let page = 1;; page++) {
    const result = await client.history({ page, before });
    for (const record of result.records) {
      if (!record.deleted) records.set(recordKey(record), record);
    }
    job.listed = records.size;
    if (!result.more) break;
  }
  return [...records.values()];
}

function attachmentCandidates(records) {
  const sizes = new Map();
  const unknown = new Set();
  const count = new Map();
  const sizeKey = ({ type, size }) => type + ':' + size;
  for (const record of records) {
    const key = sizeKey(record);
    if (record.size === null) unknown.add(record.type);
    sizes.set(key, (sizes.get(key) ?? 0) + 1);
    count.set(record.type, (count.get(record.type) ?? 0) + 1);
  }
  return (record) => sizes.get(sizeKey(record)) > 1 || (unknown.has(record.type) && count.get(record.type) > 1);
}

async function attachmentDigest(client, record, deep) {
  const response = await client.attachment(record, false, {
    media: true, range: !deep && record.size !== 0 ? 'bytes=0-0' : undefined,
  });
  try {
    const digest = response.headers.get('x-syncclipboard-transfer-data-hash');
    if ((response.status === 200 || response.status === 206) && /^[a-f0-9]{64}$/i.test(digest)) {
      return digest.toLowerCase();
    }
    if (!deep || response.status !== 200 || !response.body) return null;
    const content = sha256();
    for await (const chunk of response.body) content.update(chunk);
    return content.digest('hex');
  } finally {
    if (!response.body?.locked) await response.body?.cancel().catch(() => {});
  }
}

async function fingerprint(client, record, deep) {
  if (!record.hasData) return 'content:' + sha256().update(record.text).digest('hex');
  try {
    if (deep && record.type === 'Image' && png(record)) {
      const pixels = await imageDigest(client, record);
      if (pixels) return 'pixels:' + pixels;
    }
    const attachment = await attachmentDigest(client, record, deep);
    return attachment && 'content:' + attachment;
  } catch (error) {
    client.signal.throwIfAborted();
    if ([404, 422, 502].includes(error.status)) return null;
    throw error;
  }
}

async function scanHistory(client, job, isShared) {
  const records = await listHistory(client, job);
  const usable = records.filter(usableRecord);
  const hasPeer = attachmentCandidates(usable);
  const deep = job.mode === 'deep';
  const candidates = usable.filter((record) => !record.hasData || hasPeer(record)
    || (deep && record.type === 'Image' && png(record)));
  job.total = candidates.length;
  job.skipped = records.length - usable.length;
  const matches = new Map();
  let next = 0;
  async function compare() {
    while (next < candidates.length) {
      client.signal.throwIfAborted();
      const record = candidates[next++];
      const fingerprinted = await fingerprint(client, record, deep);
      job.scanned++;
      if (!fingerprinted) {
        job.skipped++;
        continue;
      }
      const digest = record.type + ':' + fingerprinted;
      if (!matches.has(digest)) matches.set(digest, []);
      matches.get(digest).push(record);
    }
  }
  // Bound concurrent transfers and keep the number of full PNG decodes small.
  await Promise.all(Array.from({ length: Math.min(candidates.length, deep ? 2 : 4) }, compare));
  const duplicates = [...matches].filter(([, records]) => records.length > 1);
  if (!duplicates.length) return;
  const current = await client.currentRecord();
  for (const [id, records] of duplicates) {
    records.sort((a, b) => (b.created ?? '').localeCompare(a.created ?? '') || a.hash.localeCompare(b.hash));
    job.groups.set(id, { id, records: records.map((record) => ({
      ...record, protected: sameRecord(current, record) || keepRecord(record) || isShared(record),
    })) });
  }
}

export class HistoryDedup {
  #jobs = new Map();

  constructor(shares) {
    this.shares = shares;
  }

  isShared(server, record) {
    return sharedRecord(this.shares, server, record);
  }

  prune() {
    const now = Date.now();
    for (const [key, job] of this.#jobs) if (!running(job) && job.expires <= now) this.#jobs.delete(key);
  }

  status(session, selectedPage = 1) {
    this.prune();
    const job = this.#jobs.get(accountKey(session));
    if (!job) return { phase: 'idle', page: 1, pages: 1, groups: [], groupCount: 0 };
    if (!running(job)) job.expires = Date.now() + resultLifetime;
    const groups = [...job.groups.values()].filter(({ records }) => records.length > 1).map(publicGroup);
    const pages = Math.max(1, Math.ceil(groups.length / pageSize));
    const page = Math.min(pages, selectedPage);
    return { id: job.id, phase: job.phase, mode: job.mode, listed: job.listed,
      total: job.total, scanned: job.scanned, skipped: job.skipped,
      removed: job.removed, notRemoved: job.notRemoved, requested: job.requested,
      error: job.error, page, pages, groupCount: groups.length,
      removableCount: groups.reduce((total, group) => total + group.removable, 0),
      groups: groups.slice((page - 1) * pageSize, page * pageSize) };
  }

  start(session, mode) {
    if (mode !== 'quick' && mode !== 'deep') throw new ApiError(400, '请选择快速扫描或深度扫描。');
    this.prune();
    const key = accountKey(session);
    if (running(this.#jobs.get(key))) return this.status(session);
    if ([...this.#jobs.values()].some((job) => job.phase === 'scanning')) {
      throw new ApiError(409, '已有历史去重扫描正在运行，请稍后再试。');
    }
    const job = { id: randomUUID(), control: new AbortController(), phase: 'scanning', mode,
      groups: new Map(), listed: 0, total: null, scanned: 0, skipped: 0, removed: 0, notRemoved: 0, requested: 0, error: '' };
    this.#jobs.set(key, job);
    const client = new SyncClipboard(session.server, session.authorization, job.control.signal);
    this.finish(job, scanHistory(client, job, this.isShared.bind(this, session.server)));
    return this.status(session);
  }

  cancel(session) {
    const job = this.#jobs.get(accountKey(session));
    if (job?.phase === 'scanning') job.control.abort();
    return this.status(session);
  }

  close() {
    for (const job of this.#jobs.values()) job.control.abort();
  }

  async finish(job, operation) {
    try {
      await operation;
      job.phase = job.control.signal.aborted ? 'cancelled' : 'ready';
    } catch (error) {
      job.phase = job.control.signal.aborted ? 'cancelled' : 'error';
      if (!job.control.signal.aborted) {
        job.error = error instanceof ApiError ? error.message : '历史去重暂时无法完成。';
      }
    } finally {
      job.expires = Date.now() + resultLifetime;
    }
  }

  clean(session, { id, selected, all, confirm }) {
    this.prune();
    const job = this.#jobs.get(accountKey(session));
    if (!job || job.id !== id || !['ready', 'error'].includes(job.phase)) {
      throw new ApiError(409, '扫描结果已变化，请重新加载或扫描。');
    }
    if (confirm !== true) throw new ApiError(400, '请确认清理重复记录。');
    const requested = all === true
      ? [...job.groups.values()].filter(({ records }) => records.length > 1).map(publicGroup)
        .filter(({ removable }) => removable > 0).map(({ id, keep }) => ({ group: id, keep }))
      : selected;
    if (!Array.isArray(requested) || !requested.length || requested.length > job.groups.size) {
      throw new ApiError(400, '请先选择并确认要清理的重复组。');
    }
    const groups = new Set();
    const plan = [];
    for (const item of requested) {
      const group = job.groups.get(item?.group);
      const keep = group?.records.find((record) => record.hash === item.keep);
      if (!keep || groups.has(group.id) || (!keep.protected && group.records.some((record) => record.protected))) {
        throw new ApiError(400, '请为每个重复组选择要保留的记录。');
      }
      groups.add(group.id);
      plan.push({ group, keep, copies: group.records.filter((record) => record !== keep && !record.protected) });
    }
    job.requested = plan.reduce((total, item) => total + item.copies.length, 0);
    if (!job.requested) throw new ApiError(400, '所选重复组没有可清理的副本。');
    job.phase = 'cleaning';
    job.error = '';
    job.removed = 0;
    job.notRemoved = 0;
    const client = new SyncClipboard(session.server, session.authorization, job.control.signal);
    this.finish(job, this.cleanPlan(client, plan, job, this.isShared.bind(this, session.server)));
    return this.status(session);
  }

  async cleanPlan(client, plan, job, isShared) {
    for (const { group, keep, copies } of plan) {
      for (const copy of copies) {
        if (await cleanCopy(client, keep, copy, isShared)) {
          job.removed++;
          group.records = group.records.filter((record) => record.hash !== copy.hash);
        } else {
          job.notRemoved++;
        }
      }
    }
  }
}
