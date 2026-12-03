import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { extname, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { FileManagement } from './file-management.mjs';
import { ImageDedup } from './image-dedup.mjs';
import { HistoryDedup } from './history-dedup.mjs';
import { EncryptedStore } from './sessions.mjs';
import { filePreviewFormat, nativePreviewMime } from './preview-formats.mjs';
import { ApiError, loginServer, normalizeServer, recordRef, serverAllowlist, SyncClipboard } from './syncclipboard.mjs';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const allowedServers = serverAllowlist(process.env.SYNC_SERVER_URLS);
const defaultInput = process.env.SYNC_DEFAULT_SERVER?.trim() || (allowedServers.size === 1 ? [...allowedServers][0] : '');
const defaultServer = defaultInput ? loginServer(defaultInput, allowedServers) : '';
const shareBase = process.env.WEBUI_SHARE_ORIGIN?.trim();
const shareOrigin = shareBase && new URL(normalizeServer(shareBase));
if (shareOrigin && shareOrigin.pathname !== '/') throw new Error('WEBUI_SHARE_ORIGIN must be a WebUI origin without a path.');
const uploadMB = Number(process.env.MAX_UPLOAD_MB?.trim() || 128);
const bytesPerMB = 1024 ** 2;
const maxUploadMB = Math.floor(Number.MAX_SAFE_INTEGER / bytesPerMB);
if (!Number.isInteger(uploadMB) || uploadMB < 0 || uploadMB > maxUploadMB) {
  throw new Error('MAX_UPLOAD_MB must be an integer from 0 to ' + maxUploadMB + ' (0 disables the limit).');
}
const uploadLimit = uploadMB === 0 ? Infinity : uploadMB * bytesPerMB;
const cookieName = 'syncclip_session';
const dataDirectory = process.env.SESSION_DIR || fileURLToPath(new URL('../.session-data/', import.meta.url));
const sessions = new EncryptedStore(dataDirectory);
const shares = new EncryptedStore(dataDirectory, 'shares.enc');
const imageDedup = new ImageDedup(new EncryptedStore(dataDirectory, 'image-dedup.enc'), allowedServers, shares);
const historyDedup = new HistoryDedup(shares);
const fileManagement = new FileManagement();
const attempts = new Map();
const day = 86_400_000;
const rememberLifetime = 30 * day;
const shareLifetime = 7 * day;
const loginWindow = 5 * 60_000;
const staticTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.woff2': 'font/woff2',
};

setInterval(() => {
  const now = Date.now();
  for (const store of [sessions, shares]) {
    try {
      store.prune(now);
    } catch (error) {
      console.error('Could not prune expired entries:', error.code ?? error.name);
    }
  }
  for (const [ip, attempt] of attempts) if (attempt.expires <= now) attempts.delete(ip);
}, 60_000).unref();

function json(res, value, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

async function readObject(req, limit = 16_384) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new ApiError(415, '请求需要使用 JSON 格式。');
  }
  const parts = [];
  let length = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    length += part.length;
    if (length > limit) throw new ApiError(413, '提交的内容太大。');
    parts.push(part);
  }
  try {
    const value = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new ApiError(400, '请求格式无效。');
  }
}

function sessionId(req) {
  return /(?:^|;\s*)syncclip_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
}

function activeSession(req, res) {
  const id = sessionId(req);
  const now = Date.now();
  const session = sessions.get(id, now);
  if (!session) return null;
  if (allowedServers.size && !allowedServers.has(session.server)) {
    sessions.delete(id);
    setCookie(req, res, '', 0);
    return null;
  }
  if (session.remember && session.expires <= now + rememberLifetime - day) {
    try {
      sessions.save(id, { ...session, expires: now + rememberLifetime });
      setCookie(req, res, id, rememberLifetime / 1000);
    } catch (error) {
      console.error('Could not renew session:', error.code ?? error.name);
    }
  }
  return session;
}

function setCookie(req, res, id, maxAge) {
  const secure = req.socket.encrypted || req.headers['x-forwarded-proto']?.split(',')[0].trim() === 'https';
  res.setHeader('Set-Cookie', [
    cookieName + '=' + id, 'Path=/', 'HttpOnly', 'SameSite=Strict',
    secure && 'Secure', maxAge != null && 'Max-Age=' + maxAge,
  ].filter(Boolean).join('; '));
}

