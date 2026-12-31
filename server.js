import { createHash, createHmac, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { openStore, isStorageFull, normalizeId, validPassword } from './store.js';
import { attachmentPreviewType, normalizeAttachmentName } from './public/attachment-name.js';
import { reactions } from './public/reactions.js';

process.umask(0o077);

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT ?? 3000);
const maxFile = 16 * 1024 * 1024;
const attachmentChunkSize = 256 * 1024;
// Read larger SQLite blocks while checking access before each smaller write.
const attachmentReadSize = 16 * attachmentChunkSize;
const downloadChunkSize = 64 * 1024;
const downloadChunkDelay = 8;
const maxJson = 16 * 1024;
const cookieName = 'chat_session';
// A restart or restore must not combine data with a partial download from the previous process.
const attachmentValidatorKey = randomBytes(32);
const channelListValidatorKey = randomBytes(32);
const assets = new Map(await Promise.all([
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/app.js', 'app.js', 'text/javascript; charset=utf-8'],
  ['/admin-channel-members.js', 'admin-channel-members.js', 'text/javascript; charset=utf-8'],
  ['/channel-join.js', 'channel-join.js', 'text/javascript; charset=utf-8'],
  ['/attachment-name.js', 'attachment-name.js', 'text/javascript; charset=utf-8'],
  ['/reactions.js', 'reactions.js', 'text/javascript; charset=utf-8'],
  ['/styles.css', 'styles.css', 'text/css; charset=utf-8'],
].map(async ([route, file, type]) => [route, {
  type, bytes: await readFile(new URL(`./public/${file}`, import.meta.url)),
}])));

const store = await openStore(process.env.CHAT_DATA_DIR || 'data', process.env.CHAT_ADMIN_ID || 'admin', process.env.CHAT_ADMIN_PASSWORD);
delete process.env.CHAT_ADMIN_PASSWORD;

const headers = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow',
};

const attempts = new Map();
const pendingContinue = new WeakMap();
const activeDownloads = new Map();
let authWork = 0;
let uploads = 0;

