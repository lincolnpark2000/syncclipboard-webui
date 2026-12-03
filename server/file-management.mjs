import { randomUUID } from 'node:crypto';
import { accountKey, deleteManagedFile, recordKey, sameRecord } from './dedup-records.mjs';
import { ApiError, SyncClipboard } from './syncclipboard.mjs';

const fileTypes = new Set(['Image', 'File', 'Group']);
const lifetime = 30 * 60_000;

export class FileManagement {
  #snapshots = new Map();
  #jobs = new Map();

  #prune() {
    const now = Date.now();
    for (const [id, snapshot] of this.#snapshots) if (snapshot.expires <= now) this.#snapshots.delete(id);
    for (const [key, job] of this.#jobs) if (job.expires <= now) this.#jobs.delete(key);
  }

  async list(session, client) {
    this.#prune();
    const before = new Date().toISOString();
    const records = new Map();
    for (let page = 1;; page++) {
      client.signal.throwIfAborted();
      const result = await client.history({ page, before, type: 'Image,File,Group' });
      for (const record of result.records) {
        if (!record.deleted && fileTypes.has(record.type)) records.set(recordKey(record), record);
      }
      if (!result.more) break;
    }
    const current = records.size ? await client.currentRecord() : null;
    for (const record of records.values()) record.current = sameRecord(current, record);
    const id = randomUUID();
    const account = accountKey(session);
    // Keep recent snapshots so another open tab can still confirm its own selection.
    const own = [...this.#snapshots].filter(([, snapshot]) => snapshot.account === account);
    for (const [old] of own.slice(0, Math.max(0, own.length - 4))) this.#snapshots.delete(old);
    this.#snapshots.set(id, { account, records, expires: Date.now() + lifetime });
    return { id, records: [...records.values()] };
  }

  status(session) {
    this.#prune();
    const job = this.#jobs.get(accountKey(session));
    if (!job) return { phase: 'idle' };
    const { id, phase, total, removed, skipped, failed, error } = job;
    return { id, phase, total, removed, skipped, failed, error };
  }

  start(session, { id, keys, all, confirm }) {
    this.#prune();
    if (confirm !== true) throw new ApiError(400, '请确认删除文件。');
    const account = accountKey(session);
    if (this.#jobs.get(account)?.phase === 'deleting') throw new ApiError(409, '已有文件删除任务在运行。');
    const snapshot = this.#snapshots.get(id);
    if (!snapshot || snapshot.account !== account) throw new ApiError(409, '文件列表已过期，请刷新后重新选择。');
    if (all !== true && (!Array.isArray(keys) || keys.length > snapshot.records.size)) {
      throw new ApiError(400, '请选择要删除的文件。');
    }
    const entries = all === true ? [...snapshot.records.values()] : [...new Set(keys)].map((key) => snapshot.records.get(key));
    if (entries.some((record) => !record)) throw new ApiError(400, '所选文件不在当前列表，请刷新后重新选择。');
    const plan = entries.filter((record) => !record.current);
    if (!plan.length) throw new ApiError(400, '没有可删除的文件。');
    this.#snapshots.delete(id);
    const job = { id: randomUUID(), phase: 'deleting', total: plan.length,
      removed: 0, skipped: 0, failed: 0, error: '', control: new AbortController() };
    this.#jobs.set(account, job);
    const client = new SyncClipboard(session.server, session.authorization, job.control.signal);
    void this.#execute(client, plan, job);
    return this.status(session);
  }

  async #execute(client, plan, job) {
    try {
      for (const record of plan) {
        client.signal.throwIfAborted();
        try {
          if (await deleteManagedFile(client, record)) job.removed++;
          else job.skipped++;
        } catch (error) {
          if (![400, 413].includes(error.status)) throw error;
          job.failed++;
        }
      }
    } catch (error) {
      job.failed = job.total - job.removed - job.skipped;
      job.error = error instanceof ApiError ? error.message : '删除任务中断，请刷新列表后重试。';
    } finally {
      job.phase = 'done';
      job.expires = Date.now() + lifetime;
    }
  }

  close() {
    for (const job of this.#jobs.values()) job.control.abort();
  }
}
