import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const types = ['Text', 'Image', 'File', 'Group'];
const images = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/bmp', 'image/x-icon', 'image/vnd.microsoft.icon']);
const busyUploads = new Set();

export function normalizeServer(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 512) {
    throw new ApiError(400, '请输入 SyncClipboard 服务器地址。');
  }
  const input = value.trim();
  let url;
  try {
    url = new URL(input.includes('://') ? input : 'http://' + input);
  } catch {
    throw new ApiError(400, '服务器地址无效，请检查域名、端口和路径。');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new ApiError(400, '服务器地址应使用 HTTP 或 HTTPS，且不含账号、查询参数或片段。');
  }
  return url.href.replace(/\/+$/, '');
}

export function serverAllowlist(addresses = '') {
  return new Set(addresses.split(',').map((url) => url.trim()).filter(Boolean).map(normalizeServer));
}

function isWebUIRoot(address, hosts) {
  const { host, pathname } = new URL(address);
  return pathname === '/' && hosts.includes(host.toLowerCase());
}

export function loginServer(address, allowedServers, { webUIHosts = [], defaultServer = '' } = {}) {
  let server = normalizeServer(address);
  if (isWebUIRoot(server, webUIHosts)) {
    if (!defaultServer || isWebUIRoot(defaultServer, webUIHosts)) {
      throw new ApiError(400, '这是 WebUI 的打开地址，请填写 SyncClipboard 服务端地址。');
    }
    server = defaultServer;
  }
  if (allowedServers.size && !allowedServers.has(server)) {
    throw new ApiError(400, '此部署限制了可连接的地址，请选择列表中的服务器。');
  }
  return server;
}

export function recordRef(type, hash) {
  if (!types.includes(type) || !/^[a-f0-9]{64}$/i.test(hash)) {
    throw new ApiError(400, '历史记录 ID 无效。');
  }
  return { type, hash: hash.toUpperCase() };
}

function objectKeys(value) {
  return Object.fromEntries(Object.entries(value ?? {}).map(([key, field]) => [key.toLowerCase(), field]));
}

function normalizeRecord(raw) {
  const rec = objectKeys(raw);
  const type = types.find((candidate) => candidate.toLowerCase() === String(rec.type).toLowerCase());
  if (!type || !/^[a-f0-9]{64}$/i.test(rec.hash)) return null;
  return {
    ...recordRef(type, rec.hash),
    text: typeof rec.text === 'string' ? rec.text : '',
    title: typeof rec.title === 'string' ? rec.title : '',
    tags: Array.isArray(rec.tags) ? rec.tags.filter((tag) => typeof tag === 'string') : [],
    created: typeof rec.createtime === 'string' ? rec.createtime : null,
    accessed: typeof rec.lastaccessed === 'string' ? rec.lastaccessed : null,
    modified: typeof rec.lastmodified === 'string' ? rec.lastmodified : null,
    version: Number.isInteger(rec.version) ? rec.version : null,
    starred: rec.starred === true || rec.stared === true,
    pinned: rec.pinned === true,
    deleted: rec.isdeleted === true,
    hasData: rec.hasdata === true || (rec.hasdata == null && type !== 'Text' && rec.isdeleted !== true),
    size: Number.isFinite(rec.size) && rec.size >= 0 ? rec.size : null,
  };
}

export class SyncClipboard {
  constructor(url, authorization, signal) {
    this.url = url;
    this.authorization = authorization;
    this.signal = signal;
  }

