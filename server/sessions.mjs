import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const format = Buffer.from('SCW1');
const nonceLength = 12;
const tagLength = 16;
const maxEntries = 512;
const algorithm = 'aes-256-gcm';

function readKey(path, dataPath) {
  if (!existsSync(path)) {
    if (existsSync(dataPath)) throw new Error('The session encryption key is missing.');
    try {
      writeFileSync(path, randomBytes(32), { flag: 'wx', mode: 0o600, flush: true });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  const key = readFileSync(path);
  if (key.length !== 32) throw new Error('The session encryption key is invalid.');
  return key;
}

function readSessions(path, key) {
  if (!existsSync(path)) return new Map();
  const data = readFileSync(path);
  const tagStart = format.length + nonceLength;
  const bodyStart = tagStart + tagLength;
  if (data.length <= bodyStart || !data.subarray(0, format.length).equals(format)) {
    throw new Error('The session store format is invalid.');
  }
  try {
    const decipher = createDecipheriv(algorithm, key, data.subarray(format.length, tagStart));
    decipher.setAuthTag(data.subarray(tagStart, bodyStart));
    const plaintext = Buffer.concat([decipher.update(data.subarray(bodyStart)), decipher.final()]);
    return new Map(JSON.parse(plaintext.toString('utf8')));
  } catch {
    throw new Error('Unable to open the encrypted session store.');
  }
}

export class EncryptedStore {
  #key;
  #path;
  #sessions;

  constructor(directory, filename = 'sessions.enc') {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.#path = join(directory, filename);
    this.#key = readKey(join(directory, 'session.key'), this.#path);
    this.#sessions = readSessions(this.#path, this.#key);
    this.prune();
  }

  get(id, now = Date.now()) {
    const session = this.#sessions.get(id);
    return session?.expires > now ? session : null;
  }

  entries(now = Date.now()) {
    return [...this.#sessions].filter(([, session]) => session.expires > now);
  }

  save(id, session, replaces) {
    const next = new Map(this.#sessions);
    next.delete(replaces);
    next.delete(id);
    next.set(id, session);
    if (next.size > maxEntries) next.delete(next.keys().next().value);
    this.#commit(next);
  }

  delete(id) {
    if (!this.#sessions.has(id)) return false;
    const next = new Map(this.#sessions);
    next.delete(id);
    this.#commit(next);
    return true;
  }

  prune(now = Date.now()) {
    const next = new Map(this.entries(now));
    if (next.size !== this.#sessions.size) this.#commit(next);
  }

  #commit(next) {
    const nonce = randomBytes(nonceLength);
    const cipher = createCipheriv(algorithm, this.#key, nonce);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify([...next]), 'utf8'), cipher.final()]);
    const data = Buffer.concat([format, nonce, cipher.getAuthTag(), encrypted]);
    const temporary = this.#path + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temporary, data, { flag: 'wx', mode: 0o600, flush: true });
      renameSync(temporary, this.#path);
      this.#sessions = next;
    } finally {
      rmSync(temporary, { force: true });
    }
  }
}
