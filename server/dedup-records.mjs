import { createHash } from 'node:crypto';

const cleaning = new Map();

export function accountKey({ server, username }) {
  return createHash('sha256').update(JSON.stringify([server, username])).digest('hex');
}

export function recordKey({ type, hash }) {
  return type + '-' + hash;
}

export function sameRecord(left, right) {
  return left?.type === right.type && left.hash === right.hash;
}

export function usableRecord(record) {
  // A long text record can retain its clipped preview after the attachment is gone.
  return !record.deleted && (record.hasData || (record.type === 'Text'
    && (record.size === null || record.size <= record.text.length)));
}

export function keepRecord(record) {
  return record.pinned || record.starred || Boolean(record.title) || record.tags.length > 0;
}

export function sharedRecord(shares, server, record) {
  return shares.entries().some(([, share]) => share.server === server && sameRecord(share.ref, record));
}

function sameSnapshot(record, original) {
  return !record.deleted && Number.isSafeInteger(record.version)
    && record.version === original.version && record.modified === original.modified;
}

async function serializeDeletion(client, action) {
  const previous = cleaning.get(client.url);
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  cleaning.set(client.url, pending);
  await previous;
  try {
    client.signal.throwIfAborted();
    return await action();
  } catch (error) {
    if ([404, 409, 422].includes(error.status)) return false;
    throw error;
  } finally {
    release();
    if (cleaning.get(client.url) === pending) cleaning.delete(client.url);
  }
}

async function deleteSnapshot(client, candidate, original, isShared) {
  if (!sameSnapshot(candidate, original) || sameRecord(await client.currentRecord(), candidate)
      || isShared?.(candidate)) return false;
  client.signal.throwIfAborted();
  // SyncClipboard uses the new version to sync the deletion and reclaim the attachment.
  const updated = await client.update(candidate, { isDelete: true, version: candidate.version + 1 });
  return updated.deleted;
}

export function cleanCopy(client, keep, copy, isShared) {
  return serializeDeletion(client, async () => {
    const [survivor, candidate] = await Promise.all([client.detail(keep), client.detail(copy)]);
    if (!usableRecord(survivor) || !usableRecord(candidate) || !sameSnapshot(survivor, keep)
        || keepRecord(candidate)) return false;
    return deleteSnapshot(client, candidate, copy, isShared);
  });
}

export function deleteManagedFile(client, record) {
  return serializeDeletion(client, async () => deleteSnapshot(client, await client.detail(record), record));
}