  async request(path, { method = 'GET', headers, body, upload = false, missing = false, media = false } = {}) {
    const signal = AbortSignal.any([this.signal, AbortSignal.timeout(upload || media ? 600_000 : 30_000)]);
    let response;
    try {
      response = await fetch(this.url + path, {
        method,
        headers: { ...headers, Authorization: this.authorization },
        body,
        redirect: 'manual',
        signal,
        ...(upload ? { duplex: 'half' } : {}),
      });
    } catch (error) {
      if (error.cause instanceof ApiError) throw error.cause;
      throw new ApiError(502, signal.aborted ? '连接超时或已中断。' : '无法连接 SyncClipboard，请检查地址、容器网络和证书。');
    }
    if (response.ok || (missing && [404, 405, 501].includes(response.status))
      || (media && response.status === 416)) return response;
    await response.body?.cancel();
    const messages = {
      400: 'SyncClipboard 拒绝了这个请求，请检查输入或服务端版本。',
      401: 'SyncClipboard 账号或密码无效。',
      403: 'SyncClipboard 拒绝访问。',
      404: '记录或附件已不存在。',
      409: '记录刚刚在另一台设备更新了，请刷新后重试。',
      413: '上传大小超过 SyncClipboard 或反向代理的限制。',
      422: '附件无法读取，可能已被服务器清理或校验失败。',
      429: 'SyncClipboard 请求过于频繁，请稍后重试。',
    };
    if (response.status >= 300 && response.status < 400) {
      throw new ApiError(502, 'SyncClipboard 返回了跳转，请使用跳转后的服务器地址。');
    }
    throw new ApiError(messages[response.status] ? response.status : 502,
      messages[response.status] ?? 'SyncClipboard 请求失败，请检查服务器日志。');
  }

  async json(path, options) {
    const response = await this.request(path, options);
    try {
      return await response.json();
    } catch {
      throw new ApiError(502, '服务器返回的格式与 SyncClipboard API 不兼容。');
    }
  }

  async optional(path, parse) {
    const response = await this.request(path, { missing: true });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    try {
      return await parse(response);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      return null;
    }
  }

  async identify() {
    // Probing the history endpoint verifies the actual account and protocol.
    await this.history({ page: 1 });
    const [version, capabilities] = await Promise.all([
      this.optional('/api/version', async (response) => {
        const text = (await response.text()).trim();
        return /^"?v?\d+\.\d+\.\d+[.\w-]*"?$/i.test(text) ? text.replaceAll('"', '') : null;
      }),
      this.optional('/api/capabilities', (response) => response.json()),
    ]);
    const caps = objectKeys(capabilities);
    const match = version?.match(/^v?(\d+)\.(\d+)\.(\d+)(?:\.\d+)?$/i);
    const from334 = match && (+match[1] > 3 || (+match[1] === 3 && (+match[2] > 3 || (+match[2] === 3 && +match[3] >= 4))));
    return {
      version,
      tags: caps.historytags ?? Boolean(from334),
      title: caps.historytitle ?? Boolean(from334),
    };
  }