function sessionCacheScope(id) {
  // The browser can partition previews without receiving the HttpOnly cookie value.
  return createHash('sha256').update('thumbnail-cache:' + id).digest('hex');
}

function publicSession(session, id) {
  return { server: session.server, username: session.username, capabilities: session.capabilities,
    thumbnailScope: sessionCacheScope(id) };
}

function checkLoginBudget(req) {
  const ip = req.socket.remoteAddress;
  let entry = attempts.get(ip);
  if (!entry || entry.expires <= Date.now()) {
    entry = { count: 0, expires: Date.now() + loginWindow };
    if (attempts.size >= 2048) attempts.delete(attempts.keys().next().value);
    attempts.set(ip, entry);
  }
  if (entry.count >= 20) throw new ApiError(429, '登录尝试过多，请稍后再试。');
  entry.count++;
}

async function signIn(req, res, signal) {
  const { server: input, username, password, remember } = await readObject(req);
  const forwardedHost = req.headers['x-forwarded-host']?.split(',')[0].trim();
  const requestOrigin = URL.parse(req.headers.origin ?? '');
  const webUIHosts = [req.headers.host, forwardedHost, requestOrigin?.host, shareOrigin?.host]
    .filter(Boolean).map((host) => host.toLowerCase());
  const server = loginServer(input, allowedServers, { webUIHosts, defaultServer });
  if (typeof username !== 'string' || !username.trim() || username.length > 256 || username.includes(':')
    || typeof password !== 'string' || !password || password.length > 1024) {
    throw new ApiError(400, '请输入有效的 SyncClipboard 账号和密码。');
  }
  checkLoginBudget(req);
  const authorization = 'Basic ' + Buffer.from(username + ':' + password).toString('base64');
  let capabilities;
  try {
    capabilities = await new SyncClipboard(server, authorization, signal).identify();
  } catch (error) {
    if (error.status !== 401) {
      const entry = attempts.get(req.socket.remoteAddress);
      if (entry) entry.count = Math.max(0, entry.count - 1);
    }
    throw error;
  }
  const attempt = attempts.get(req.socket.remoteAddress);
  if (attempt) attempt.count = Math.max(0, attempt.count - 1);
  const id = randomBytes(32).toString('hex');
  const keep = remember === true;
  const session = { server, username, authorization, capabilities, remember: keep,
    expires: Date.now() + (keep ? rememberLifetime : day) };
  sessions.save(id, session, sessionId(req));
  try {
    imageDedup.renew(session);
  } catch (error) {
    console.error('Could not renew image dedup connection:', error.code ?? error.name);
  }
  setCookie(req, res, id, keep ? rememberLifetime / 1000 : null);
  return json(res, { session: publicSession(session, id) });
}

function queryInput(query, capabilities) {
  const page = Number(query.get('page') || 1);
  if (!Number.isSafeInteger(page) || page < 1 || page > 1_000_000) {
    throw new ApiError(400, '页码无效。');
  }
  const search = query.get('q')?.trim();
  if (search?.length > 300) throw new ApiError(400, '搜索关键词过长。');
  const type = query.get('type');
  if (type && !['Text', 'Image', 'File', 'Group'].includes(type)) throw new ApiError(400, '类型筛选无效。');
  const tag = capabilities.tags ? query.get('tag') : null;
  if (tag?.length > 64) throw new ApiError(400, '标签过长。');
  return { page, search, type, tag, starred: query.get('starred') === 'true', sort: query.get('sort') };
}

function updateInput(input, capabilities) {
  const changes = {};
  for (const key of ['starred', 'pinned', 'isDelete']) {
    if (typeof input[key] === 'boolean') changes[key] = input[key];
  }
  if (capabilities.title && input.title !== undefined) {
    if (typeof input.title !== 'string' || !input.title.trim() || input.title.trim().length > 256) {
      throw new ApiError(400, '标题须为 1 至 256 个字符。');
    }
    changes.title = input.title.trim();
  }
  if (capabilities.tags && input.tags !== undefined) {
    if (!Array.isArray(input.tags) || input.tags.length > 32
      || input.tags.some((tag) => typeof tag !== 'string' || !tag.trim() || tag.trim().length > 64)) {
      throw new ApiError(400, '最多可添加 32 个标签，每个标签须为 1 至 64 个字符。');
    }
    changes.tags = input.tags.map((tag) => tag.trim());
  }
  if (!Object.keys(changes).length) throw new ApiError(400, '没有可保存的修改。');
  return changes;
}