class HttpError extends Error {
  constructor(status, code, retryAfter) {
    super(code);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

function sendChannelList(request, response, user, token) {
  const body = JSON.stringify({ items: store.channels(user.id) });
  const etag = `"${createHmac('sha256', channelListValidatorKey).update(token).update(body).digest('base64url')}"`;
  response.setHeader('ETag', etag);
  response.setHeader('Vary', 'Cookie, X-Chat-Session');
  const condition = request.headers['if-none-match'];
  if (condition?.trim() === '*' || condition?.match(/"[^"]*"/g)?.includes(etag)) {
    response.writeHead(304);
    return response.end();
  }
  response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  return response.end(body);
}

function requireCondition(condition, status, code) {
  if (!condition) throw new HttpError(status, code);
}

async function readBytes(request, limit, checkAccess) {
  const declaredLength = Number(request.headers['content-length'] ?? 0);
  requireCondition(declaredLength <= limit, 413, 'size');
  const waitingResponse = pendingContinue.get(request);
  if (waitingResponse) {
    pendingContinue.delete(request);
    waitingResponse.writeContinue();
  }
  const useDeclaredLength = checkAccess && declaredLength >= attachmentChunkSize;
  const capacity = useDeclaredLength ? declaredLength : limit;
  const assembleAt = useDeclaredLength ? declaredLength / 2 : Infinity;
  const chunks = [];
  let body;
  let length = 0;
  let nextAccessCheck = attachmentChunkSize;
  for await (const buffer of request.iterator({ destroyOnReturn: false })) {
    const offset = length;
    length += buffer.length;
    requireCondition(length <= capacity, 413, 'size');
    if (checkAccess && length >= nextAccessCheck) {
      checkAccess();
      nextAccessCheck = length + attachmentChunkSize;
    }
    if (body) {
      buffer.copy(body, offset);
    } else {
      chunks.push(buffer);
      if (length >= assembleAt) {
        // Defer the full allocation for uploads that stop early.
        body = Buffer.concat(chunks, declaredLength);
        chunks.length = 0;
      }
    }
  }
  if (!useDeclaredLength) return Buffer.concat(chunks, length);
  requireCondition(length === declaredLength, 400, 'format');
  return body;
}

async function readJson(request) {
  requireCondition(/^application\/json(?:\s*;.*)?$/i.test(request.headers['content-type'] ?? ''), 415, 'format');
  const raw = await readBytes(request, maxJson);
  let value;
  try {
    value = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new HttpError(400, 'format');
  }
  requireCondition(value && typeof value === 'object' && !Array.isArray(value), 400, 'format');
  return value;
}

function tokenFrom(request) {
  return /(?:^|;\s*)chat_session=([A-Za-z0-9_-]{43})(?=;|$)/.exec(request.headers.cookie ?? '')?.[1];
}

function setSession(response, token) {
  response.setHeader('Set-Cookie', `${cookieName}=${token || ''}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? 43_200 : 0}`);
}

function logoutTarget(token) {
  return createHash('sha256').update('chat-logout-target:').update(token).digest('hex').slice(0, 32);
}

function requireViewSession(expected, token) {
  if (expected === undefined || expected === null) return;
  requireCondition(typeof expected === 'string' && /^[a-f0-9]{32}$/.test(expected), 400, 'format');
  requireCondition(expected === logoutTarget(token), 409, 'session_changed');
}

function requireUser(token) {
  const user = token && store.session(token);
  requireCondition(user, 401, 'login');
  return user;
}

function requireChannelSession(token, channel) {
  const user = requireUser(token);
  requireCondition(store.isMember(channel, user.id), 404, 'channel');
  return user;
}

function stopSessionDownloads(token) {
  for (const download of activeDownloads.get(token)?.downloads.keys() ?? []) download.abort();
}

function scheduleDownloadExpiry(token, session, expiresAt) {
  const remaining = expiresAt - Date.now();
  session.expiryTimer = setTimeout(() => {
    // Recheck the wall clock in case it moved backwards while the timer was pending.
    if (Date.now() < expiresAt) scheduleDownloadExpiry(token, session, expiresAt);
    else stopSessionDownloads(token);
  }, Math.min(remaining, 2 ** 31 - 1)).unref();
}

function logoutSession(token) {
  store.logout(token);
  stopSessionDownloads(token);
}

function stopUserDownloads(userId, { exceptToken, channel } = {}) {
  for (const [token, session] of activeDownloads) {
    if (session.userId !== userId || token === exceptToken) continue;
    for (const [download, attachment] of session.downloads) {
      if (channel === undefined || channel === attachment.channel) download.abort();
    }
  }
}

function stopAttachmentDownloads(fileId) {
  for (const { downloads } of activeDownloads.values()) {
    for (const [download, attachment] of downloads) {
      if (attachment.fileId === fileId) download.abort();
    }
  }
}

function allowAttempt(request, action) {
  const key = `${action}:${request.socket.remoteAddress}`;
  const now = Date.now();
  let entry = attempts.get(key);
  if (!entry || entry.until <= now) {
    requireCondition(attempts.size < 3000 || entry, 429, 'rate');
    entry = { until: now + 300_000, count: 0 };
    attempts.set(key, entry);
  }
  if (entry.count >= (action === 'login' ? 30 : 15)) {
    throw new HttpError(429, 'rate', Math.ceil((entry.until - now) / 1000));
  }
  entry.count++;
}

async function withPasswordWork(operation) {
  requireCondition(authWork < 8, 429, 'busy');
  authWork++;
  try {
    return await operation();
  } finally {
    authWork--;
  }
}

function getInvitees(value, actor, minimum = 1) {
  requireCondition(Array.isArray(value) && value.length >= minimum && value.length <= 50, 400, 'invitees');
  const ids = [...new Set(value.map(normalizeId))];
  requireCondition(ids.every(id => id && id !== actor), 400, 'invitees');
  return ids;
}

function readDirectoryQuery(value) {
  requireCondition(value == null || typeof value === 'string', 400, 'invite_query');
  const query = (value ?? '').trim().toLowerCase();
  requireCondition(/^[a-z0-9._-]{0,32}$/.test(query), 400, 'invite_query');
  return query;
}

function readDirectoryCursor(cursor) {
  const after = cursor == null ? '' : normalizeId(cursor);
  requireCondition(after !== null, 400, 'format');
  return after;
}

function directoryOptions(params) {
  return { query: params.get('query'), after: params.get('after') };
}

function getInviteCandidates(actor, channel, { query, after, selected }) {
  const ids = selected === undefined ? undefined : getInvitees(selected, actor, 0);
  return store.inviteCandidates(actor, channel, readDirectoryQuery(query), readDirectoryCursor(after), ids);
}

function memberPageOptions({ query, after }) {
  return { query: readDirectoryQuery(query), after: readDirectoryCursor(after) };
}

function getMemberPage(channel, options) {
  return store.members(channel, memberPageOptions(options));
}

function getAdminUserPages({ query, pendingAfter: pendingCursor, registeredAfter: registeredCursor }) {
  const registeredAfter = readDirectoryCursor(registeredCursor);
  let pendingAfter = { createdAt: 0, id: '' };
  if (pendingCursor != null) {
    requireCondition(typeof pendingCursor === 'string', 400, 'format');
    const match = /^(\d+):([a-z0-9][a-z0-9._-]{2,31})$/.exec(pendingCursor);
    requireCondition(match, 400, 'format');
    pendingAfter = { createdAt: numericId(match[1], 0), id: match[2] };
  }
  return store.adminUserPages(readDirectoryQuery(query), pendingAfter, registeredAfter);
}

function readChannelTitle(value) {
  const title = typeof value === 'string' ? value.trim() : '';
  requireCondition(title.length > 0 && title.length <= 80, 400, 'title');
  return title;
}

function numericId(value, min = 1) {
  const id = Number(value);
  requireCondition(/^\d+$/.test(value ?? '') && Number.isSafeInteger(id) && id >= min, 400, 'format');
  return id;
}

function uploadName(value) {
  requireCondition(typeof value === 'string' && value.length <= 2048, 400, 'filename');
  let decoded;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    throw new HttpError(400, 'filename');
  }
  const name = normalizeAttachmentName(decoded);
  requireCondition(name !== null, 400, 'filename');
  return name;
}

function disposition(name, mode = 'attachment') {
  const encoded = encodeURIComponent(name).replace(/['()*]/g, character => `%${character.charCodeAt(0).toString(16)}`);
  const asciiName = /^[a-z0-9][a-z0-9._ -]*$/i.test(name) && !/[. ]$/.test(name);
  const extension = /\.[a-z0-9]+$/i.exec(name)?.[0] ?? '';
  const fallback = asciiName ? name : (normalizeAttachmentName(`download${extension}`) ?? 'download');
  return `${mode}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

function matchesMp4Header(bytes) {
  if (bytes.length < 16 || bytes.toString('latin1', 4, 8) !== 'ftyp') return false;
  const boxSize = bytes.readUInt32BE(0);
  if (boxSize < 16 || boxSize > bytes.length || boxSize % 4 !== 0) return false;
  const supportedBrand = /^(?:isom|iso[2-9]|mp4[12]|avc1|M4[AV] )$/;
  if (supportedBrand.test(bytes.toString('latin1', 8, 12))) return true;
  // Compatible brands follow the major brand and the four-byte minor version.
  for (let offset = 16; offset < boxSize; offset += 4) {
    if (supportedBrand.test(bytes.toString('latin1', offset, offset + 4))) return true;
  }
  return false;
}

function matchesPreviewHeader(type, data) {
  const bytes = Buffer.from(data);
  const text = bytes.toString('latin1', 0, 16);
  switch (type) {
    case 'image/png': return text.startsWith('\x89PNG\r\n\x1a\n');
    case 'image/jpeg': return text.startsWith('\xff\xd8\xff');
    case 'image/gif': return text.startsWith('GIF87a') || text.startsWith('GIF89a');
    case 'image/webp': return text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP'
      && ['VP8 ', 'VP8L', 'VP8X'].includes(text.slice(12, 16));
    case 'audio/wav': return text.startsWith('RIFF') && text.slice(8, 12) === 'WAVE';
    case 'audio/mpeg': return (bytes.length >= 10 && text.startsWith('ID3'))
      || (bytes.length >= 4 && bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2
        && (bytes[1] & 0x18) !== 0x08 && (bytes[2] & 0xf0) !== 0xf0 && (bytes[2] & 0x0c) !== 0x0c);
    case 'audio/mp4':
    case 'video/mp4': return matchesMp4Header(bytes);
    default: return false;
  }
}

function attachmentRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header?.trim() ?? '');
  if (!match || (!match[1] && !match[2])) return null;
  const [, first, last] = match;
  const start = first ? Number(first) : Math.max(size - Number(last), 0);
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
  return { start, end };
}

async function* attachmentChunks(content, start, length, token, channel, id, signal) {
  for (let sent = 0; sent < length; sent += downloadChunkSize) {
    // Pace writes to limit how much data can be queued before revocation.
    if (sent > 0) await delay(downloadChunkDelay, undefined, { signal });
    requireChannelSession(token, channel);
    const offset = sent % attachmentReadSize;
    if (sent > 0 && offset === 0) {
      const size = Math.min(length - sent, attachmentReadSize);
      content = store.attachmentContent(channel, id, start + sent + 1, size);
      requireCondition(content?.byteLength === size, 404, 'missing');
    } else {
      requireCondition(store.attachment(channel, id), 404, 'missing');
    }
    yield content.subarray(offset, offset + downloadChunkSize);
  }
}

async function sendAttachment(request, response, channel, id, token, user, preview) {
  const file = store.attachment(channel, id);
  requireCondition(file, 404, 'missing');
  let type = 'application/octet-stream';
  if (preview) {
    const candidate = attachmentPreviewType(file.name);
    requireCondition(candidate && file.size > 0, 415, 'format');
    const prefix = store.attachmentContent(channel, id, 1, Math.min(file.size, 512));
    requireCondition(prefix && matchesPreviewHeader(candidate, prefix), 415, 'format');
    type = candidate;
    response.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; frame-ancestors 'none'");
  }
  const validator = preview ? `preview:${id}` : String(id);
  const etag = `"${createHmac('sha256', attachmentValidatorKey).update(validator).digest('base64url')}"`;
  let range = null;
  if (request.method === 'GET' && (request.headers['if-range'] === undefined || request.headers['if-range'] === etag)) {
    range = attachmentRange(request.headers.range, file.size);
  }
  if (range && range.start > range.end) {
    response.setHeader('Content-Range', `bytes */${file.size}`);
    throw new HttpError(416, 'range');
  }
  const length = range ? range.end - range.start + 1 : file.size;
  const start = range?.start ?? 0;
  const readSize = Math.min(length, attachmentReadSize);
  const readStart = range || readSize < length ? start + 1 : null;
  const content = request.method === 'GET'
    ? store.attachmentContent(channel, id, readStart, readSize)
    : undefined;
  if (request.method === 'GET') requireCondition(content?.byteLength === readSize, 404, 'missing');
  if (range) response.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${file.size}`);
  response.writeHead(range ? 206 : 200, {
    'Accept-Ranges': 'bytes',
    'Content-Type': type,
    'Content-Disposition': disposition(file.name, preview ? 'inline' : 'attachment'),
    'Content-Length': length,
    ETag: etag,
  });
  if (content && content.byteLength > downloadChunkSize) {
    const download = new AbortController();
    let session = activeDownloads.get(token);
    if (!session) {
      session = { userId: user.id, downloads: new Map() };
      activeDownloads.set(token, session);
      scheduleDownloadExpiry(token, session, user.expiresAt);
    }
    session.downloads.set(download, { channel, fileId: id });
    try {
      await pipeline(Readable.from(attachmentChunks(content, start, length, token, channel, id, download.signal), {
        objectMode: false,
        highWaterMark: downloadChunkSize,
      }), response, { signal: download.signal });
    } finally {
      session.downloads.delete(download);
      if (session.downloads.size === 0) {
        clearTimeout(session.expiryTimer);
        activeDownloads.delete(token);
      }
    }
    return;
  }
  return response.end(content);
}

function submissionId(request) {
  const key = request.headers['idempotency-key'];
  requireCondition(key === undefined || /^[a-f0-9]{32}$/.test(key), 400, 'format');
  return key;
}

function sendSubmission(response, result) {
  requireCondition(result?.error !== 'channel', 404, 'channel');
  requireCondition(result?.error !== 'reply_target', 404, 'reply_target');
  requireCondition(result, 409, 'submission');
  json(response, result.created ? 201 : 200, { item: result.item });
}

function sendChannelChange(response, result) {
  const statuses = { channel: 404, missing: 404, forbidden: 403, invitees: 400, channel_manager: 409, manager_target: 409,
    submission: 409, join_unavailable: 404, join_target: 409, reviewed: 409 };
  requireCondition(result === 'ok', statuses[result], result);
  json(response, 200, { ok: true });
}

function sendMessageActivity(response, result) {
  const statuses = { channel: 404, missing: 404, forbidden: 403, message: 400, edit_conflict: 409 };
  if (result.error) throw new HttpError(statuses[result.error], result.error);
  return json(response, 200, result);
}

async function authAction(request, response, action) {
  allowAttempt(request, action);
  const body = await readJson(request);
  const id = normalizeId(body.id);
  const { password } = body;
  requireCondition(id && validPassword(password), action === 'login' ? 401 : 400,
    action === 'login' ? 'credentials' : 'registration');
  const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
  if (action === 'register') {
    requireCondition(fullName.length > 0 && fullName.length <= 80
      && !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(fullName), 400, 'registration_name');
  }
  return withPasswordWork(async () => {
    if (action === 'register') {
      await store.register(id, password, fullName);
      return json(response, 202, { ok: true });
    }
    const previousToken = tokenFrom(request);
    const result = await store.login(id, password, body.totp, previousToken);
    requireCondition(result.status !== 'invalid', 401, 'credentials');
    requireCondition(result.status !== 'totp_required', 401, 'totp_required');
    requireCondition(result.status === 'approved', 403, result.status);
    if (previousToken) stopSessionDownloads(previousToken);
    setSession(response, result.token);
    return json(response, 200, { user: result.user, logoutTarget: logoutTarget(result.token) });
  });
}

async function handle(request, response) {
  for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
  const url = new URL(request.url, 'http://localhost');
  const { pathname: path } = url;
  const { method } = request;
  if (path === '/healthz' && method === 'GET') {
    const ready = store.ready();
    return json(response, ready ? 200 : 503, { ready });
  }
  const asset = assets.get(path);
  if (asset && (method === 'GET' || method === 'HEAD')) {
    if (path === '/') response.setHeader('Content-Security-Policy', `${headers['Content-Security-Policy']}; img-src 'self'; media-src 'self'`);
    response.writeHead(200, { 'Content-Type': asset.type, 'Content-Length': asset.bytes.length });
    return response.end(method === 'GET' ? asset.bytes : undefined);
  }
  requireCondition(path.startsWith('/api/'), 404, 'missing');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  const read = method === 'GET' || method === 'HEAD';
  const site = request.headers['sec-fetch-site'];
  requireCondition(!site || site === 'same-origin' || (read && site === 'none'), 403, 'origin');
  if (!read) requireCondition(request.headers['x-chat-request'] === '1', 403, 'origin');
  if (method === 'POST' && path === '/api/register') return authAction(request, response, 'register');
  if (method === 'POST' && path === '/api/login') return authAction(request, response, 'login');
  if (method === 'POST' && path === '/api/password/reset') {
    allowAttempt(request, 'password_reset');
    const { id: submittedId, code, password } = await readJson(request);
    const id = normalizeId(submittedId);
    requireCondition(validPassword(password), 400, 'password_new');
    requireCondition(id && typeof code === 'string' && /^[A-Za-z0-9_-]{43}$/.test(code), 400, 'reset_code');
    const result = await withPasswordWork(() => store.resetPassword(id, code, password));
    requireCondition(result === 'ok', result === 'password_new' ? 400 : 403, result);
    stopUserDownloads(id);
    return json(response, 200, { ok: true });
  }
  const token = tokenFrom(request);
  if (method === 'POST' && path === '/api/logout') {
    if (token) logoutSession(token);
    setSession(response);
    return json(response, 200, { ok: true });
  }
  if (method === 'POST' && path === '/api/logout/revoke') {
    const { target } = await readJson(request);
    requireCondition(typeof target === 'string' && /^[a-f0-9]{32}$/.test(target), 400, 'format');
    // A delayed sign-out request can arrive after another tab has signed in.
    if (token && logoutTarget(token) === target) logoutSession(token);
    return json(response, 200, { ok: true });
  }
  const user = requireUser(token);
  requireViewSession(request.headers['x-chat-session'], token);
  if (method === 'GET' && path === '/api/me') {
    const identity = { user: { id: user.id, role: user.role }, logoutTarget: logoutTarget(token) };
    const channel = url.searchParams.get('channel');
    if (channel === null) return json(response, 200, identity);
    const after = numericId(url.searchParams.get('withdrawalsAfter') ?? '0', 0);
    const view = store.sessionChannelView(numericId(channel), user.id, after);
    return json(response, 200, { ...identity, channel: view });
  }
  if (method === 'GET' && path === '/api/users') {
    const paged = url.searchParams.has('query') || url.searchParams.has('after');
    return json(response, 200, paged
      ? getInviteCandidates(user.id, null, directoryOptions(url.searchParams))
      : { items: store.availableUsers(user.id) });
  }
  if (method === 'POST' && path === '/api/users') {
    const options = await readJson(request);
    requireUser(token);
    return json(response, 200, getInviteCandidates(user.id, null, options));
  }
  if (method === 'GET' && path === '/api/sessions') {
    const overview = store.sessionOverview(token);
    requireCondition(overview, 401, 'login');
    return json(response, 200, overview);
  }
  if (method === 'POST' && path === '/api/sessions/revoke-others') {
    allowAttempt(request, 'sessions_revoke');
    const { currentPassword } = await readJson(request);
    requireUser(token);
    requireCondition(validPassword(currentPassword), 403, 'password_current');
    const result = await withPasswordWork(() => store.revokeOtherSessions(user.id, token, currentPassword));
    requireCondition(!result.error, result.error === 'login' ? 401 : 403, result.error);
    if (result.revoked) stopUserDownloads(user.id, { exceptToken: token });
    return json(response, 200, result);
  }
  if (method === 'POST' && path === '/api/password/change') {
    allowAttempt(request, 'password_change');
    const { currentPassword, password } = await readJson(request);
    requireUser(token);
    requireCondition(validPassword(currentPassword), 403, 'password_current');
    requireCondition(validPassword(password) && password !== currentPassword, 400, 'password_new');
    const result = await withPasswordWork(() => store.changePassword(user.id, token, currentPassword, password));
    requireCondition(result === 'ok', result === 'login' ? 401 : 403, result);
    stopUserDownloads(user.id);
    setSession(response);
    return json(response, 200, { ok: true });
  }

  if (path.startsWith('/api/admin/')) {
    requireCondition(user.role === 'admin', 403, 'forbidden');
    if (method === 'POST' && path === '/api/admin/channels/search') {
      const { query = '', after = 0 } = await readJson(request);
      requireCondition(requireUser(token).role === 'admin', 403, 'forbidden');
      requireCondition(typeof query === 'string' && query.trim().length <= 80, 400, 'search_query');
      requireCondition(Number.isSafeInteger(after) && after >= 0, 400, 'format');
      return json(response, 200, store.adminChannels(query.trim(), after));
    }
    const channelAdmin = /^\/api\/admin\/channels\/(\d+)\/(member-search|members)(?:\/([a-z0-9._-]+))?$/.exec(path);
    if (channelAdmin) {
      const [, channelValue, resource, targetValue] = channelAdmin;
      const channel = numericId(channelValue);
      if (method === 'POST' && resource === 'member-search' && !targetValue) {
        const options = memberPageOptions(await readJson(request));
        requireCondition(requireUser(token).role === 'admin', 403, 'forbidden');
        const result = store.adminChannelMembers(channel, options);
        requireCondition(result, 404, 'channel');
        return json(response, 200, result);
      }
      if (method === 'POST' && resource === 'members' && !targetValue) {
        const requestId = submissionId(request);
        const { invitees } = await readJson(request);
        requireCondition(requireUser(token).role === 'admin', 403, 'forbidden');
        const result = store.invite(channel, user.id, getInvitees(invitees, user.id), requestId, { siteAdmin: true });
        return sendChannelChange(response, result);
      }
      if (method === 'DELETE' && resource === 'members' && targetValue) {
        const target = normalizeId(targetValue);
        requireCondition(target, 404, 'missing');
        const result = store.removeMember(channel, user.id, target, { siteAdmin: true });
        if (result === 'ok') stopUserDownloads(target, { channel });
        return sendChannelChange(response, result);
      }
    }
    if (method === 'GET' && path === '/api/admin/users') {
      const params = url.searchParams;
      const paged = ['query', 'pendingAfter', 'registeredAfter'].some(param => params.has(param));
      return json(response, 200, paged ? getAdminUserPages({
        query: params.get('query'), pendingAfter: params.get('pendingAfter'), registeredAfter: params.get('registeredAfter'),
      }) : store.adminUsers());
    }
    if (method === 'POST' && path === '/api/admin/users') {
      const options = await readJson(request);
      requireCondition(requireUser(token).role === 'admin', 403, 'forbidden');
      return json(response, 200, getAdminUserPages(options));
    }
    if (method === 'GET' && path === '/api/admin/account-events') {
      const before = url.searchParams.get('before');
      return json(response, 200, store.accountEvents(before === null ? Number.MAX_SAFE_INTEGER : numericId(before)));
    }
    const reset = /^\/api\/admin\/users\/([a-z0-9._-]+)\/password-reset$/.exec(path);
    if (method === 'POST' && reset) {
      const issued = store.issuePasswordReset(user.id, reset[1]);
      requireCondition(issued, 409, 'reset_target');
      return json(response, 201, issued);
    }
    const access = /^\/api\/admin\/users\/([a-z0-9._-]+)\/access$/.exec(path);
    if (method === 'POST' && access) {
      const { suspended } = await readJson(request);
      requireCondition(requireUser(token).role === 'admin', 403, 'forbidden');
      requireCondition(typeof suspended === 'boolean', 400, 'format');
      requireCondition(store.setUserSuspension(user.id, access[1], suspended), 409, 'access_target');
      if (suspended) stopUserDownloads(access[1]);
      return json(response, 200, { ok: true });
    }
    const review = /^\/api\/admin\/users\/([a-z0-9._-]+)$/.exec(path);
    if (method === 'GET' && review) {
      const status = store.adminUserStatus(review[1]);
      requireCondition(status, 404, 'missing');
      return json(response, 200, { status });
    }
    if (method === 'POST' && review) {
      const { decision } = await readJson(request);
      requireCondition(requireUser(token).role === 'admin', 403, 'forbidden');
      requireCondition(['approved', 'rejected'].includes(decision), 400, 'decision');
      requireCondition(store.reviewUser(user.id, review[1], decision), 409, 'reviewed');
      return json(response, 200, { ok: true });
    }
    throw new HttpError(404, 'missing');
  }

  if (method === 'GET' && path === '/api/channel-join') {
    const after = numericId(url.searchParams.get('after') ?? '0', 0);
    return json(response, 200, store.discoverChannels(user.id, after));
  }
  const joinApplication = /^\/api\/channel-join\/(\d+)$/.exec(path);
  if (method === 'POST' && joinApplication) {
    return sendChannelChange(response, store.requestChannelJoin(numericId(joinApplication[1]), user.id));
  }

  if (path === '/api/channels') {
    if (method === 'GET') return sendChannelList(request, response, user, token);
    if (method === 'POST') {
      const requestId = submissionId(request);
      const body = await readJson(request);
      requireUser(token);
      const title = readChannelTitle(body.title);
      const result = store.createChannel(user.id, title, getInvitees(body.invitees, user.id), requestId);
      const errors = { invitees: 400, submission: 409, channel: 404 };
      requireCondition(!result.error, errors[result.error], result.error);
      const { channel, created } = result;
      return json(response, created ? 201 : 200, requestId ? channel : { id: channel.id });
    }
  }

  if (method === 'GET' && path === '/api/channels/creation-status') {
    const requestId = submissionId(request);
    requireCondition(requestId, 400, 'format');
    const result = store.channelCreationStatus(user.id, requestId);
    requireCondition(!result.error, 404, 'channel');
    return json(response, 200, result);
  }

  const memberPath = /^\/api\/channels\/(\d+)\/members\/([a-z0-9._-]+)$/.exec(path);
  if (memberPath && method === 'DELETE') {
    const channel = numericId(memberPath[1]);
    const target = normalizeId(memberPath[2]);
    requireCondition(target, 404, 'missing');
    const result = store.removeMember(channel, user.id, target);
    if (result === 'ok') stopUserDownloads(target, { channel });
    return sendChannelChange(response, result);
  }

  const route = /^\/api\/channels\/(\d+)\/(members|member-search|manager|messages|reactions|files|submission-status|invitation-status|read|search|pins|withdrawals|updates|access-events|invitees|title|join-requests)(?:\/(\d+))?$/.exec(path);
  requireCondition(route, 404, 'missing');
  const [, channelValue, resource, messageValue] = route;
  const channel = numericId(channelValue);
  requireCondition(store.isMember(channel, user.id), 404, 'channel');

  if (resource === 'join-requests') {
    if (method === 'GET' && !messageValue) {
      const after = numericId(url.searchParams.get('after') ?? '0', 0);
      const result = store.channelJoinRequests(channel, user.id, after);
      if (result.error) return sendChannelChange(response, result.error);
      return json(response, 200, result);
    }
    if (method === 'PUT' && !messageValue) {
      const { open } = await readJson(request);
      requireChannelSession(token, channel);
      requireCondition(typeof open === 'boolean', 400, 'format');
      return sendChannelChange(response, store.setChannelJoinReception(channel, user.id, open));
    }
    if (method === 'POST' && messageValue) {
      const { decision } = await readJson(request);
      requireChannelSession(token, channel);
      requireCondition(decision === 'approved' || decision === 'rejected', 400, 'decision');
      return sendChannelChange(response, store.reviewChannelJoin(channel, user.id, numericId(messageValue),
        decision === 'approved'));
    }
  }

  if (method === 'GET' && resource === 'updates' && !messageValue) {
    const after = url.searchParams.get('after');
    const withdrawalsAfter = numericId(url.searchParams.get('withdrawalsAfter'), 0);
    const changesAfter = url.searchParams.get('changesAfter');
    const updates = store.channelUpdates(channel, user.id, after === null ? null : numericId(after, 0), withdrawalsAfter,
      changesAfter === null ? null : numericId(changesAfter, 0));
    requireCondition(updates, 404, 'channel');
    return json(response, 200, updates);
  }

  if (method === 'GET' && resource === 'submission-status' && !messageValue) {
    const requestId = submissionId(request);
    requireCondition(requestId, 400, 'format');
    const messageId = store.submissionMessageId(channel, user.id, requestId);
    const saved = messageId !== null;
    return json(response, 200, saved && url.searchParams.get('include') === 'message' ? { saved, messageId } : { saved });
  }

  if (method === 'GET' && resource === 'invitation-status' && !messageValue) {
    const requestId = submissionId(request);
    requireCondition(requestId, 400, 'format');
    return json(response, 200, { saved: store.hasInvitation(channel, user.id, requestId) });
  }

  if (method === 'PATCH' && resource === 'title' && !messageValue) {
    const { title, previousTitle } = await readJson(request);
    requireChannelSession(token, channel);
    const result = store.renameChannel(channel, user.id, readChannelTitle(previousTitle), readChannelTitle(title));
    if (result.error === 'channel_title_changed') return json(response, 409, result);
    if (result.error) return sendChannelChange(response, result.error);
    return json(response, 200, result);
  }

  if (method === 'GET' && resource === 'invitees' && !messageValue) {
    return json(response, 200, getInviteCandidates(user.id, channel, directoryOptions(url.searchParams)));
  }
  if (method === 'POST' && resource === 'invitees' && !messageValue) {
    const options = await readJson(request);
    requireChannelSession(token, channel);
    return json(response, 200, getInviteCandidates(user.id, channel, options));
  }

  if (method === 'GET' && resource === 'access-events' && !messageValue) {
    const before = url.searchParams.get('before');
    const result = store.channelAccessEvents(channel, user.id, before === null ? Number.MAX_SAFE_INTEGER : numericId(before));
    if (result.error) return sendChannelChange(response, result.error);
    return json(response, 200, result);
  }

  if (method === 'GET' && resource === 'withdrawals' && !messageValue) {
    const after = url.searchParams.get('after');
    return json(response, 200, store.withdrawals(channel, after === null ? 0 : numericId(after, 0)));
  }
  if (method === 'DELETE' && resource === 'messages' && messageValue) {
    const id = numericId(messageValue);
    const result = store.withdrawMessage(channel, user.id, id);
    if (result === 'ok') stopAttachmentDownloads(id);
    return sendChannelChange(response, result);
  }
  if (method === 'PATCH' && resource === 'messages' && messageValue) {
    const { text: submittedText, version } = await readJson(request);
    requireChannelSession(token, channel);
    const text = typeof submittedText === 'string' ? submittedText.trim() : '';
    requireCondition(text.length > 0 && text.length <= 4000, 400, 'message');
    requireCondition(Number.isSafeInteger(version) && version >= 0, 400, 'format');
    return sendMessageActivity(response, store.editMessage(channel, user.id, numericId(messageValue), text, version));
  }
  if (method === 'PUT' && resource === 'reactions' && messageValue) {
    const { kind, selected } = await readJson(request);
    requireChannelSession(token, channel);
    requireCondition(typeof kind === 'string' && Object.hasOwn(reactions, kind) && typeof selected === 'boolean', 400, 'format');
    return sendMessageActivity(response, store.setReaction(channel, user.id, numericId(messageValue), kind, selected));
  }

  if (resource === 'pins') {
    if (method === 'GET' && !messageValue) {
      const before = url.searchParams.get('before');
      return json(response, 200, store.pins(channel, before === null ? Number.MAX_SAFE_INTEGER : numericId(before)));
    }
    if ((method === 'PUT' || method === 'DELETE') && messageValue) {
      return sendChannelChange(response, store.setPin(channel, user.id, numericId(messageValue), method === 'PUT'));
    }
  }

  if (resource === 'search' && method === 'POST' && !messageValue) {
    const body = await readJson(request);
    requireChannelSession(token, channel);
    const { filesOnly = false, from = null, until = null } = body;
    requireCondition(typeof filesOnly === 'boolean' && typeof body.query === 'string', 400, 'search_query');
    const query = body.query.trim();
    const requestedAuthor = body.author ?? null;
    const author = requestedAuthor === null ? null : normalizeId(requestedAuthor);
    requireCondition(requestedAuthor === null || author, 400, 'search_author');
    const byDate = from !== null || until !== null;
    const validTime = time => Number.isSafeInteger(time) && Math.abs(time) <= 8_640_000_000_000_000;
    requireCondition((from === null || validTime(from)) && (until === null || validTime(until))
      && (from === null || until === null || from < until), 400, 'search_dates');
    requireCondition((query || filesOnly || byDate || author) && query.length <= 100, 400, 'search_query');
    if (byDate || author) {
      const before = body.before ?? null;
      requireCondition(before === null || (validTime(before?.createdAt) && Number.isSafeInteger(before?.id) && before.id > 0),
        400, 'format');
      return json(response, 200, store.searchMessagesByTime(channel, { query, before, filesOnly, from, until, author }, user.id));
    }
    const before = body.before ?? Number.MAX_SAFE_INTEGER;
    requireCondition(Number.isSafeInteger(before) && before > 0, 400, 'format');
    return json(response, 200, store.searchMessages(channel, query, before, filesOnly, user.id));
  }

  if (resource === 'read' && method === 'POST' && !messageValue) {
    const { through } = await readJson(request);
    requireChannelSession(token, channel);
    requireCondition(Number.isSafeInteger(through) && through > 0, 400, 'format');
    requireCondition(store.markRead(channel, user.id, through), 404, 'missing');
    return json(response, 200, { ok: true });
  }

  if (method === 'POST' && resource === 'member-search' && !messageValue) {
    const options = await readJson(request);
    requireChannelSession(token, channel);
    return json(response, 200, getMemberPage(channel, options));
  }
  if (resource === 'members' && !messageValue) {
    if (method === 'GET') {
      const paged = url.searchParams.has('query') || url.searchParams.has('after');
      return json(response, 200, paged ? getMemberPage(channel, directoryOptions(url.searchParams)) : store.members(channel));
    }
    if (method === 'POST') {
      const requestId = submissionId(request);
      const { invitees } = await readJson(request);
      requireChannelSession(token, channel);
      return sendChannelChange(response, store.invite(channel, user.id, getInvitees(invitees, user.id), requestId));
    }
  }

  if (resource === 'manager' && method === 'POST' && !messageValue) {
    const { target: submittedTarget } = await readJson(request);
    requireChannelSession(token, channel);
    const target = normalizeId(submittedTarget);
    requireCondition(target, 400, 'format');
    return sendChannelChange(response, store.transferManagement(channel, user.id, target));
  }

  if (resource === 'messages' && !messageValue) {
    if (method === 'GET') {
      const before = url.searchParams.get('before');
      const after = url.searchParams.get('after');
      const around = url.searchParams.get('around');
      const unread = url.searchParams.get('unread');
      const latest = url.searchParams.get('latest');
      requireCondition([before, after, around, unread, latest].filter(value => value !== null).length <= 1, 400, 'format');
      if (unread !== null || latest !== null) {
        requireCondition((unread ?? latest) === '1', 400, 'format');
        const replyTo = url.searchParams.get('replyTo');
        return json(response, 200, store.openHistory(channel, user.id, replyTo === null ? null : numericId(replyTo), latest !== null));
      }
      if (around !== null) {
        const context = store.messageContext(channel, numericId(around), user.id);
        requireCondition(context, 404, 'missing');
        return json(response, 200, context);
      }
      return json(response, 200, store.messages(channel,
        before === null ? Number.MAX_SAFE_INTEGER : numericId(before),
        after === null ? null : numericId(after, 0), user.id));
    }
    if (method === 'POST') {
      const requestId = submissionId(request);
      const body = await readJson(request);
      requireChannelSession(token, channel);
      const message = typeof body.text === 'string' ? body.text.trim() : '';
      requireCondition(message.length > 0 && message.length <= 4000, 400, 'message');
      const { replyTo = null } = body;
      requireCondition(replyTo === null || (Number.isSafeInteger(replyTo) && replyTo > 0), 400, 'reply_target');
      return sendSubmission(response, store.submit(channel, user.id, { text: message, requestId, replyTo }));
    }
  }

  if (resource === 'files' && method === 'POST' && !messageValue) {
    requireCondition(request.headers['content-type'] === 'application/octet-stream', 415, 'format');
    const requestId = submissionId(request);
    const name = uploadName(request.headers['x-chat-filename']);
    if (uploads >= 4) throw new HttpError(429, 'busy', 2);
    uploads++;
    try {
      const bytes = await readBytes(request, maxFile, () => {
        try {
          requireChannelSession(token, channel);
        } catch (error) {
          response.setHeader('Connection', 'close');
          throw error;
        }
      });
      requireChannelSession(token, channel);
      return sendSubmission(response, store.submit(channel, user.id, { file: { name, bytes }, requestId }));
    } finally {
      uploads--;
    }
  }
  if (resource === 'files' && (method === 'GET' || method === 'HEAD') && messageValue) {
    requireViewSession(url.searchParams.get('session'), token);
    return sendAttachment(request, response, channel, numericId(messageValue), token, user, url.searchParams.get('preview') === '1');
  }
  throw new HttpError(404, 'missing');
}

function respond(request, response) {
  handle(request, response).catch(error => {
    if (response.destroyed || response.headersSent) return response.destroy();
    if (error instanceof HttpError) {
      if (error.status === 413) response.setHeader('Connection', 'close');
      if (error.retryAfter !== undefined) response.setHeader('Retry-After', error.retryAfter);
      return json(response, error.status, { error: error.message });
    }
    if (isStorageFull(error)) {
      console.error('SQLite storage is full.');
      return json(response, 507, { error: 'storage_full' });
    }
    console.error('Request failed with an internal error.');
    return json(response, 500, { error: 'server' });
  });
}

const server = createServer({ requestTimeout: 60_000, headersTimeout: 15_000 }, respond);
server.on('checkContinue', (request, response) => {
  // Send the interim response only once the handler is ready to read the body.
  pendingContinue.set(request, response);
  respond(request, response);
});

const cleanup = setInterval(() => {
  const now = Date.now();
  for (const [key, value] of attempts) {
    if (value.until <= now) attempts.delete(key);
  }
  try {
    store.cleanExpiredAuth();
  } catch (error) {
    if (!isStorageFull(error)) throw error;
    console.error('SQLite storage is full. Expired authentication data cleanup will retry.');
  }
}, 60_000).unref();

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    clearInterval(cleanup);
    server.close(() => store.close());
  });
}
server.listen(port, host, () => console.log(`Listening on ${host}:${server.address().port}`));