  async history({ page = 1, type, search, starred, sort, tag, after, before }) {
    const body = new URLSearchParams({ Page: String(page) });
    if (type) body.set('Types', type);
    if (search) {
      body.set('SearchText', search);
      body.set('SearchTitles', 'true');
    }
    if (starred) body.set('Starred', 'true');
    if (sort === 'accessed') body.set('SortByLastAccessed', 'true');
    if (tag) body.set('Tags', JSON.stringify([tag]));
    if (after) body.set('After', after);
    if (before) body.set('Before', before);
    const response = await this.request('/api/history/query', { method: 'POST', body, missing: true });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ApiError(422, '此地址没有 SyncClipboard 历史接口。请使用启用历史同步的官方服务端。');
    }
    let records;
    try {
      records = await response.json();
    } catch {
      throw new ApiError(422, '服务器未返回历史列表。请检查地址是否指向 SyncClipboard 服务。');
    }
    if (!Array.isArray(records)) throw new ApiError(422, '服务器返回的历史列表格式不受支持。');
    return { records: records.map(normalizeRecord).filter(Boolean), more: records.length >= 50 };
  }

  async statistics() {
    return this.optional('/api/history/statistics', async (response) => {
      const stats = objectKeys(await response.json());
      return {
        active: Number.isFinite(stats.activecount) ? stats.activecount : null,
        starred: Number.isFinite(stats.starredcount) ? stats.starredcount : null,
        deleted: Number.isFinite(stats.deletedcount) ? stats.deletedcount : null,
        sizeMB: Number.isFinite(stats.totalfilesizemb) ? stats.totalfilesizemb : null,
      };
    });
  }

  detail({ type, hash }) {
    return this.json('/api/history/' + type + '-' + hash).then((raw) => {
      const record = normalizeRecord(raw);
      if (!record) throw new ApiError(502, '服务器返回了不受支持的记录。');
      return record;
    });
  }

  async update(ref, changes) {
    const response = await this.request('/api/history/' + ref.type + '/' + ref.hash, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(changes),
    });
    await response.body?.cancel();
    return this.detail(ref);
  }

  async currentRecord() {
    const current = objectKeys(await this.json('/SyncClipboard.json'));
    const type = types.find((candidate) => candidate.toLowerCase() === String(current.type).toLowerCase());
    if (!type && !['none', 'unknown'].includes(String(current.type).toLowerCase())) {
      throw new ApiError(502, '无法识别服务器当前的剪贴板内容。');
    }
    if (!type) return null;
    if (type === 'Text' && !current.hash && current.hasdata !== true && typeof current.text === 'string') {
      return recordRef(type, createHash('sha256').update(current.text).digest('hex'));
    }
    return recordRef(type, current.hash);
  }

  async currentImage() {
    const current = await this.currentRecord();
    return current?.type === 'Image' ? current.hash : null;
  }

  async attachment(ref, inline, { media = false, range } = {}) {
    const headers = range ? { Range: range } : media ? { 'Accept-Encoding': 'identity' } : undefined;
    const response = await this.request('/api/history/' + ref.type + '-' + ref.hash + '/data', { media, headers });
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (inline && (ref.type !== 'Image' || !images.has(mime))) {
      await response.body?.cancel();
      throw new ApiError(415, '此图片格式请下载查看。');
    }
    return response;
  }

  async putProfile(profile) {
    const response = await this.request('/SyncClipboard.json', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(profile),
    });
    await response.body?.cancel();
  }

  async publishText(text) {
    if (text.length <= 10_240) return this.putProfile({ Type: 'Text', Text: text, Size: text.length });
    const bytes = Buffer.from(text);
    const name = 'webui-text-' + randomUUID() + '.txt';
    await this.upload(name, Readable.from([bytes]), bytes.length, {
      Type: 'Text', Text: text.slice(0, 10_240), Size: text.length,
    });
  }

  async publishRecord(ref) {
    const rec = await this.detail(ref);
    if (rec.deleted) throw new ApiError(404, '该记录已删除。');
    // The official server can resolve an existing profile by type and hash.
    await this.putProfile({ Type: rec.type, Hash: rec.hash, Text: rec.text, Size: rec.size });
  }

  async upload(name, stream, length, profile) {
    const key = this.url + '/' + name;
    if (busyUploads.has(key)) throw new ApiError(409, '同名文件正在同步，请稍后重试。');
    busyUploads.add(key);
    try {
      const hash = createHash('sha256');
      let transferred = 0;
      // An async iterator preserves backpressure and stops if the request ends.
      async function* body() {
        for await (const chunk of stream) {
          transferred += chunk.length;
          if (transferred > length) throw new ApiError(413, '上传大小与声明不符。');
          hash.update(chunk);
          yield chunk;
        }
      }
      const response = await this.request('/file/' + encodeURIComponent(name), {
        method: 'PUT', body: body(), upload: true,
        headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(length) },
      });
      await response.body?.cancel();
      if (transferred !== length) throw new ApiError(400, '文件上传未完成。');
      await this.putProfile({
        ...profile, HasData: true, DataName: name, TransferDataHash: hash.digest('hex').toUpperCase(),
      });
    } finally {
      busyUploads.delete(key);
    }
  }
}