function fileInput(req) {
  let name;
  try {
    name = decodeURIComponent(req.headers['x-file-name'] || '');
  } catch {
    throw new ApiError(400, '文件名无效。');
  }
  if (!name.trim() || /^\.+$/.test(name) || /[<>:"/\\|?*\x00-\x1f\x7f]/.test(name)
    || Buffer.byteLength(name) > 240 || /[ .]$/.test(name)) {
    throw new ApiError(400, '文件名无效，请缩短文件名或移除特殊字符。');
  }
  const length = Number(req.headers['content-length']);
  if (!Number.isSafeInteger(length) || length < 0) throw new ApiError(411, '无法确定上传的文件大小。');
  if (length > uploadLimit) throw new ApiError(413, '文件超过 WebUI 的 ' + uploadMB + ' MB 限制。');
  const type = req.headers['x-file-type'];
  if (!['Image', 'File'].includes(type)) throw new ApiError(400, '文件类型无效。');
  return { name, length, type };
}

async function sendAttachment(res, upstream, action, { head = false, fallbackName } = {}) {
  const contentType = action === 'preview' ? upstream.headers.get('content-type') : 'application/octet-stream';
  res.setHeader('Content-Type', contentType);
  const disposition = upstream.headers.get('content-disposition');
  const attachment = /^attachment(?:;|$)/i.test(disposition ?? '') ? disposition : null;
  if (action === 'download') {
    res.setHeader('Content-Disposition', attachment ?? (fallbackName
      ? "attachment; filename*=UTF-8''" + encodeURIComponent(fallbackName.toWellFormed()).replace(/['()*]/g, (char) => '%' + char.charCodeAt(0).toString(16))
      : 'attachment'));
  } else if (action === 'data' && attachment) {
    res.setHeader('X-Clipboard-Content-Disposition', attachment);
  }
  const length = upstream.headers.get('content-length');
  if (length && !upstream.headers.has('content-encoding')) res.setHeader('Content-Length', length);
  if (head) await upstream.body?.cancel();
  else if (upstream.body) return pipeline(Readable.fromWeb(upstream.body), res);
  res.end();
}

function attachmentFilename(disposition) {
  const utf8 = /filename\*=utf-8''([^;]+)/i.exec(disposition)?.[1];
  if (utf8) {
    try { return decodeURIComponent(utf8.trim()); } catch { /* Use the plain filename. */ }
  }
  const plain = /filename=(?:"([^"]+)"|([^;]+))/i.exec(disposition);
  return plain?.[1] ?? plain?.[2]?.trim();
}

function attachmentRange(req) {
  const range = req.headers.range;
  if (range && (!/^bytes=\d{0,15}-\d{0,15}$/.test(range) || range === 'bytes=-')) {
    throw new ApiError(416, '字节范围无效。');
  }
  return range;
}

async function sendFilePreview(req, res, client, ref) {
  if (ref.type !== 'File') throw new ApiError(415, '此记录没有可在线预览的文件。');
  const range = attachmentRange(req);
  const upstream = await client.attachment(ref, false, { media: true, range });
  const contentRange = upstream.headers.get('content-range');
  if (upstream.status === 416) {
    await upstream.body?.cancel();
    if (contentRange) res.setHeader('Content-Range', contentRange);
    return res.writeHead(416).end();
  }
  if (!upstream.body || upstream.status === 204) throw new ApiError(404, '附件已不存在。');
  let mime;
  try {
    const upstreamMime = upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    mime = nativePreviewMime(upstreamMime);
    if (!upstreamMime || upstreamMime === 'application/octet-stream') {
      const filename = attachmentFilename(upstream.headers.get('content-disposition') ?? '')
        ?? (await client.detail(ref)).text;
      mime = filePreviewFormat(filename)?.mime;
    }
    if (!mime) throw new ApiError(415, '浏览器无法预览此文件，请下载查看。');
  } catch (error) {
    await upstream.body.cancel();
    throw error;
  }
  const length = upstream.headers.get('content-length');
  if (length && !upstream.headers.has('content-encoding')) res.setHeader('Content-Length', length);
  if (upstream.status === 206 && contentRange) res.setHeader('Content-Range', contentRange);
  if (upstream.status === 206 || upstream.headers.get('accept-ranges') === 'bytes') res.setHeader('Accept-Ranges', 'bytes');
  res.writeHead(upstream.status, { 'Content-Type': mime, 'Content-Disposition': 'inline' });
  await pipeline(Readable.fromWeb(upstream.body), res);
}

async function createShare(res, client, session, ref) {
  if (ref.type === 'Text') throw new ApiError(400, '此记录没有可分享的附件。');
  const record = await client.detail(ref);
  if (record.deleted || !record.hasData) throw new ApiError(404, '此记录没有可分享的附件。');
  const token = randomBytes(24).toString('base64url');
  const expires = Date.now() + shareLifetime;
  shares.save(token, { ref, server: session.server, authorization: session.authorization, expires });
  const path = '/share/' + token;
  return json(res, { url: shareOrigin ? new URL(path, shareOrigin).href : path }, 201);
}

async function downloadShare(req, res, path, signal) {
  if (!['GET', 'HEAD'].includes(req.method)) throw new ApiError(405, '请求方法无效。');
  const token = /^\/share\/([A-Za-z0-9_-]{32})$/.exec(path)?.[1];
  const share = shares.get(token);
  const unavailable = new ApiError(404, '此下载链接无效、已过期，或附件已被删除。');
  if (!share || (allowedServers.size && !allowedServers.has(share.server))) throw unavailable;
  const client = new SyncClipboard(share.server, share.authorization, signal);
  try {
    const record = await client.detail(share.ref);
    if (record.deleted || !record.hasData) throw unavailable;
    const upstream = await client.attachment(share.ref);
    if (upstream.status === 204) throw unavailable;
    const fallbackName = record.type === 'Group' ? 'clipboard-files.zip'
      : record.text.split(/[\\/]/).pop().replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 240) || 'clipboard-attachment';
    return sendAttachment(res, upstream, 'download', { head: req.method === 'HEAD', fallbackName });
  } catch (error) {
    if (error instanceof ApiError && [401, 403, 404, 410].includes(error.status)) throw unavailable;
    throw error;
  }
}

async function api(req, res, url, signal) {
  const { pathname: path, searchParams: query } = url;
  const { method } = req;
  if (req.headers['sec-fetch-site'] === 'cross-site' || (!['GET', 'HEAD'].includes(method) && req.headers['x-clipboard-ui'] !== '1')) {
    throw new ApiError(403, '请求来源无效。');
  }
  if (path === '/api/config' && method === 'GET') return json(res, { servers: [...allowedServers], defaultServer, uploadMB });
  if (path === '/api/session') {
    if (method === 'POST') return signIn(req, res, signal);
    if (method === 'GET') {
      const session = activeSession(req, res);
      return json(res, { session: session ? publicSession(session, sessionId(req)) : null });
    }
    if (method === 'DELETE') {
      sessions.delete(sessionId(req));
      setCookie(req, res, '', 0);
      return json(res, { ok: true });
    }
  }
  const session = activeSession(req, res);
  if (!session) throw new ApiError(401, '会话已结束，请重新连接。');
  const client = new SyncClipboard(session.server, session.authorization, signal);
  if (path === '/api/file-management' && method === 'GET') return json(res, await fileManagement.list(session, client));
  if (path === '/api/file-management/delete') {
    if (method === 'GET') return json(res, fileManagement.status(session));
    if (method === 'POST') return json(res, fileManagement.start(session, await readObject(req, 2_100_000)), 202);
  }
  if (path === '/api/image-dedup') {
    if (method === 'GET') return json(res, imageDedup.state(session));
    if (method === 'PUT') return json(res, await imageDedup.configure(session, await readObject(req), client));
  }
  if (path === '/api/history-dedup') {
    if (method === 'GET') {
      const page = Number(query.get('page') || 1);
      if (!Number.isSafeInteger(page) || page < 1) throw new ApiError(400, '页码无效。');
      return json(res, historyDedup.status(session, page));
    }
    if (method === 'POST') {
      const { mode } = await readObject(req);
      return json(res, historyDedup.start(session, mode), 202);
    }
    if (method === 'DELETE') return json(res, historyDedup.cancel(session));
  }
  if (path === '/api/history-dedup/clean' && method === 'POST') {
    return json(res, historyDedup.clean(session, await readObject(req, 128_000)), 202);
  }
  if (path === '/api/history' && method === 'GET') return json(res, await client.history(queryInput(query, session.capabilities)));
  if (path === '/api/statistics' && method === 'GET') return json(res, await client.statistics());
  if (path === '/api/current' && method === 'PUT') {
    const { text } = await readObject(req, 2_100_000);
    if (typeof text !== 'string' || !text.trim() || text.length > 250_000) {
      throw new ApiError(400, '请输入 1 至 250,000 个字符的文本。');
    }
    await client.publishText(text);
    return json(res, { ok: true });
  }
  if (path === '/api/current/file' && method === 'PUT') {
    const { name, length, type } = fileInput(req);
    await client.upload(name, req, length, { Type: type, Text: name, Size: length });
    return json(res, { ok: true });
  }
  const match = /^\/api\/history\/(Text|Image|File|Group)\/([a-fA-F0-9]{64})(?:\/(download|data|preview|inline|publish|share))?$/.exec(path);
  if (match) {
    const [, type, hash, action] = match;
    const ref = recordRef(type, hash);
    if (action === 'share' && method === 'POST') return createShare(res, client, session, ref);
    if (!action && method === 'GET') return json(res, await client.detail(ref));
    if (!action && method === 'PATCH') {
      const changes = updateInput(await readObject(req), session.capabilities);
      return json(res, await client.update(ref, changes));
    }
    if (action === 'publish' && method === 'POST') {
      await client.publishRecord(ref);
      return json(res, { ok: true });
    }
    if (action === 'inline' && method === 'GET') {
      if (query.has('playback') && query.get('playback') !== sessionCacheScope(sessionId(req))) {
        throw new ApiError(403, '此预览属于另一个登录会话。');
      }
      return sendFilePreview(req, res, client, ref);
    }
    if (['download', 'data', 'preview'].includes(action) && method === 'GET') {
      const range = type === 'Group' && action === 'data' ? attachmentRange(req) : undefined;
      const result = await client.attachment(ref, action === 'preview', { range, media: Boolean(range) });
      if (range && [206, 416].includes(result.status)) {
        const contentRange = result.headers.get('content-range');
        if (contentRange) res.setHeader('Content-Range', contentRange);
        res.statusCode = result.status;
      }
      return sendAttachment(res, result, action);
    }
  }
  throw new ApiError(404, '此页面不存在。');
}

async function asset(req, res, pathname) {
  if (pathname === '/healthz') return json(res, { status: 'ok' });
  if (!['GET', 'HEAD'].includes(req.method)) throw new ApiError(405, '请求方法无效。');
  const file = resolve(dist, '.' + (pathname === '/' ? '/index.html' : decodeURIComponent(pathname)));
  const contentType = staticTypes[extname(file)];
  if (!file.startsWith(resolve(dist) + sep) || !contentType) throw new ApiError(404, '此页面不存在。');
  let info;
  try {
    info = statSync(file);
  } catch {
    throw new ApiError(404, pathname === '/' ? '页面尚未构建，请运行 npm run build。' : '此文件不存在。');
  }
  if (!info.isFile()) throw new ApiError(404, '此页面不存在。');
  res.writeHead(200, {
    'Content-Type': contentType, 'Content-Length': info.size,
    'Cache-Control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') res.end();
  else await pipeline(createReadStream(file), res);
}

const server = createServer({ requestTimeout: 600_000 }, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' blob:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  const controller = new AbortController();
  res.on('close', () => controller.abort());
  let url;
  try {
    url = new URL(req.url, 'http://webui.local');
    if (url.pathname.startsWith('/api/')) await api(req, res, url, controller.signal);
    else if (url.pathname.startsWith('/share/')) await downloadShare(req, res, url.pathname, controller.signal);
    else await asset(req, res, url.pathname);
  } catch (error) {
    if (res.destroyed) return;
    if (res.headersSent) return res.destroy();
    if (error instanceof ApiError && error.status === 401 && url?.pathname.startsWith('/api/') && url.pathname !== '/api/session') {
      try {
        if (sessions.delete(sessionId(req))) setCookie(req, res, '', 0);
      } catch (issue) {
        console.error('Could not revoke session:', issue.code ?? issue.name);
      }
    }
    if (!(error instanceof ApiError)) console.error('WebUI request failed:', error.code ?? error.name);
    json(res, { error: error instanceof ApiError ? error.message : 'WebUI 暂时无法处理请求。' }, error.status || 500);
  }
});

server.once('close', () => {
  imageDedup.close();
  historyDedup.close();
  fileManagement.close();
});
server.listen(Number(process.env.PORT || 8080), process.env.HOST || '0.0.0.0', () => {
  console.log('SyncClipboard WebUI listening on port ' + server.address().port);
});
