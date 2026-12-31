import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readdir, readFile, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { backup as sqliteBackup, DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { TOTP } from 'otpauth';
import { nextAdminTotp, password, start } from '../test-support/app.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function request(url, path, { cookie, status = 200, json, method = json === undefined ? 'GET' : 'POST',
  body, headers = {}, csrf = true } = {}) {
  const response = await fetch(url + path, {
    method,
    headers: {
      ...(cookie && { Cookie: cookie }),
      ...(method !== 'GET' && csrf && { 'X-Chat-Request': '1' }),
      ...(json !== undefined && { 'Content-Type': 'application/json' }),
      ...headers,
    },
    body: body ?? (json === undefined ? undefined : JSON.stringify(json)),
    signal: AbortSignal.timeout(8000),
  });
  assert.equal(response.status, status, `${method} ${path}`);
  const payload = response.headers.get('Content-Type')?.startsWith('application/json')
    ? await response.json() : Buffer.from(await response.arrayBuffer());
  return { response, payload };
}

async function login(url, id, status = 200, wrongPassword = password) {
  const json = { id, password: wrongPassword };
  if (id === 'admin' && status === 200) json.totp = nextAdminTotp(url);
  const { response, payload } = await request(url, '/api/login', { json, status });
  if (status === 200) {
    const rawCookie = response.headers.get('Set-Cookie');
    assert.match(rawCookie, /HttpOnly; SameSite=Strict/);
    return rawCookie.split(';')[0];
  }
  assert.equal(response.headers.get('Set-Cookie'), null);
  return payload.error;
}

async function databaseCommand(directory, command, input, ...args) {
  const child = spawn(process.execPath, ['database.js', command, ...args], {
    cwd: root, env: { ...process.env, CHAT_DATA_DIR: directory }, stdio: 'pipe',
  });
  const chunks = [];
  const errors = [];
  child.stdout.on('data', chunk => chunks.push(chunk));
  child.stderr.on('data', chunk => errors.push(chunk));
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  const [code] = await once(child, 'close');
  return { code, output: Buffer.concat(chunks), error: Buffer.concat(errors).toString() };
}

test('application names are required and available only in the pending admin directory', async t => {
  const directory = await mkdtemp(resolve(tmpdir(), 'chat-application-'));
  let app;
  let restored;
  t.after(async () => {
    if (app) await app.stop();
    if (restored) await restored.stop();
    await rm(directory, { recursive: true, force: true });
  });
  app = await start(directory, true);
  const { url } = app;
  const id = 'applicant';
  for (const fullName of [undefined, '　 ', 42, 'あ'.repeat(81), '山田\n花子']) {
    const reply = await request(url, '/api/register', { json: { id, password, fullName }, status: 400 });
    assert.deepEqual(reply.payload, { error: 'registration_name' });
  }

  const admin = await login(url, 'admin');
  const directoryPath = '/api/admin/users';
  assert.deepEqual((await request(url, directoryPath, { cookie: admin })).payload.pending, []);
  const register = fullName => request(url, '/api/register', { json: { id, password, fullName }, status: 202 });
  await register('　山田 花子　');
  await register('別の氏名');
  assert.equal(await login(url, id, 403), 'pending');
  await request(url, directoryPath, { status: 401 });
  for (const path of [directoryPath, `${directoryPath}?query=applicant`]) {
    const { pending } = (await request(url, path, { cookie: admin })).payload;
    assert.equal(pending.length, 1);
    assert.equal(pending[0].id, id);
    assert.equal(pending[0].fullName, '山田 花子');
  }
  const snapshot = await databaseCommand(directory, 'backup');
  assert.equal(snapshot.code, 0, snapshot.error);
  const target = resolve(directory, 'restored');
  const restore = await databaseCommand(target, 'restore', snapshot.output);
  assert.equal(restore.code, 0, restore.error);
  restored = await start(target, false);
  const restoredAdmin = await login(restored.url, 'admin');
  const restoredQueue = await request(restored.url, directoryPath, { cookie: restoredAdmin });
  assert.equal(restoredQueue.payload.pending[0].fullName, '山田 花子');

  await request(url, `${directoryPath}/${id}`, { cookie: admin, json: { decision: 'approved' } });
  const member = await login(url, id);
  await request(url, directoryPath, { cookie: member, status: 403 });
  assert.deepEqual((await request(url, '/api/me', { cookie: member })).payload.user, { id, role: 'member' });
  const { pending, registered } = (await request(url, directoryPath, { cookie: admin })).payload;
  assert.deepEqual(pending, []);
  assert.equal(Object.hasOwn(registered.find(user => user.id === id), 'fullName'), false);
});

test('approval, membership, file integrity, history pagination, logout and persistence', { timeout: 25_000 }, async t => {
  const temp = resolve(root, 'data', '.test');
  await mkdir(temp, { recursive: true });
  const directory = await mkdtemp(resolve(temp, 'chat-'));
  let app;
  let restored;
  t.after(async () => {
    if (app) await app.stop();
    if (restored) await restored.stop();
    await rm(directory, { recursive: true, force: true });
  });

  app = await start(directory, true);
  const { url } = app;
  const health = await request(url, '/healthz');
  assert.deepEqual(health.payload, { ready: true });
  assert.equal(health.response.headers.get('Cache-Control'), 'no-store');
  const admin = await login(url, 'admin');
  await request(url, '/api/channels', { status: 401 });
  for (const id of ['alice', 'bob', 'carol', 'dana', 'rejected']) {
    await request(url, '/api/register', { json: { id, password, fullName: '検証用職員' }, status: 202 });
  }
  assert.equal(await login(url, 'alice', 403), 'pending');
  assert.equal(await login(url, 'alice', 401, 'wrong-test-password'), 'credentials');
  const pending = await request(url, '/api/admin/users', { cookie: admin });
  assert.equal(pending.payload.pending.length, 5);
  for (const id of ['alice', 'bob', 'carol', 'dana']) {
    await request(url, `/api/admin/users/${id}`, { cookie: admin, json: { decision: 'approved' } });
  }
  await request(url, '/api/admin/users/rejected', { cookie: admin, json: { decision: 'rejected' } });
  assert.deepEqual((await request(url, '/api/admin/users/rejected', { cookie: admin })).payload, { status: 'rejected' });
  assert.equal(await login(url, 'rejected', 403), 'rejected');
  await request(url, '/api/admin/users/alice', { cookie: admin, json: { decision: 'rejected' }, status: 409 });
  const alice = await login(url, 'alice');
  const bob = await login(url, 'bob');
  const carol = await login(url, 'carol');
  const dana = await login(url, 'dana');
  await request(url, '/api/admin/users', { cookie: alice, status: 403 });
  await request(url, '/api/admin/users/rejected', { cookie: alice, json: { decision: 'approved' }, status: 403 });
  await request(url, '/api/channels', { cookie: alice, json: { title: '業務連絡', invitees: ['rejected'] }, status: 400 });
  await request(url, '/api/channels', { cookie: alice, json: { title: '業務連絡', invitees: ['bob'] }, csrf: false, status: 403 });
  const { payload: { id } } = await request(url, '/api/channels', { cookie: alice, json: { title: '業務連絡', invitees: ['bob'] }, status: 201 });
  const base = `/api/channels/${id}`;
  for (const outsider of [carol, dana, admin]) {
    assert.equal((await request(url, '/api/channels', { cookie: outsider })).payload.items.length, 0);
    await request(url, `${base}/messages`, { cookie: outsider, status: 404 });
    await request(url, `${base}/messages`, { cookie: outsider, json: { text: '投稿不可' }, status: 404 });
    await request(url, `${base}/members`, { cookie: outsider, json: { invitees: ['carol'] }, status: 404 });
  }

  const firstText = '夜間当番への引き継ぎ';
  await request(url, `${base}/messages`, { cookie: alice, json: { text: firstText }, status: 201 });
  await request(url, `${base}/members`, { cookie: bob, json: { invitees: ['carol'] } });
  await request(url, `${base}/members`, { cookie: bob, json: { invitees: ['carol'] } });
  const members = await request(url, `${base}/members`, { cookie: carol });
  assert.deepEqual(members.payload.items.map(member => member.id), ['alice', 'bob', 'carol']);
  assert.equal((await request(url, `${base}/messages`, { cookie: carol })).payload.items[0].text, firstText);

  const bytes = Buffer.from([0, 255, 42, 128, 37, 10]);
  const name = '引き継ぎ.bin';
  const uploaded = await request(url, `${base}/files`, {
    method: 'POST', cookie: bob, body: bytes, status: 201,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': encodeURIComponent(name) },
  });
  const file = `${base}/files/${uploaded.payload.item.id}`;
  for (const outsider of [dana, admin]) await request(url, file, { cookie: outsider, status: 404 });
  const downloaded = await request(url, file, { cookie: carol });
  assert.deepEqual(downloaded.payload, bytes);
  assert.match(downloaded.response.headers.get('Content-Disposition'), /^attachment; filename="download\.bin"; filename\*=UTF-8''/);
  assert.match(downloaded.response.headers.get('Content-Disposition'), new RegExp(encodeURIComponent(name)));
  assert.equal(downloaded.response.headers.get('Content-Type'), 'application/octet-stream');
  assert.equal(downloaded.response.headers.get('Cache-Control'), 'no-store');

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1YoAAAAASUVORK5CYII=', 'base64');
  const wav = Buffer.from('524946462600000057415645666d74201000000001000100401f0000401f00000100080064617461010000008000', 'hex');
  for (const [filename, contents] of [['確認.png', png], ['確認.wav', wav]]) {
    const result = await request(url, `${base}/files`, {
      method: 'POST', cookie: carol, body: contents, status: 201,
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': encodeURIComponent(filename) },
    });
    const returned = await request(url, `${base}/files/${result.payload.item.id}`, { cookie: alice });
    assert.deepEqual(returned.payload, contents);
  }
  const separate = await request(url, '/api/channels', {
    cookie: dana, json: { title: '別の連絡', invitees: ['carol'] }, status: 201,
  });
  await request(url, `/api/channels/${separate.payload.id}/files/${uploaded.payload.item.id}`, { cookie: dana, status: 404 });

  for (let index = 0; index < 50; index++) {
    await request(url, `${base}/messages`, { cookie: alice, json: { text: `連絡 ${index}` }, status: 201 });
  }
  const latest = (await request(url, `${base}/messages`, { cookie: bob })).payload;
  assert.equal(latest.items.length, 50);
  assert.equal(latest.more, true);
  const earlier = (await request(url, `${base}/messages?before=${latest.items[0].id}`, { cookie: bob })).payload;
  assert.deepEqual(earlier.items.map(item => item.text), [firstText, null, null, null]);
  const after = (await request(url, `${base}/messages?after=${latest.items.at(-2).id}`, { cookie: bob })).payload;
  assert.deepEqual(after.items.map(item => item.text), ['連絡 49']);

  const snapshot = await databaseCommand(directory, 'backup');
  assert.equal(snapshot.code, 0, snapshot.error);
  assert.equal(snapshot.output.subarray(0, 16).toString(), 'SQLite format 3\0');
  const refusal = await databaseCommand(directory, 'restore', snapshot.output);
  assert.equal(refusal.code, 1);
  assert.match(refusal.error, /空のボリューム/);
  const target = resolve(directory, 'restore-check');
  const invalid = await databaseCommand(target, 'restore', Buffer.from('invalid backup'));
  assert.equal(invalid.code, 1);
  await assert.rejects(access(resolve(target, 'chat.sqlite')), { code: 'ENOENT' });
  const imported = await databaseCommand(target, 'restore', snapshot.output);
  assert.equal(imported.code, 0, imported.error);
  assert.equal(imported.output.length, 0);
  restored = await start(target, false);
  await request(restored.url, '/api/me', { cookie: carol, status: 401 });
  const restoredCookie = await login(restored.url, 'carol');
  assert.deepEqual((await request(restored.url, `${base}/messages`, { cookie: restoredCookie })).payload, latest);
  assert.deepEqual((await request(restored.url, file, { cookie: restoredCookie })).payload, bytes);

  await request(url, '/api/logout', { method: 'POST', cookie: bob });
  await request(url, '/api/me', { cookie: bob, status: 401 });
  await app.stop();
  app = null;
  app = await start(directory, false);
  const restarted = await login(app.url, 'admin');
  assert.ok(restarted);
  assert.deepEqual((await request(app.url, file, { cookie: carol })).payload, bytes);
  const channels = await request(app.url, '/api/channels', { cookie: carol });
  assert.equal(channels.payload.items.find(item => item.id === id).memberCount, 3);
});

test('attachment retries and download headers use the shared filename', { timeout: 15_000 }, async t => {
  const { url, admin } = await startWithMember(t, 'attachment-name-');
  const member = await login(url, 'member');
  const { payload: { id } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '添付名の確認', invitees: ['member'] }, status: 201,
  });
  const room = `/api/channels/${id}`;
  const contents = Buffer.alloc(512 * 1024 + 3, 0x37);
  contents.set([0, 31, 255], contents.length - 3);
  const originalName = ' 合成の当番 👩\u200d⚕️(1).bin ';
  const sharedName = '合成の当番 👩_⚕️(1).bin';
  const upload = (name, status) => request(url, room + '/files', {
    cookie: member, method: 'POST', body: contents, status,
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Chat-Filename': encodeURIComponent(name),
      'Idempotency-Key': 'c'.repeat(32),
    },
  });
  await upload('合'.repeat(86), 400);
  const { payload: created } = await upload(originalName, 201);
  assert.equal(created.item.filename, sharedName);
  const retry = httpRequest(url + room + '/files', {
    method: 'POST', signal: AbortSignal.timeout(8000),
    headers: { Cookie: member, 'X-Chat-Request': '1', 'Content-Type': 'application/octet-stream',
      'X-Chat-Filename': encodeURIComponent(sharedName), 'Idempotency-Key': 'c'.repeat(32), 'Transfer-Encoding': 'chunked' },
  });
  const received = once(retry, 'response');
  retry.write(contents.subarray(0, 300 * 1024));
  retry.end(contents.subarray(300 * 1024));
  const [retried] = await received;
  assert.equal(retried.statusCode, 200);
  let retriedBody = '';
  retried.setEncoding('utf8');
  for await (const piece of retried) retriedBody += piece;
  assert.deepEqual(JSON.parse(retriedBody), created);
  const file = `${room}/files/${created.item.id}`;
  const head = (await request(url, file, { cookie: admin, method: 'HEAD' })).response;
  const suggested = head.headers.get('Content-Disposition').split("filename*=UTF-8''")[1];
  assert.equal(decodeURIComponent(suggested), sharedName);
  assert.deepEqual((await request(url, file, { cookie: admin })).payload, contents);
  assert.deepEqual((await request(url, room + '/messages', { cookie: admin })).payload.items, [created.item]);
});

test('repeated submissions keep one copy and reject changes to the original content', { timeout: 15_000 }, async t => {
  const temp = resolve(root, 'data', '.test');
  await mkdir(temp, { recursive: true });
  const directory = await mkdtemp(resolve(temp, 'dedupe-'));
  let app;
  t.after(async () => {
    if (app) await app.stop();
    await rm(directory, { recursive: true, force: true });
  });
  app = await start(directory, true);
  const { url } = app;
  const admin = await login(url, 'admin');
  await request(url, '/api/register', { json: { id: 'alice', password, fullName: '検証用職員' }, status: 202 });
  await request(url, '/api/admin/users/alice', { cookie: admin, json: { decision: 'approved' } });
  const alice = await login(url, 'alice');
  const { payload: { id } } = await request(url, '/api/channels', {
    cookie: alice, json: { title: '連絡', invitees: ['admin'] }, status: 201,
  });
  const base = `/api/channels/${id}`;
  const text = { cookie: alice, json: { text: '同じ投稿' }, headers: { 'Idempotency-Key': '1'.repeat(32) } };

  const responses = await Promise.all([1, 2].map(() => fetch(url + `${base}/messages`, {
    method: 'POST', body: JSON.stringify(text.json), headers: { ...text.headers, Cookie: alice,
      'X-Chat-Request': '1', 'Content-Type': 'application/json' },
  })));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 201]);
  const submitted = await Promise.all(responses.map(response => response.json()));
  assert.equal(submitted[0].item.id, submitted[1].item.id);
  await request(url, `${base}/messages`, { ...text, json: { text: '変更された投稿' }, status: 409 });
  await request(url, `${base}/messages`, { ...text, cookie: admin, status: 201 });

  const file = { cookie: alice, method: 'POST', body: Buffer.from([128, 5, 255]), headers: {
    'Content-Type': 'application/octet-stream', 'X-Chat-Filename': 'test.bin', 'Idempotency-Key': '2'.repeat(32),
  } };
  await request(url, `${base}/files`, { ...file, headers: { ...file.headers, ...text.headers }, status: 409 });
  await request(url, `${base}/files`, { ...file, headers: { ...file.headers, 'Idempotency-Key': 'invalid' }, status: 400 });
  const firstFile = await request(url, `${base}/files`, { ...file, status: 201 });
  await app.stop();
  app = null;
  app = await start(directory, false);
  const repeatFile = await request(app.url, `${base}/files`, file);
  assert.deepEqual(repeatFile.payload, firstFile.payload);
  await request(app.url, `${base}/files`, { ...file, body: Buffer.from([128, 5, 0]), status: 409 });
  const { payload: { items } } = await request(app.url, `${base}/messages`, { cookie: alice });
  assert.equal(items.length, 3);
  const downloaded = await request(app.url, `${base}/files/${firstFile.payload.item.id}`, { cookie: alice });
  assert.deepEqual(downloaded.payload, file.body);
});

test('suspension revokes every session and blocks new access until an administrator resumes it', { timeout: 15_000 }, async t => {
  const temp = resolve(root, 'data', '.test');
  await mkdir(temp, { recursive: true });
  const directory = await mkdtemp(resolve(temp, 'suspension-'));
  let app;
  let restored;
  t.after(async () => {
    if (app) await app.stop();
    if (restored) await restored.stop();
    await rm(directory, { recursive: true, force: true });
  });
  app = await start(directory, true);
  const { url } = app;
  const admin = await login(url, 'admin');
  for (const id of ['alex', 'casey', 'pending']) {
    await request(url, '/api/register', { json: { id, password, fullName: '検証用職員' }, status: 202 });
  }
  const accessState = '/api/admin/users/alex';
  assert.deepEqual((await request(url, accessState, { cookie: admin })).payload, { status: 'pending' });
  for (const id of ['alex', 'casey']) {
    await request(url, `/api/admin/users/${id}`, { cookie: admin, json: { decision: 'approved' } });
  }

  const alex = await login(url, 'alex');
  const alexOtherDevice = await login(url, 'alex');
  const casey = await login(url, 'casey');
  await request(url, accessState, { status: 401 });
  await request(url, accessState, { cookie: casey, status: 403 });
  await request(url, '/api/admin/users/absent', { cookie: admin, status: 404 });
  assert.deepEqual((await request(url, accessState, { cookie: admin })).payload, { status: 'approved' });
  const { payload: { id: channel } } = await request(url, '/api/channels', {
    cookie: casey, json: { title: '引き継ぎ', invitees: ['alex'] }, status: 201,
  });
  const { payload: { id: separateChannel } } = await request(url, '/api/channels', {
    cookie: casey, json: { title: '別のチャンネル', invitees: ['admin'] }, status: 201,
  });
  const file = await request(url, `/api/channels/${channel}/files`, {
    method: 'POST', cookie: alex, body: Buffer.from([0, 42, 255]), status: 201,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': 'note.bin' },
  });
  const filePath = `/api/channels/${channel}/files/${file.payload.item.id}`;
  const access = '/api/admin/users/alex/access';

  await request(url, access, { cookie: casey, json: { suspended: true }, status: 403 });
  await request(url, access, { cookie: admin, json: { suspended: 'true' }, status: 400 });
  await request(url, '/api/admin/users/admin/access', { cookie: admin, json: { suspended: true }, status: 409 });
  await request(url, '/api/admin/users/pending/access', { cookie: admin, json: { suspended: true }, status: 409 });
  for (let repeat = 0; repeat < 2; repeat++) {
    await request(url, access, { cookie: admin, json: { suspended: true } });
  }
  assert.deepEqual((await request(url, accessState, { cookie: admin })).payload, { status: 'suspended' });

  await request(url, '/api/me', { cookie: alex, status: 401 });
  await request(url, filePath, { cookie: alexOtherDevice, status: 401 });
  await request(url, `/api/channels/${channel}/messages`, { cookie: alex, json: { text: '投稿不可' }, status: 401 });
  assert.equal(await login(url, 'alex', 403), 'suspended');
  assert.equal(await login(url, 'alex', 401, 'wrong-test-password'), 'credentials');
  const candidates = await request(url, '/api/users', { cookie: casey });
  assert.deepEqual(candidates.payload.items.map(user => user.id), ['admin']);
  await request(url, '/api/channels', {
    cookie: casey, json: { title: '新規', invitees: ['alex'] }, status: 400,
  });
  await request(url, `/api/channels/${separateChannel}/members`, {
    cookie: casey, json: { invitees: ['alex'] }, status: 400,
  });
  await request(url, `/api/channels/${channel}/messages`, {
    cookie: casey, json: { text: '停止中の連絡' }, status: 201,
  });

  const snapshot = await databaseCommand(directory, 'backup');
  assert.equal(snapshot.code, 0, snapshot.error);
  const restoredDirectory = resolve(directory, 'suspended-backup');
  const imported = await databaseCommand(restoredDirectory, 'restore', snapshot.output);
  assert.equal(imported.code, 0, imported.error);
  restored = await start(restoredDirectory, false);
  assert.equal(await login(restored.url, 'alex', 403), 'suspended');

  await app.stop();
  app = null;
  app = await start(directory, false);
  const adminList = await request(app.url, '/api/admin/users', { cookie: admin });
  assert.equal(adminList.payload.registered.find(user => user.id === 'alex').suspended, true);
  assert.equal(await login(app.url, 'alex', 403), 'suspended');
  await request(app.url, access, { cookie: admin, json: { suspended: false } });
  assert.deepEqual((await request(app.url, accessState, { cookie: admin })).payload, { status: 'approved' });
  await request(app.url, '/api/me', { cookie: alex, status: 401 });
  await request(app.url, '/api/me', { cookie: alexOtherDevice, status: 401 });
  const newSession = await login(app.url, 'alex');
  const history = await request(app.url, `/api/channels/${channel}/messages`, { cookie: newSession });
  assert.deepEqual(history.payload.items.map(item => item.text), [null, '停止中の連絡']);
  const downloaded = await request(app.url, filePath, { cookie: newSession });
  assert.deepEqual(downloaded.payload, Buffer.from([0, 42, 255]));
  const newCandidates = await request(app.url, '/api/users', { cookie: casey });
  assert.deepEqual(newCandidates.payload.items.map(user => user.id), ['admin', 'alex']);
});

async function startWithMember(t, prefix) {
  const temp = resolve(root, 'data', '.test');
  await mkdir(temp, { recursive: true });
  const directory = await mkdtemp(resolve(temp, prefix));
  const app = await start(directory, true);
  t.after(async () => {
    await app.stop();
    await rm(directory, { recursive: true, force: true });
  });
  const admin = await login(app.url, 'admin');
  await request(app.url, '/api/register', { json: { id: 'member', password, fullName: '検証用職員' }, status: 202 });
  await request(app.url, '/api/admin/users/member', { cookie: admin, json: { decision: 'approved' } });
  return { directory, url: app.url, admin };
}

test('channel join requests expose only open channel titles and grant access only on current manager approval', async t => {
  const { directory, url, admin } = await startWithMember(t, 'join-requests-');
  for (const id of ['peer', 'applicant']) {
    await request(url, '/api/register', { json: { id, password, fullName: '検証用職員' }, status: 202 });
    await request(url, `/api/admin/users/${id}`, { cookie: admin, json: { decision: 'approved' } });
  }
  const owner = await login(url, 'member');
  const peer = await login(url, 'peer');
  const applicant = await login(url, 'applicant');
  const create = async title => (await request(url, '/api/channels', {
    cookie: owner, json: { title, invitees: ['peer'] }, status: 201,
  })).payload.id;
  const open = await create('申請できる連絡');
  const closed = await create('非公開の連絡');
  const room = `/api/channels/${open}`;
  const directoryPath = '/api/channel-join';
  const reviews = `${room}/join-requests`;
  const text = '申請前からある合成本文';
  const bytes = Buffer.from([2, 0, 4, 255]);
  await request(url, `${room}/messages`, { cookie: owner, json: { text }, status: 201 });
  const { payload: attachment } = await request(url, `${room}/files`, {
    cookie: owner, method: 'POST', body: bytes, status: 201,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': 'test.bin' },
  });
  const file = `${room}/files/${attachment.item.id}`;
  const setReception = (cookie, open, status = 200) => request(url, reviews, { cookie, method: 'PUT', json: { open }, status });
  const apply = (id, status = 200) => request(url, `${directoryPath}/${id}`, { cookie: applicant, method: 'POST', status });
  const readJoinListing = async (path, cookie, status = 200) => {
    const { response, payload } = await request(url, path, { cookie, status });
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
    return payload;
  };
  const discover = (cookie = applicant) => readJoinListing(directoryPath, cookie);
  const pending = cookie => readJoinListing(reviews, cookie);
  const review = (cookie, id, decision, status = 200) =>
    request(url, `${reviews}/${id}`, { cookie, json: { decision }, status });
  const assertProtected = async () => {
    await request(url, `${room}/messages`, { cookie: applicant, status: 404 });
    await request(url, file, { cookie: applicant, status: 404 });
    await request(url, `${file}?preview=1`, { cookie: applicant, headers: { Range: 'bytes=0-1' }, status: 404 });
    assert.equal((await request(url, `/api/me?channel=${open}`, { cookie: applicant })).payload.channel, null);
  };

  await readJoinListing(directoryPath, undefined, 401);
  assert.deepEqual(await discover(), { items: [], after: null });
  await setReception(peer, true, 403);
  await setReception(owner, true);
  assert.deepEqual(await discover(), { items: [{ id: open, title: '申請できる連絡', requested: false }], after: null });
  assert.deepEqual(await discover(peer), { items: [], after: null });
  await apply(closed, 404);
  await apply(open);
  await apply(open);
  assert.equal((await discover()).items[0].requested, true);
  await assertProtected();

  const { items } = await pending(owner);
  assert.equal(items.length, 1);
  const [first] = items;
  assert.equal(first.userId, 'applicant');
  await request(url, `/api/channels/${closed}/join-requests/${first.id}`, {
    cookie: owner, json: { decision: 'approved' }, status: 409,
  });
  assert.deepEqual((await pending(owner)).items, [first]);
  await request(url, `/api/channels/${closed}/messages`, { cookie: applicant, status: 404 });
  await readJoinListing(reviews, applicant, 404);
  await readJoinListing(reviews, admin, 404);
  await readJoinListing(reviews, peer, 403);
  await review(peer, first.id, 'approved', 403);
  await review(owner, first.id, 'rejected');
  assert.equal((await discover()).items[0].requested, false);
  await apply(open);
  const [second] = (await pending(owner)).items;
  assert.ok(second.id > first.id);
  await review(owner, first.id, 'approved', 409);
  await assertProtected();

  await setReception(owner, false);
  assert.deepEqual(await discover(), { items: [], after: null });
  await apply(open, 404);
  assert.deepEqual(await pending(owner), { open: false, items: [second], after: null });
  const backup = await databaseCommand(directory, 'backup');
  assert.equal(backup.code, 0, backup.error);
  assert.equal((await databaseCommand(directory, 'verify', backup.output)).code, 0);

  await request(url, `${room}/manager`, { cookie: owner, json: { target: 'peer' } });
  await review(owner, second.id, 'approved', 403);
  await review(peer, second.id, 'approved');
  const { payload: history } = await request(url, `${room}/messages?latest=1`, { cookie: applicant });
  assert.ok(history.items.some(item => item.text === text));
  assert.deepEqual((await request(url, file, { cookie: applicant })).payload, bytes);
  assert.deepEqual((await pending(peer)).items, []);

  await request(url, `${room}/members/applicant`, { cookie: peer, method: 'DELETE' });
  await review(peer, second.id, 'approved', 409);
  await assertProtected();

  await setReception(peer, true);
  await apply(open);
  await request(url, `${room}/members`, { cookie: owner, json: { invitees: ['applicant'] } });
  assert.deepEqual((await pending(peer)).items, []);
  assert.deepEqual(await discover(), { items: [], after: null });
});

test('attachment ranges resume only with current access and a matching validator', { timeout: 20_000 }, async t => {
  const { url, admin } = await startWithMember(t, 'resume-attachment-');
  const member = await login(url, 'member');
  const { payload: { logoutTarget } } = await request(url, '/api/me', { cookie: member });
  const { payload: { id } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '再開の確認', invitees: ['member'] }, status: 201,
  });
  const { payload: { item } } = await request(url, `/api/channels/${id}/files`, {
    cookie: admin, method: 'POST', body: Buffer.from([0, 255, 20, 42, 1, 3]), status: 201,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': 'resume.bin' },
  });
  const file = `/api/channels/${id}/files/${item.id}`;
  const link = `${file}?session=${logoutTarget}`;
  const full = await request(url, link, { cookie: member });
  const etag = full.response.headers.get('ETag');
  const disposition = full.response.headers.get('Content-Disposition');
  assert.match(etag, /^"[a-zA-Z0-9_-]+"$/);
  assert.match(disposition, /^attachment; filename="resume\.bin"; filename\*=UTF-8''resume\.bin$/);
  assert.equal(full.response.headers.get('Accept-Ranges'), 'bytes');
  assert.deepEqual(full.payload, Buffer.from([0, 255, 20, 42, 1, 3]));
  const head = await request(url, link, { cookie: member, method: 'HEAD', headers: { Range: 'bytes=0-2' } });
  assert.equal(head.payload.length, 0);
  assert.equal(head.response.headers.get('ETag'), etag);
  assert.equal(head.response.headers.get('Content-Length'), '6');
  assert.equal(head.response.headers.get('Content-Disposition'), disposition);
  assert.equal(head.response.headers.get('Content-Range'), null);

  for (const [range, start, end] of [['bytes=1-3', 1, 3], ['bytes=3-', 3, 5], ['bytes=-2', 4, 5], ['bytes=4-99', 4, 5]]) {
    const part = await request(url, link, { cookie: member, status: 206, headers: { Range: range, 'If-Range': etag } });
    assert.equal(part.response.headers.get('Content-Range'), `bytes ${start}-${end}/6`);
    assert.equal(part.response.headers.get('Content-Length'), String(end - start + 1));
    assert.equal(part.response.headers.get('Cache-Control'), 'no-store');
    assert.equal(part.response.headers.get('ETag'), etag);
    assert.equal(part.response.headers.get('Content-Disposition'), disposition);
    assert.deepEqual(part.payload, full.payload.subarray(start, end + 1));
  }
  for (const range of ['bytes=6-', 'bytes=-0', 'bytes=3-1']) {
    const invalid = await request(url, link, { cookie: member, status: 416, headers: { Range: range } });
    assert.equal(invalid.response.headers.get('Content-Range'), 'bytes */6');
    assert.equal(invalid.payload.error, 'range');
  }
  for (const headers of [{ Range: 'bytes=1-2,4-5' }, { Range: 'bytes=2-', 'If-Range': '"previous-file"' }]) {
    const fallback = await request(url, link, { cookie: member, headers });
    assert.equal(fallback.response.headers.get('Content-Range'), null);
    assert.deepEqual(fallback.payload, full.payload);
  }

  const resume = { Range: 'bytes=3-', 'If-Range': etag };
  const anonymous = await request(url, link, { status: 401, headers: resume });
  assert.equal(anonymous.response.headers.get('Content-Range'), null);
  assert.equal(anonymous.response.headers.get('ETag'), null);
  const other = await login(url, 'member');
  await request(url, link, { cookie: other, status: 409, headers: resume });
  await request(url, `/api/channels/${id}/members/member`, { cookie: admin, method: 'DELETE' });
  const removed = await request(url, link, { cookie: member, status: 404, headers: resume });
  assert.equal(removed.response.headers.get('Content-Range'), null);
  assert.equal(removed.response.headers.get('ETag'), null);
  await request(url, `/api/channels/${id}/messages/${item.id}`, { cookie: admin, method: 'DELETE' });
  await request(url, file, { cookie: admin, status: 404, headers: resume });
});

test('attachment preview checks the format and uses the same membership and session as downloads', { timeout: 15_000 }, async t => {
  const { url, admin } = await startWithMember(t, 'preview-attachment-');
  const member = await login(url, 'member');
  const { payload: { logoutTarget } } = await request(url, '/api/me', { cookie: member });
  const { payload: { id } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '添付のプレビュー', invitees: ['member'] }, status: 201,
  });
  const files = `/api/channels/${id}/files`;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQbPgPAAI2AZEYmD8xAAAAAElFTkSuQmCC', 'base64');
  const upload = async (name, body) => {
    const { payload: { item } } = await request(url, files, {
      cookie: admin, method: 'POST', body, status: 201,
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': name },
    });
    return `${files}/${item.id}`;
  };
  const file = await upload('preview.png', png);
  const preview = `${file}?session=${logoutTarget}&preview=1`;
  const result = await request(url, preview, { cookie: member });
  assert.equal(result.response.headers.get('Content-Type'), 'image/png');
  assert.match(result.response.headers.get('Content-Disposition'), /^inline;/);
  assert.match(result.response.headers.get('Content-Security-Policy'), /^sandbox; default-src 'none'/);
  assert.equal(result.response.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(result.response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(result.payload, png);

  const partial = await request(url, preview, { cookie: member, status: 206, headers: { Range: 'bytes=8-11' } });
  assert.equal(partial.response.headers.get('Content-Range'), `bytes 8-11/${png.length}`);
  assert.deepEqual(partial.payload, png.subarray(8, 12));
  const download = await request(url, file, { cookie: member });
  assert.equal(download.response.headers.get('Content-Type'), 'application/octet-stream');
  assert.match(download.response.headers.get('Content-Disposition'), /^attachment;/);
  assert.notEqual(download.response.headers.get('ETag'), result.response.headers.get('ETag'));
  assert.deepEqual(download.payload, png);

  const binary = Buffer.from([1, 2, 3, 4]);
  for (const [name, bytes] of [['mislabeled.png', binary], ['file.bin', png], ['file.svg', Buffer.from('<svg/>')]]) {
    const unsupported = await upload(name, bytes);
    const rejected = await request(url, `${unsupported}?preview=1`, { cookie: member, status: 415 });
    assert.equal(rejected.response.headers.get('Content-Disposition'), null);
    assert.deepEqual((await request(url, unsupported, { cookie: member })).payload, bytes);
  }

  await request(url, preview, { status: 401 });
  const otherSession = await login(url, 'member');
  await request(url, preview, { cookie: otherSession, status: 409 });
  await request(url, `/api/channels/${id}/members/member`, { cookie: admin, method: 'DELETE' });
  await request(url, preview, { cookie: member, status: 404, headers: { Range: 'bytes=8-11' } });
});

async function prepareDownloadRevocation(t, invitees = ['member']) {
  const { directory, url, admin } = await startWithMember(t, 'stream-attachment-');
  for (const id of invitees.filter(id => id !== 'member')) {
    await request(url, '/api/register', { json: { id, password, fullName: '検証用職員' }, status: 202 });
    await request(url, `/api/admin/users/${id}`, { cookie: admin, json: { decision: 'approved' } });
  }
  const content = Buffer.alloc(16 * 1024 * 1024, 0x5a);
  for (let offset = 0; offset < content.length; offset += 256 * 1024) {
    content.writeUInt32LE(offset, offset);
  }
  return createDownloadChannel({ directory, url, admin, content }, '受信中のアクセス変更', invitees);
}

async function createDownloadChannel(fixture, title, invitees) {
  const { url, admin } = fixture;
  const { payload: { id: channel } } = await request(url, '/api/channels', {
    cookie: admin, json: { title, invitees }, status: 201,
  });
  return uploadDownloadAttachment({ ...fixture, channel }, 'large.bin');
}

async function uploadDownloadAttachment(fixture, filename) {
  const { url, admin, channel, content } = fixture;
  const { payload: { item } } = await request(url, `/api/channels/${channel}/files`, {
    cookie: admin, method: 'POST', body: content, status: 201,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': filename },
  });
  return { ...fixture, file: `/api/channels/${channel}/files/${item.id}`, messageId: item.id };
}

async function openAttachmentDownload({ url, file, content }, cookie, signal, start = 0) {
  const headers = { Cookie: cookie };
  if (start) headers.Range = `bytes=${start}-`;
  const response = await fetch(url + file, { headers, signal });
  const length = content.length - start;
  assert.equal(response.status, start ? 206 : 200);
  assert.equal(response.headers.get('Content-Length'), String(length));
  const reader = response.body.getReader();
  const { value } = await reader.read();
  assert(value?.length > 0);
  const first = Buffer.from(value);
  assert.deepEqual(first, content.subarray(start, start + first.length));
  return { reader, first, length };
}

async function assertDownloadInterrupted({ reader, first, length }) {
  let received = first.length;
  await assert.rejects(async () => {
    for (let next = await reader.read(); !next.done; next = await reader.read()) received += next.value.length;
  }, { name: 'TypeError' });
  assert(received < length);
  return received;
}

async function assertDownloadCompleted({ reader, first }, content) {
  const chunks = [first];
  for (let next = await reader.read(); !next.done; next = await reader.read()) chunks.push(next.value);
  assert.deepEqual(Buffer.concat(chunks), content);
}

async function verifyAttachmentDownloadRevocation(t, { revoke, expectedStatus, expectedError }) {
  const fixture = await prepareDownloadRevocation(t);
  const { url, admin, channel, content, file } = fixture;
  const member = await login(url, 'member');
  const download = new AbortController();
  let permittedSession;
  try {
    const signal = AbortSignal.any([download.signal, AbortSignal.timeout(10_000)]);
    const stream = await openAttachmentDownload(fixture, member, signal);
    permittedSession = await revoke({ url, admin, member, channel });
    const received = await assertDownloadInterrupted(stream);
    const denied = await request(url, file, {
      cookie: member, status: expectedStatus, headers: { Range: `bytes=${received}-` },
    });
    assert.deepEqual(denied.payload, { error: expectedError });
    assert.equal(denied.response.headers.get('Content-Range'), null);
  } finally {
    download.abort();
  }

  const endpoint = 9 * 1024 * 1024 + 7;
  const part = await request(url, file, { cookie: permittedSession, status: 206, headers: { Range: `bytes=3-${endpoint}` } });
  assert.equal(part.response.headers.get('Content-Range'), `bytes 3-${endpoint}/${content.length}`);
  assert.deepEqual(part.payload, content.subarray(3, endpoint + 1));
}

test('a large attachment transfer stops after the reader loses channel access', { timeout: 20_000 }, t =>
  verifyAttachmentDownloadRevocation(t, {
    expectedStatus: 404,
    expectedError: 'channel',
    async revoke({ url, admin, channel }) {
      await request(url, `/api/channels/${channel}/members/member`, { cookie: admin, method: 'DELETE' });
      return admin;
    },
  }));

test('a large attachment transfer stops when the downloading session logs out', { timeout: 20_000 }, t =>
  verifyAttachmentDownloadRevocation(t, {
    expectedStatus: 401,
    expectedError: 'login',
    async revoke({ url, member }) {
      const otherSession = await login(url, 'member');
      const { payload: { logoutTarget } } = await request(url, '/api/me', { cookie: member });
      await request(url, '/api/logout/revoke', { cookie: member, json: { target: logoutTarget } });
      return otherSession;
    },
  }));

test('session expiry interrupts all its attachment transfers while another login stays connected', { timeout: 20_000 }, async t => {
  const fixture = await prepareDownloadRevocation(t);
  const { directory, url, content, file } = fixture;
  const [expiring, other] = await Promise.all([login(url, 'member'), login(url, 'member')]);
  const download = new AbortController();
  const signal = AbortSignal.any([download.signal, AbortSignal.timeout(10_000)]);
  const database = new DatabaseSync(resolve(directory, 'chat.sqlite'));
  try {
    const tokenHash = createHash('sha256').update(expiring.slice('chat_session='.length)).digest();
    const result = database.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?')
      .run(Date.now() + 1500, tokenHash);
    assert.equal(result.changes, 1);
  } finally {
    database.close();
  }

  try {
    const [whole, partial, otherStream] = await Promise.all([
      openAttachmentDownload(fixture, expiring, signal),
      openAttachmentDownload(fixture, expiring, signal, 256 * 1024),
      openAttachmentDownload(fixture, other, signal),
    ]);
    await Promise.all([
      assertDownloadInterrupted(whole),
      assertDownloadInterrupted(partial),
      assertDownloadCompleted(otherStream, content),
    ]);
  } finally {
    download.abort();
  }

  const headers = { Range: 'bytes=0-255' };
  const denied = await request(url, file, { cookie: expiring, status: 401, headers });
  assert.deepEqual(denied.payload, { error: 'login' });
  const allowed = await request(url, file, { cookie: other, status: 206, headers });
  assert.deepEqual(allowed.payload, content.subarray(0, 256));
});

test('replacing a login interrupts its attachment transfer and preserves existing logins for both accounts', { timeout: 20_000 }, async t => {
  const fixture = await prepareDownloadRevocation(t, ['member', 'coworker']);
  const { url, content, file } = fixture;
  const [previous, member, coworker] = await Promise.all([
    login(url, 'member'), login(url, 'member'), login(url, 'coworker'),
  ]);
  const download = new AbortController();
  const signal = AbortSignal.any([download.signal, AbortSignal.timeout(10_000)]);
  let replacement;
  try {
    const [previousStream, memberStream, coworkerStream] = await Promise.all([
      openAttachmentDownload(fixture, previous, signal, 256 * 1024),
      openAttachmentDownload(fixture, member, signal),
      openAttachmentDownload(fixture, coworker, signal),
    ]);
    const { response, payload } = await request(url, '/api/login', { cookie: previous, json: { id: 'coworker', password } });
    assert.equal(payload.user.id, 'coworker');
    replacement = response.headers.get('Set-Cookie').split(';')[0];
    assert.notEqual(replacement, previous);
    assert.notEqual(replacement, coworker);
    await Promise.all([
      assertDownloadInterrupted(previousStream),
      assertDownloadCompleted(memberStream, content),
      assertDownloadCompleted(coworkerStream, content),
    ]);
  } finally {
    download.abort();
  }

  const headers = { Range: 'bytes=0-255' };
  const denied = await request(url, file, { cookie: previous, status: 401, headers });
  assert.deepEqual(denied.payload, { error: 'login' });
  const current = await request(url, file, { cookie: replacement, status: 206, headers });
  assert.deepEqual(current.payload, content.subarray(0, 256));
});

test('channel removal interrupts attachment transfers only for the removed member in that channel', { timeout: 20_000 }, async t => {
  const fixture = await prepareDownloadRevocation(t, ['member', 'coworker']);
  const other = await createDownloadChannel(fixture, '引き続き参加中のチャンネル', ['member']);
  const { url, admin, content, channel, file } = fixture;
  const [first, second, coworker] = await Promise.all([
    login(url, 'member'), login(url, 'member'), login(url, 'coworker'),
  ]);
  const download = new AbortController();
  const signal = AbortSignal.any([download.signal, AbortSignal.timeout(10_000)]);
  try {
    const [firstStream, rangeStream, coworkerStream, otherChannelStream] = await Promise.all([
      openAttachmentDownload(fixture, first, signal),
      openAttachmentDownload(fixture, second, signal, 256 * 1024),
      openAttachmentDownload(fixture, coworker, signal),
      openAttachmentDownload(other, first, signal),
    ]);
    await request(url, `/api/channels/${channel}/members/member`, { cookie: admin, method: 'DELETE' });
    await Promise.all([
      assertDownloadInterrupted(firstStream),
      assertDownloadInterrupted(rangeStream),
      assertDownloadCompleted(coworkerStream, content),
      assertDownloadCompleted(otherChannelStream, content),
    ]);
  } finally {
    download.abort();
  }

  const headers = { Range: 'bytes=0-255' };
  for (const cookie of [first, second]) {
    const { payload } = await request(url, file, { cookie, status: 404, headers });
    assert.deepEqual(payload, { error: 'channel' });
  }
  const { payload } = await request(url, other.file, { cookie: first, status: 206, headers });
  assert.deepEqual(payload, content.subarray(0, 256));
});

test('withdrawing a post interrupts its attachment transfers without interrupting another attachment in the same channel', { timeout: 20_000 }, async t => {
  const fixture = await prepareDownloadRevocation(t, ['member', 'coworker']);
  const { url, admin, channel, content, file, messageId } = fixture;
  const other = await uploadDownloadAttachment({ ...fixture, content: Buffer.alloc(content.length, 0x6a) }, 'other.bin');
  const [first, second, coworker] = await Promise.all([
    login(url, 'member'), login(url, 'member'), login(url, 'coworker'),
  ]);
  const download = new AbortController();
  const signal = AbortSignal.any([download.signal, AbortSignal.timeout(10_000)]);
  try {
    const [firstStream, rangeStream, coworkerStream, otherAttachmentStream] = await Promise.all([
      openAttachmentDownload(fixture, first, signal),
      openAttachmentDownload(fixture, second, signal, 256 * 1024),
      openAttachmentDownload(fixture, coworker, signal),
      openAttachmentDownload(other, first, signal),
    ]);
    await request(url, `/api/channels/${channel}/messages/${messageId}`, { cookie: admin, method: 'DELETE' });
    await Promise.all([
      ...[firstStream, rangeStream, coworkerStream].map(assertDownloadInterrupted),
      assertDownloadCompleted(otherAttachmentStream, other.content),
    ]);
  } finally {
    download.abort();
  }

  const headers = { Range: 'bytes=0-255' };
  for (const cookie of [first, second, coworker]) {
    const { payload } = await request(url, file, { cookie, status: 404, headers });
    assert.deepEqual(payload, { error: 'missing' });
  }
  const { payload } = await request(url, other.file, { cookie: first, status: 206, headers });
  assert.deepEqual(payload, other.content.subarray(0, 256));
});

test('suspending a staff account stops all its attachment transfers and leaves other staff connected', { timeout: 20_000 }, async t => {
  const fixture = await prepareDownloadRevocation(t, ['member', 'coworker']);
  const { url, admin, content, file } = fixture;
  const [firstSession, secondSession, coworker] = await Promise.all([
    login(url, 'member'), login(url, 'member'), login(url, 'coworker'),
  ]);
  const download = new AbortController();
  const signal = AbortSignal.any([download.signal, AbortSignal.timeout(10_000)]);
  const access = '/api/admin/users/member/access';
  try {
    const [first, range, second, other] = await Promise.all([
      openAttachmentDownload(fixture, firstSession, signal),
      openAttachmentDownload(fixture, firstSession, signal, 256 * 1024),
      openAttachmentDownload(fixture, secondSession, signal),
      openAttachmentDownload(fixture, coworker, signal),
    ]);
    await request(url, access, { cookie: admin, json: { suspended: true } });
    await Promise.all([
      ...[first, range, second].map(assertDownloadInterrupted),
      assertDownloadCompleted(other, content),
    ]);
  } finally {
    download.abort();
  }

  for (const suspended of [true, false]) {
    if (!suspended) await request(url, access, { cookie: admin, json: { suspended } });
    for (const cookie of [firstSession, secondSession]) {
      const { payload } = await request(url, file, { cookie, status: 401, headers: { Range: 'bytes=0-255' } });
      assert.deepEqual(payload, { error: 'login' });
    }
  }
  const freshSession = await login(url, 'member');
  const { payload } = await request(url, file, { cookie: freshSession, status: 206, headers: { Range: 'bytes=0-255' } });
  assert.deepEqual(payload, content.subarray(0, 256));
});

test('ending other logins interrupts their attachments and preserves downloads in the current login', { timeout: 20_000 }, async t => {
  const fixture = await prepareDownloadRevocation(t, ['member', 'coworker']);
  const { url, content, file } = fixture;
  const [current, second, third, coworker] = await Promise.all([
    login(url, 'member'), login(url, 'member'), login(url, 'member'), login(url, 'coworker'),
  ]);
  const download = new AbortController();
  const signal = AbortSignal.any([download.signal, AbortSignal.timeout(10_000)]);
  const endpoint = '/api/sessions/revoke-others';
  try {
    const [currentStream, secondStream, rangeStream, coworkerStream] = await Promise.all([
      openAttachmentDownload(fixture, current, signal),
      openAttachmentDownload(fixture, second, signal),
      openAttachmentDownload(fixture, third, signal, 256 * 1024),
      openAttachmentDownload(fixture, coworker, signal),
    ]);
    const { payload } = await request(url, endpoint, { cookie: current, json: { currentPassword: password } });
    assert.deepEqual(payload, { revoked: 2 });
    await Promise.all([
      assertDownloadInterrupted(secondStream),
      assertDownloadInterrupted(rangeStream),
      assertDownloadCompleted(currentStream, content),
      assertDownloadCompleted(coworkerStream, content),
    ]);
  } finally {
    download.abort();
  }

  const headers = { Range: 'bytes=0-255' };
  for (const cookie of [second, third]) {
    const { payload } = await request(url, file, { cookie, status: 401, headers });
    assert.deepEqual(payload, { error: 'login' });
  }
  const { payload } = await request(url, file, { cookie: current, status: 206, headers });
  assert.deepEqual(payload, content.subarray(0, 256));
});

for (const action of ['change', 'reset']) {
  test(`a password ${action} stops attachment transfers in both previous logins`, { timeout: 20_000 }, async t => {
    const fixture = await prepareDownloadRevocation(t, ['member', 'coworker']);
    const { url, admin, content, file } = fixture;
    const [first, second, coworker] = await Promise.all([
      login(url, 'member'), login(url, 'member'), login(url, 'coworker'),
    ]);
    const replacement = 'test-only-passphrase-92';
    const download = new AbortController();
    const signal = AbortSignal.any([download.signal, AbortSignal.timeout(10_000)]);
    let options = { cookie: first, json: { currentPassword: password, password: replacement } };
    if (action === 'reset') {
      const { payload: { code } } = await request(url, '/api/admin/users/member/password-reset', {
        cookie: admin, method: 'POST', status: 201,
      });
      options = { json: { id: 'member', code, password: replacement } };
    }

    try {
      const [firstStream, rangeStream, coworkerStream] = await Promise.all([
        openAttachmentDownload(fixture, first, signal),
        openAttachmentDownload(fixture, second, signal, 256 * 1024),
        openAttachmentDownload(fixture, coworker, signal),
      ]);
      const { payload } = await request(url, `/api/password/${action}`, options);
      assert.deepEqual(payload, { ok: true });
      await Promise.all([
        assertDownloadInterrupted(firstStream),
        assertDownloadInterrupted(rangeStream),
        assertDownloadCompleted(coworkerStream, content),
      ]);
    } finally {
      download.abort();
    }

    const headers = { Range: 'bytes=0-255' };
    for (const cookie of [first, second]) {
      const { payload } = await request(url, file, { cookie, status: 401, headers });
      assert.deepEqual(payload, { error: 'login' });
    }
    const fresh = await login(url, 'member', 200, replacement);
    const { payload } = await request(url, file, { cookie: fresh, status: 206, headers });
    assert.deepEqual(payload, content.subarray(0, 256));
  });
}

test('requests expecting 100 Continue are checked before transmitting the body', { timeout: 20_000 }, async t => {
  const { url, admin } = await startWithMember(t, 'expect-continue-');
  const { payload: { id: channel } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '添付の送信前確認', invitees: ['member'] }, status: 201,
  });
  const files = `/api/channels/${channel}/files`;
  const headers = { Cookie: admin, 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': 'synthetic.bin' };

  async function expectBody(path, options, body) {
    const upload = httpRequest(url + path, {
      method: 'POST', agent: false, signal: AbortSignal.timeout(5000),
      headers: { ...options, 'X-Chat-Request': '1', Expect: '100-continue' },
    });
    try {
      let continued = 0;
      upload.on('continue', () => {
        continued++;
        if (body) upload.end(body);
      });
      const received = once(upload, 'response');
      upload.flushHeaders();
      const [response] = await received;
      response.setEncoding('utf8');
      let output = '';
      for await (const piece of response) output += piece;
      return { continued, status: response.statusCode, body: JSON.parse(output) };
    } finally {
      upload.destroy();
    }
  }

  assert.deepEqual(await expectBody(files, { ...headers, 'Content-Length': 16 * 1024 * 1024 + 1 }),
    { continued: 0, status: 413, body: { error: 'size' } });
  assert.deepEqual(await expectBody(files, { 'Content-Length': 1 }),
    { continued: 0, status: 401, body: { error: 'login' } });
  assert.deepEqual(await expectBody(files, { ...headers, 'Content-Length': 1, 'Content-Type': 'text/plain' }),
    { continued: 0, status: 415, body: { error: 'format' } });
  assert.deepEqual(await expectBody('/api/channels', {
    Cookie: admin, 'Content-Type': 'application/json', 'Content-Length': 16 * 1024 + 1,
  }), { continued: 0, status: 413, body: { error: 'size' } });
  assert.deepEqual((await request(url, `/api/channels/${channel}/messages`, { cookie: admin })).payload.items, []);

  const content = Buffer.from([0, 37, 255]);
  const saved = await expectBody(files, { ...headers, 'Content-Length': content.length }, content);
  assert.equal(saved.continued, 1);
  assert.equal(saved.status, 201);
  assert.deepEqual((await request(url, `${files}/${saved.body.item.id}`, { cookie: admin })).payload, content);
});

test('busy attachment uploads include retry guidance and can be retried', { timeout: 15_000 }, async t => {
  const { url, admin } = await startWithMember(t, 'upload-busy-');
  const { payload: { id: channel } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '添付送信の集中', invitees: ['member'] }, status: 201,
  });
  const room = `/api/channels/${channel}`;
  const files = `${room}/files`;
  const headers = { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': 'retry.bin', 'Idempotency-Key': 'd'.repeat(32) };
  const uploads = [];
  try {
    await Promise.all(Array.from({ length: 4 }, (_, index) => {
      const upload = httpRequest(url + files, {
        method: 'POST', agent: false, signal: AbortSignal.timeout(8000),
        headers: { Cookie: admin, 'X-Chat-Request': '1', Expect: '100-continue', 'Content-Length': 1,
          'Content-Type': 'application/octet-stream', 'X-Chat-Filename': `waiting-${index}.bin` },
      });
      uploads.push(upload);
      const ready = once(upload, 'continue');
      upload.flushHeaders();
      return ready;
    }));

    const body = Buffer.from([0, 37, 255]);
    const send = status => request(url, files, { method: 'POST', cookie: admin, headers, body, status });
    const busy = await send(429);
    assert.deepEqual(busy.payload, { error: 'busy' });
    assert.equal(busy.response.headers.get('Retry-After'), '2');

    const finished = uploads.map(async upload => {
      const received = once(upload, 'response');
      upload.end(Buffer.from([42]));
      const [response] = await received;
      assert.equal(response.statusCode, 201);
      const drained = once(response, 'end');
      response.resume();
      await drained;
    });
    await Promise.all(finished);
    const stored = await send(201);
    assert.equal(stored.response.headers.get('Retry-After'), null);
    assert.deepEqual((await send(200)).payload, stored.payload);
    assert.deepEqual((await request(url, `${files}/${stored.payload.item.id}`, { cookie: admin })).payload, body);
    const { payload: history } = await request(url, `${room}/messages`, { cookie: admin });
    assert.equal(history.items.filter(item => item.filename === 'retry.bin').length, 1);
  } finally {
    for (const upload of uploads) upload.destroy();
  }
});

async function verifyUploadRevocation(t, { revoke, recover, expectedStatus, expectedError }) {
  const { url, admin } = await startWithMember(t, 'interrupted-upload-');
  const member = await login(url, 'member');
  const { payload: { id: channel } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '添付送信中のアクセス変更', invitees: ['member'] }, status: 201,
  });
  const files = `/api/channels/${channel}/files`;
  const headers = {
    'Content-Type': 'application/octet-stream', 'X-Chat-Filename': 'interrupted.bin',
    'Idempotency-Key': '4'.repeat(32),
  };
  const upload = httpRequest(url + files, {
    method: 'POST', agent: false, signal: AbortSignal.timeout(8000),
    headers: {
      ...headers, 'Content-Length': 16 * 1024 * 1024, 'X-Chat-Request': '1', Cookie: member,
      Expect: '100-continue',
    },
  });
  // Cross the first access-check boundary in the request body after revocation.
  const firstBlock = Buffer.alloc(64 * 1024, 0x37);
  const continuation = Buffer.alloc(256 * 1024 - firstBlock.length, 0x37);
  // The response waiter still rejects connection errors before the denial arrives.
  upload.on('error', () => {});
  try {
    const [response] = await Promise.all([
      once(upload, 'response').then(([response]) => response),
      (async () => {
        const ready = once(upload, 'continue');
        upload.flushHeaders();
        await ready;
        await new Promise((resolve, reject) => upload.write(firstBlock, error => error ? reject(error) : resolve()));
        await revoke({ url, admin, channel, member });
        upload.write(continuation);
      })(),
    ]);
    assert.equal(response.statusCode, expectedStatus);
    assert.equal(response.headers.connection, 'close');
    let body = '';
    response.setEncoding('utf8');
    for await (const chunk of response) body += chunk;
    assert.deepEqual(JSON.parse(body), { error: expectedError });
  } finally {
    upload.destroy();
  }

  assert.deepEqual((await request(url, `/api/channels/${channel}/messages`, { cookie: admin })).payload.items, []);
  const cookie = await recover({ url, admin, channel, member });
  const body = Buffer.from([0, 1, 255]);
  const { payload } = await request(url, files, { cookie, method: 'POST', body, headers, status: 201 });
  const download = await request(url, `${files}/${payload.item.id}`, { cookie: admin });
  assert.deepEqual(download.payload, body);
}

test('an unfinished attachment upload is stopped when the sender loses channel access', { timeout: 20_000 }, t =>
  verifyUploadRevocation(t, {
    expectedStatus: 404,
    expectedError: 'channel',
    revoke: ({ url, admin, channel }) =>
      request(url, `/api/channels/${channel}/members/member`, { cookie: admin, method: 'DELETE' }),
    async recover({ url, admin, channel, member }) {
      await request(url, `/api/channels/${channel}/members`, { cookie: admin, json: { invitees: ['member'] } });
      return member;
    },
  }));

test('an unfinished attachment upload is stopped when the sender account is suspended', { timeout: 20_000 }, t =>
  verifyUploadRevocation(t, {
    expectedStatus: 401,
    expectedError: 'login',
    revoke: ({ url, admin }) =>
      request(url, '/api/admin/users/member/access', { cookie: admin, json: { suspended: true } }),
    async recover({ url, admin, member }) {
      await request(url, '/api/admin/users/member/access', { cookie: admin, json: { suspended: false } });
      await request(url, '/api/me', { cookie: member, status: 401 });
      return login(url, 'member');
    },
  }));

test('an unfinished attachment upload is stopped when its session logs out', { timeout: 20_000 }, t => {
  let otherSession;
  return verifyUploadRevocation(t, {
    expectedStatus: 401,
    expectedError: 'login',
    async revoke({ url, member }) {
      otherSession = await login(url, 'member');
      const { payload: { logoutTarget } } = await request(url, '/api/me', { cookie: member });
      await request(url, '/api/logout/revoke', { cookie: member, json: { target: logoutTarget } });
    },
    async recover({ url, member }) {
      await request(url, '/api/me', { cookie: member, status: 401 });
      const { payload: { user } } = await request(url, '/api/me', { cookie: otherSession });
      assert.equal(user.id, 'member');
      return otherSession;
    },
  });
});

test('API reads enforce browser fetch metadata and preserve authorized attachment downloads', { timeout: 15_000 }, async t => {
  const { url, admin } = await startWithMember(t, 'api-fetch-site-');
  const member = await login(url, 'member');
  const { payload: { id } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '同じオリジンの取得確認', invitees: ['member'] }, status: 201,
    headers: { 'Sec-Fetch-Site': 'same-origin' },
  });
  const room = `/api/channels/${id}`;
  const content = Buffer.from([12, 0, 64, 255]);
  const { payload: { item } } = await request(url, room + '/files', {
    cookie: member, method: 'POST', body: content, status: 201,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': 'origin.bin', 'Sec-Fetch-Site': 'same-origin' },
  });
  const file = `${room}/files/${item.id}`;
  const policy = 'Cross-Origin-Resource-Policy';
  const direct = await request(url, file, { cookie: member, headers: { 'Sec-Fetch-Site': 'none' } });
  assert.equal(direct.response.headers.get(policy), 'same-origin');
  assert.deepEqual(direct.payload, content);
  assert.deepEqual((await request(url, file, { cookie: member })).payload, content);
  const range = await request(url, file, { cookie: member, status: 206, headers: {
    Range: 'bytes=1-2', 'If-Range': direct.response.headers.get('ETag'), 'Sec-Fetch-Site': 'same-origin',
  } });
  assert.deepEqual(range.payload, content.subarray(1, 3));
  assert.equal(range.response.headers.get(policy), 'same-origin');

  const directory = await request(url, '/api/channels', { cookie: member });
  const etag = directory.response.headers.get('ETag');
  const unchanged = await request(url, '/api/channels', { cookie: member, status: 304, headers: {
    'If-None-Match': etag, 'Sec-Fetch-Site': 'same-origin',
  } });
  assert.equal(unchanged.response.headers.get(policy), 'same-origin');
  for (const site of ['same-site', 'cross-site']) {
    const headers = { 'Sec-Fetch-Site': site, 'If-None-Match': etag, Range: 'bytes=1-2' };
    for (const endpoint of ['/api/me', '/api/channels', room + '/messages', file]) {
      const denied = await request(url, endpoint, { cookie: member, headers, status: 403 });
      assert.deepEqual(denied.payload, { error: 'origin' });
      assert.equal(denied.response.headers.get(policy), 'same-origin');
      assert.equal(denied.response.headers.get('Content-Disposition'), null);
    }
  }
  const head = await fetch(url + file, { method: 'HEAD', headers: { Cookie: member, 'Sec-Fetch-Site': 'same-site' } });
  assert.equal(head.status, 403);
  assert.equal(head.headers.get('Content-Disposition'), null);
  assert.equal(await head.text(), '');
  await request(url, room + '/messages', { cookie: member, status: 403, json: { text: '合成連絡' }, headers: {
    'Sec-Fetch-Site': 'none',
  } });
  await request(url, '/healthz', { headers: { 'Sec-Fetch-Site': 'cross-site' } });
});

test('submission status confirms a saved attachment only for its author and channel', { timeout: 15_000 }, async t => {
  const { url, admin } = await startWithMember(t, 'attachment-receipt-');
  const member = await login(url, 'member');
  const channels = [];
  for (const title of ['添付の保存先', '別の連絡先']) {
    const { payload } = await request(url, '/api/channels', {
      cookie: admin, json: { title, invitees: ['member'] }, status: 201,
    });
    channels.push(`/api/channels/${payload.id}`);
  }
  const [room, other] = channels;
  const receipt = room + '/submission-status';
  const details = receipt + '?include=message';
  const headers = { 'Idempotency-Key': '9'.repeat(32) };
  const owner = { cookie: member, headers };
  assert.deepEqual((await request(url, receipt, owner)).payload, { saved: false });
  assert.deepEqual((await request(url, details, owner)).payload, { saved: false });
  await request(url, receipt, { cookie: member, status: 400 });
  await request(url, receipt, { cookie: member, headers: { 'Idempotency-Key': 'invalid' }, status: 400 });
  const { payload: { item } } = await request(url, room + '/files', {
    ...owner, method: 'POST', body: Buffer.from([0, 3, 255]), status: 201,
    headers: { ...headers, 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': 'receipt.bin' },
  });
  const saved = await request(url, receipt, owner);
  assert.equal(saved.response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(saved.payload, { saved: true });
  assert.deepEqual((await request(url, details, owner)).payload, { saved: true, messageId: item.id });
  assert.deepEqual((await request(url, other + '/submission-status', owner)).payload, { saved: false });
  assert.deepEqual((await request(url, details, { cookie: admin, headers })).payload, { saved: false });
  assert.deepEqual((await request(url, room + '/messages', { cookie: member })).payload.items, [item]);
  await request(url, receipt, { headers, status: 401 });

  await request(url, `${room}/messages/${item.id}`, { cookie: member, method: 'DELETE' });
  assert.deepEqual((await request(url, receipt, owner)).payload, { saved: true });
  assert.deepEqual((await request(url, details, owner)).payload, { saved: true, messageId: item.id });
  await request(url, `${room}/files/${item.id}`, { cookie: member, status: 404 });
  await request(url, room + '/members/member', { cookie: admin, method: 'DELETE' });
  assert.deepEqual((await request(url, details, { ...owner, status: 404 })).payload, { error: 'channel' });
});

test('administrators can page and filter pending and registered accounts independently', { timeout: 15_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'admin-directory-');
  const member = await login(url, 'member');
  const database = new DatabaseSync(resolve(directory, 'chat.sqlite'));
  const pendingIds = Array.from({ length: 52 }, (_, index) => `ward-p-${String(index).padStart(2, '0')}`);
  const registeredIds = Array.from({ length: 53 }, (_, index) => `ward-r-${String(index).padStart(2, '0')}`);
  const latest = Date.now();
  try {
    const insert = database.prepare('INSERT INTO users (id, salt, password_hash, status, created_at) VALUES (?, ?, ?, ?, ?)');
    const addUser = (id, status, createdAt) => insert.run(id, Buffer.alloc(16), Buffer.alloc(64), status, createdAt);
    for (const [index, id] of pendingIds.entries()) addUser(id, 'pending', latest - Math.floor(index / 2));
    for (const [index, id] of registeredIds.entries()) addUser(id, index === 52 ? 'rejected' : 'approved', latest);
    addUser('ward_note', 'approved', latest);
  } finally {
    database.close();
  }
  await request(url, '/api/admin/users/ward-r-00/access', { cookie: admin, json: { suspended: true } });
  const endpoint = '/api/admin/users';
  const filtered = endpoint + '?query=%20WARD-%20';
  await request(url, filtered, { status: 401 });
  await request(url, filtered, { cookie: member, status: 403 });
  await request(url, endpoint + '?query=%25', { cookie: admin, status: 400 });
  await request(url, filtered + '&pendingAfter=bad:ward-p-00', { cookie: admin, status: 400 });
  await request(url, filtered + '&registeredAfter=bad%25', { cookie: admin, status: 400 });
  const ids = rows => rows.map(user => user.id);
  const expectedPending = [...pendingIds].sort((a, b) => {
    const group = id => Math.floor(Number(id.slice(-2)) / 2);
    return group(b) - group(a) || a.localeCompare(b);
  });
  const { payload: first } = await request(url, filtered, { cookie: admin });
  assert.deepEqual(ids(first.pending), expectedPending.slice(0, 50));
  assert(first.pending.every(user => user.fullName === null));
  assert.deepEqual(ids(first.registered), registeredIds.slice(0, 50));
  assert.equal(first.registered[0].suspended, true);
  const pending = `${filtered}&pendingAfter=${encodeURIComponent(first.pendingAfter)}`;
  const { payload: pendingNext } = await request(url, pending, { cookie: admin });
  assert.deepEqual(ids(pendingNext.pending), expectedPending.slice(50));
  assert.deepEqual(pendingNext.registered, first.registered);
  assert.equal(pendingNext.pendingAfter, null);
  const { payload: registeredNext } = await request(url, `${filtered}&registeredAfter=${first.registeredAfter}`, { cookie: admin });
  assert.deepEqual(registeredNext.pending, first.pending);
  assert.deepEqual(ids(registeredNext.registered), registeredIds.slice(50));
  assert.equal(registeredNext.registered.at(-1).status, 'rejected');
  assert.equal(registeredNext.registeredAfter, null);

  const approved = first.pending.at(-1).id;
  await request(url, `${endpoint}/${approved}`, { cookie: admin, json: { decision: 'approved' } });
  const { payload: afterApproval } = await request(url, pending, { cookie: admin });
  assert.deepEqual(afterApproval.pending, pendingNext.pending);
  const { payload: match } = await request(url, `${endpoint}?query=${approved}`, { cookie: admin });
  assert.deepEqual(ids(match.pending), []);
  assert.deepEqual(ids(match.registered), [approved]);
  assert.equal(match.registered[0].status, 'approved');
  const { payload: underscore } = await request(url, endpoint + '?query=_', { cookie: admin });
  assert.deepEqual(ids(underscore.registered), ['ward_note']);
  assert.deepEqual(Object.keys((await request(url, endpoint, { cookie: admin })).payload).sort(), ['pending', 'registered']);
});

test('a browser view from a previous login cannot read or act as the current login', { timeout: 15_000 }, async t => {
  const { url, admin } = await startWithMember(t, 'bound-view-session-');
  const earlier = await login(url, 'member');
  const oldView = (await request(url, '/api/me', { cookie: earlier })).payload.logoutTarget;
  const bound = { 'X-Chat-Session': oldView };
  const { payload: { id } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '端末の切り替えを確認', invitees: ['member'] }, status: 201,
  });
  const room = `/api/channels/${id}`;
  const bytes = Buffer.from([3, 38, 229]);
  const { payload: { item } } = await request(url, room + '/files', {
    cookie: earlier, method: 'POST', body: bytes, status: 201,
    headers: { ...bound, 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': 'check.bin' },
  });
  const file = `${room}/files/${item.id}`;
  const previousLink = `${file}?session=${oldView}`;
  assert.deepEqual((await request(url, previousLink, { cookie: earlier })).payload, bytes);
  await request(url, '/api/register', { json: { id: 'waiting', password, fullName: '検証用職員' }, status: 202 });

  const switched = await request(url, '/api/login', { cookie: earlier, json: { id: 'admin', password, totp: nextAdminTotp(url) } });
  const current = switched.response.headers.get('Set-Cookie').split(';')[0];
  const newView = switched.payload.logoutTarget;
  assert.notEqual(newView, oldView);
  await request(url, '/api/channels', { cookie: earlier, headers: bound, status: 401 });
  const stale = (await request(url, room + '/messages', { cookie: current, headers: bound, status: 409 })).payload;
  assert.deepEqual(stale, { error: 'session_changed' });
  await request(url, room + '/messages', { cookie: current, headers: bound, json: { text: '古い入力中の投稿' }, status: 409 });
  await request(url, previousLink, { cookie: current, status: 409 });
  await request(url, '/api/admin/users/waiting', { cookie: current, headers: bound, json: { decision: 'approved' }, status: 409 });
  await request(url, room + '/messages', { cookie: current, headers: { 'X-Chat-Session': 'invalid' }, status: 400 });

  const valid = { 'X-Chat-Session': newView };
  const queue = (await request(url, '/api/admin/users', { cookie: current, headers: valid })).payload;
  assert(queue.pending.some(user => user.id === 'waiting'));
  await request(url, '/api/admin/users/waiting', { cookie: current, headers: valid, json: { decision: 'approved' } });
  assert.deepEqual((await request(url, `${file}?session=${newView}`, { cookie: current })).payload, bytes);
  assert.deepEqual((await request(url, file, { cookie: current })).payload, bytes);
  const history = (await request(url, room + '/messages', { cookie: current, headers: valid })).payload.items;
  assert.deepEqual(history, [item]);
  assert.equal((await request(url, '/api/me', { cookie: admin })).payload.user.id, 'admin');
});

test('a returning browser can verify its session and current channel access together', { timeout: 15_000 }, async t => {
  const { url, admin } = await startWithMember(t, 'resume-access-');
  const member = await login(url, 'member');
  await request(url, '/api/register', { json: { id: 'outside', password, fullName: '検証用職員' }, status: 202 });
  await request(url, '/api/admin/users/outside', { cookie: admin, json: { decision: 'approved' } });
  const outside = await login(url, 'outside');
  const { payload: { id } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '復帰時に確認するチャンネル', invitees: ['member'] }, status: 201,
  });
  const room = `/api/channels/${id}`;
  const verify = `/api/me?channel=${id}`;
  const original = (await request(url, '/api/me', { cookie: admin })).payload;
  await request(url, verify, { status: 401 });
  await request(url, verify + '&withdrawalsAfter=-1', { cookie: admin, status: 400 });
  await request(url, '/api/me?channel=zero', { cookie: admin, status: 400 });
  const hidden = (await request(url, verify, { cookie: outside })).payload;
  assert.equal(hidden.channel, null);
  assert.equal((await request(url, `/api/me?channel=${id + 500}`, { cookie: outside })).payload.channel, null);
  const initial = (await request(url, verify, { cookie: admin })).payload;
  assert.deepEqual(initial, {
    ...original, channel: { title: '復帰時に確認するチャンネル', memberCount: 2, canManage: true, readThrough: 0, firstUnread: null,
      withdrawals: { items: [], more: false } },
  });
  const { payload: { item } } = await request(url, room + '/messages', {
    cookie: admin, json: { text: '復帰前に取り消す投稿' }, status: 201,
  });
  const before = (await request(url, verify, { cookie: member })).payload.channel;
  assert.equal(before.firstUnread, item.id);
  await request(url, room + '/read', { cookie: member, json: { through: item.id } });
  await request(url, `${room}/messages/${item.id}`, { cookie: admin, method: 'DELETE' });
  await request(url, room + '/manager', { cookie: admin, json: { target: 'member' } });
  const verified = (await request(url, verify + '&withdrawalsAfter=0', { cookie: admin })).payload;
  assert.equal(verified.logoutTarget, original.logoutTarget);
  assert.equal(verified.channel.canManage, false);
  assert.equal(verified.channel.readThrough, 0);
  assert.equal(verified.channel.withdrawals.items[0].messageId, item.id);
  const through = verified.channel.withdrawals.items[0].id;
  const successor = (await request(url, `${verify}&withdrawalsAfter=${through}`, { cookie: member })).payload;
  assert.equal(successor.channel.canManage, true);
  assert.equal(successor.channel.readThrough, item.id);
  assert.equal(successor.channel.firstUnread, null);
  assert.deepEqual(successor.channel.withdrawals.items, []);
  await request(url, room + '/members/admin', { method: 'DELETE', cookie: member });
  assert.equal((await request(url, verify, { cookie: admin })).payload.channel, null);
  await request(url, '/api/logout', { method: 'POST', cookie: member });
  await request(url, verify, { cookie: member, status: 401 });
});

test('a deferred logout expires its intended login and leaves a newer login usable', { timeout: 15_000 }, async t => {
  const { url, admin } = await startWithMember(t, 'deferred-logout-');
  async function signIn(previous) {
    const { response, payload } = await request(url, '/api/login', {
      cookie: previous, json: { id: 'member', password },
    });
    assert.match(payload.logoutTarget, /^[a-f0-9]{32}$/);
    const cookie = response.headers.get('Set-Cookie').split(';')[0];
    const current = (await request(url, '/api/me', { cookie })).payload;
    assert.equal(current.logoutTarget, payload.logoutTarget);
    assert.equal(current.user.id, 'member');
    return { cookie, target: payload.logoutTarget };
  }
  const first = await signIn();
  const independent = await signIn();
  const path = '/api/logout/revoke';
  assert.notEqual(first.target, independent.target);
  await request(url, path, { cookie: first.cookie, json: { target: first.target }, csrf: false, status: 403 });
  await request(url, path, { cookie: first.cookie, json: { target: 'invalid' }, status: 400 });
  const otherTarget = await request(url, path, { cookie: independent.cookie, json: { target: first.target } });
  assert.deepEqual(otherTarget.payload, { ok: true });
  assert.equal(otherTarget.response.headers.has('Set-Cookie'), false);
  await request(url, '/api/me', { cookie: first.cookie });
  await request(url, '/api/me', { cookie: independent.cookie });

  const expired = await request(url, path, { cookie: first.cookie, json: { target: first.target } });
  assert.deepEqual(expired.payload, { ok: true });
  assert.equal(expired.response.headers.has('Set-Cookie'), false);
  await request(url, '/api/me', { cookie: first.cookie, status: 401 });
  await request(url, '/api/me', { cookie: independent.cookie });

  const newer = await signIn(independent.cookie);
  const delayed = await request(url, path, { cookie: newer.cookie, json: { target: independent.target } });
  assert.equal(delayed.response.headers.has('Set-Cookie'), false);
  await request(url, '/api/me', { cookie: independent.cookie, status: 401 });
  await request(url, '/api/me', { cookie: newer.cookie });
  await request(url, path, { json: { target: independent.target } });
  await request(url, '/api/me', { cookie: admin });
  const legacy = await request(url, '/api/logout', { method: 'POST', cookie: newer.cookie });
  assert.match(legacy.response.headers.get('Set-Cookie'), /Max-Age=0/);
  await request(url, '/api/me', { cookie: newer.cookie, status: 401 });
});

test('authentication limits return retry guidance and preserve existing sessions', { timeout: 15_000 }, async t => {
  const { url, admin } = await startWithMember(t, 'auth-retry-');
  for (let count = 1; count < 30; count++) {
    const result = await request(url, '/api/login', { json: { id: 'member', password: '' }, status: 401 });
    assert.deepEqual(result.payload, { error: 'credentials' });
    assert.equal(result.response.headers.get('Retry-After'), null);
  }
  const loginLimit = await request(url, '/api/login', { json: { id: 'member', password }, status: 429 });
  assert.deepEqual(loginLimit.payload, { error: 'rate' });
  assert.match(loginLimit.response.headers.get('Retry-After'), /^[1-9]\d*$/);
  assert(Number(loginLimit.response.headers.get('Retry-After')) <= 300);
  assert.equal(loginLimit.response.headers.get('Set-Cookie'), null);
  assert.equal((await request(url, '/api/me', { cookie: admin })).payload.user.id, 'admin');

  await request(url, '/api/register', { json: { id: 'next-member', password, fullName: '検証用職員' }, status: 202 });
  for (let count = 2; count < 15; count++) {
    await request(url, '/api/register', { json: { id: 'next-member', password: '', fullName: '検証用職員' }, status: 400 });
  }
  const registrationLimit = await request(url, '/api/register', { json: { id: 'next-member', password, fullName: '検証用職員' }, status: 429 });
  assert.deepEqual(registrationLimit.payload, { error: 'rate' });
  assert.match(registrationLimit.response.headers.get('Retry-After'), /^[1-9]\d*$/);
  assert(Number(registrationLimit.response.headers.get('Retry-After')) <= 300);
});

test('a failed login replacement leaves the original session and no extra session', { timeout: 15_000 }, async t => {
  const { directory, url } = await startWithMember(t, 'replace-session-');
  const oldCookie = await login(url, 'member');
  const database = new DatabaseSync(resolve(directory, 'chat.sqlite'));
  try {
    database.exec(`
      CREATE TRIGGER fail_session_replacement BEFORE DELETE ON sessions
      WHEN old.user_id = 'member'
      BEGIN
        SELECT RAISE(ROLLBACK, 'synthetic session write failure');
      END;
    `);
    const credentials = { cookie: oldCookie, json: { id: 'member', password } };
    const failure = await request(url, '/api/login', { ...credentials, status: 500 });
    assert.deepEqual(failure.payload, { error: 'server' });
    assert.equal(failure.response.headers.has('Set-Cookie'), false);
    const current = await request(url, '/api/sessions', { cookie: oldCookie });
    assert.equal(current.payload.otherCount, 0);

    database.exec('DROP TRIGGER fail_session_replacement');
    const accepted = await request(url, '/api/login', credentials);
    const newCookie = accepted.response.headers.get('Set-Cookie').split(';')[0];
    await request(url, '/api/me', { cookie: oldCookie, status: 401 });
    const replacement = await request(url, '/api/sessions', { cookie: newCookie });
    assert.equal(replacement.payload.otherCount, 0);
  } finally {
    database.close();
  }
});

test('an account can revoke its other logins while keeping the current login', { timeout: 20_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'other-sessions-');
  const current = await login(url, 'member');
  const second = await login(url, 'member');
  const third = await login(url, 'member');
  const endpoint = '/api/sessions/revoke-others';
  const json = { currentPassword: password };

  const database = new DatabaseSync(resolve(directory, 'chat.sqlite'));
  try {
    database.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(Buffer.alloc(32, 1), 'member', Date.now() - 1000);
  } finally {
    database.close();
  }

  await request(url, '/api/sessions', { status: 401 });
  await request(url, endpoint, { json, status: 401 });
  const { payload: overview } = await request(url, '/api/sessions', { cookie: current });
  assert.deepEqual(Object.keys(overview).sort(), ['expiresAt', 'otherCount']);
  assert.equal(overview.otherCount, 2);
  assert(overview.expiresAt > Date.now());
  assert.equal((await request(url, '/api/sessions', { cookie: admin })).payload.otherCount, 0);
  await request(url, endpoint, { cookie: current, json, csrf: false, status: 403 });
  await request(url, endpoint, { cookie: current, json, headers: { 'Sec-Fetch-Site': 'cross-site' }, status: 403 });
  const wrong = await request(url, endpoint, {
    cookie: current, json: { currentPassword: 'incorrect-password-57' }, status: 403,
  });
  assert.equal(wrong.payload.error, 'password_current');
  await request(url, '/api/me', { cookie: second });

  const result = await request(url, endpoint, { cookie: current, json });
  assert.deepEqual(result.payload, { revoked: 2 });
  assert.equal(result.response.headers.has('Set-Cookie'), false);
  await request(url, '/api/channels', { cookie: second, status: 401 });
  await request(url, '/api/sessions', { cookie: third, status: 401 });
  await request(url, '/api/me', { cookie: admin });
  assert.deepEqual((await request(url, '/api/sessions', { cookie: current })).payload,
    { expiresAt: overview.expiresAt, otherCount: 0 });
  assert.deepEqual((await request(url, endpoint, { cookie: current, json })).payload, { revoked: 0 });

  const fresh = await login(url, 'member');
  const sessions = [current, fresh];
  const competing = await Promise.all(sessions.map(Cookie => fetch(url + endpoint, {
    method: 'POST', headers: { Cookie, 'X-Chat-Request': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(json), signal: AbortSignal.timeout(8000),
  })));
  assert.deepEqual(competing.map(response => response.status).sort(), [200, 401]);
  for (let index = 0; index < sessions.length; index++) {
    const { status } = competing[index];
    assert.deepEqual(await competing[index].json(), status === 200 ? { revoked: 1 } : { error: 'login' });
    await request(url, '/api/me', { cookie: sessions[index], status });
  }
});

test('password changes and one-use recovery codes revoke previous sessions', { timeout: 20_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'password-');
  const firstDevice = await login(url, 'member');
  const secondDevice = await login(url, 'member');
  const changedPassword = 'changed-test-passphrase-72';
  const recoveredPassword = 'recovered-test-passphrase-84';
  const change = { currentPassword: password, password: changedPassword };
  const changePath = '/api/password/change';
  const issuePath = '/api/admin/users/member/password-reset';
  const resetPath = '/api/password/reset';

  await request(url, changePath, { cookie: firstDevice, json: change, csrf: false, status: 403 });
  await request(url, changePath, { cookie: firstDevice, json: { ...change, currentPassword: 'incorrect-password-55' }, status: 403 });
  await request(url, changePath, { cookie: firstDevice, json: { ...change, password }, status: 400 });
  const changed = await request(url, changePath, { cookie: firstDevice, json: change });
  assert.match(changed.response.headers.get('Set-Cookie'), /Max-Age=0/);
  for (const cookie of [firstDevice, secondDevice]) await request(url, '/api/me', { cookie, status: 401 });
  await login(url, 'member', 401);
  const rotated = await login(url, 'member', 200, changedPassword);

  await request(url, issuePath, { method: 'POST', cookie: rotated, status: 403 });
  await request(url, '/api/admin/account-events', { cookie: rotated, status: 403 });
  await request(url, '/api/admin/users/admin/password-reset', { method: 'POST', cookie: admin, status: 409 });
  const { payload: issued } = await request(url, issuePath, { method: 'POST', cookie: admin, status: 201 });
  assert.match(issued.code, /^[A-Za-z0-9_-]{43}$/);
  assert(issued.expiresAt > Date.now());
  await request(url, '/api/me', { cookie: rotated });

  const database = new DatabaseSync(resolve(directory, 'chat.sqlite'));
  try {
    const row = database.prepare('SELECT token_hash FROM password_resets WHERE user_id = ?').get('member');
    assert.equal(row.token_hash.length, 32);
    assert.notDeepEqual(Buffer.from(row.token_hash), Buffer.from(issued.code, 'base64url'));
    database.prepare('UPDATE password_resets SET expires_at = ? WHERE user_id = ?').run(Date.now() - 1000, 'member');
  } finally {
    database.close();
  }
  const reset = { id: 'member', code: issued.code, password: recoveredPassword };
  await request(url, resetPath, { json: reset, status: 403 });

  const firstCode = (await request(url, issuePath, { method: 'POST', cookie: admin, status: 201 })).payload.code;
  const latestCode = (await request(url, issuePath, { method: 'POST', cookie: admin, status: 201 })).payload.code;
  assert.notEqual(firstCode, latestCode);
  await request(url, resetPath, { json: { ...reset, code: firstCode }, status: 403 });
  await request(url, resetPath, { json: { ...reset, id: 'admin', code: latestCode }, status: 403 });
  await request(url, resetPath, { json: { ...reset, code: latestCode, password: changedPassword }, status: 400 });
  const submissions = await Promise.all([1, 2].map(() => fetch(url + resetPath, {
    method: 'POST', headers: { 'X-Chat-Request': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...reset, code: latestCode }),
  })));
  assert.deepEqual(submissions.map(response => response.status).sort(), [200, 403]);
  await Promise.all(submissions.map(response => response.json()));
  await request(url, '/api/me', { cookie: rotated, status: 401 });
  await login(url, 'member', 401, changedPassword);
  await login(url, 'member', 200, recoveredPassword);

  const stoppedCode = (await request(url, issuePath, { method: 'POST', cookie: admin, status: 201 })).payload.code;
  await request(url, '/api/admin/users/member/access', { cookie: admin, json: { suspended: true } });
  await request(url, issuePath, { method: 'POST', cookie: admin, status: 409 });
  await request(url, '/api/admin/users/member/access', { cookie: admin, json: { suspended: false } });
  await request(url, resetPath, { json: { ...reset, code: stoppedCode, password: changedPassword }, status: 403 });

  const { payload: history } = await request(url, '/api/admin/account-events', { cookie: admin });
  assert.deepEqual(history.items.map(event => event.action), [
    'resume', 'suspend', 'issue_reset', 'reset_password', 'issue_reset', 'issue_reset', 'issue_reset', 'change_password', 'approve',
  ]);
  for (const event of history.items) assert.deepEqual(Object.keys(event).sort(), ['action', 'actor', 'createdAt', 'id', 'target']);
  assert.equal(history.items[3].actor, 'member');
  assert.equal(history.items[4].actor, 'admin');
  assert.equal(history.items[4].target, 'member');
});

test('storage reports available space and SQLite file sizes without opening or creating a database', async t => {
  const directory = await mkdtemp(resolve(tmpdir(), 'chat-storage-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));

  const empty = await databaseCommand(directory, 'storage');
  assert.equal(empty.code, 0, empty.error);
  const emptyReport = JSON.parse(empty.output);
  assert.equal(emptyReport.snapshot, undefined);
  assert.deepEqual(emptyReport.sqlite, {
    databaseBytes: 0, walBytes: 0, sharedMemoryBytes: 0, journalBytes: 0, totalBytes: 0,
  });
  assert.deepEqual(await readdir(directory), []);

  const database = Buffer.from('synthetic database file');
  const wal = Buffer.from('synthetic WAL file');
  await writeFile(resolve(directory, 'chat.sqlite'), database);
  await writeFile(resolve(directory, 'chat.sqlite-wal'), wal);
  const present = await databaseCommand(directory, 'storage');
  assert.equal(present.code, 0, present.error);
  const report = JSON.parse(present.output);
  assert.deepEqual(report.sqlite, {
    databaseBytes: database.length, walBytes: wal.length, sharedMemoryBytes: 0, journalBytes: 0,
    totalBytes: database.length + wal.length,
  });
  const dataSpace = await statfs(directory);
  const temporarySpace = await statfs(tmpdir());
  const dataLocation = await stat(directory, { bigint: true });
  const temporaryLocation = await stat(tmpdir(), { bigint: true });
  assert.equal(report.sameFilesystem, dataLocation.dev === temporaryLocation.dev);
  for (const [space, info] of [[report.data, dataSpace], [report.temporary, temporarySpace]]) {
    assert.equal(space.totalBytes, info.blocks * info.bsize);
    assert(Number.isSafeInteger(space.availableBytes));
    assert(space.availableBytes >= 0 && space.availableBytes <= space.totalBytes);
  }
  const snapshotBytes = Math.max(report.data.totalBytes, report.temporary.totalBytes) + 1;
  const estimate = await databaseCommand(directory, 'storage', undefined, '--snapshot-bytes', String(snapshotBytes));
  assert.equal(estimate.code, 0, estimate.error);
  const estimatedStorage = JSON.parse(estimate.output);
  assert.deepEqual(estimatedStorage.snapshot, {
    bytes: snapshotBytes,
    verifyShortfallBytes: snapshotBytes - estimatedStorage.temporary.availableBytes,
    restoreShortfallBytes: snapshotBytes - estimatedStorage.data.availableBytes,
  });
  assert.deepEqual(estimatedStorage.sqlite, report.sqlite);
  const invalidEstimate = await databaseCommand(directory, 'storage', undefined, '--snapshot-bytes', '1.5');
  assert.equal(invalidEstimate.code, 1);
  assert.equal(invalidEstimate.output.length, 0);
  assert.match(invalidEstimate.error, /正の整数/);
  assert.deepEqual((await readdir(directory)).sort(), ['chat.sqlite', 'chat.sqlite-wal']);
  assert.deepEqual(await readFile(resolve(directory, 'chat.sqlite')), database);
  assert.deepEqual(await readFile(resolve(directory, 'chat.sqlite-wal')), wal);
});

test('interrupting an export with a blocked output pipe removes the working files', { skip: process.platform === 'win32', timeout: 15_000 }, async t => {
  const directory = await mkdtemp(resolve(tmpdir(), 'chat-interrupted-export-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const temporary = resolve(directory, 'temporary');
  await mkdir(temporary);
  const source = resolve(directory, 'chat.sqlite');
  const db = new DatabaseSync(source);
  try {
    db.exec('CREATE TABLE sessions (id INTEGER); CREATE TABLE fixture (value BLOB); INSERT INTO fixture VALUES (zeroblob(4194304));');
  } finally {
    db.close();
  }

  const child = spawn(process.execPath, ['database.js', 'backup'], {
    cwd: root, env: { ...process.env, CHAT_DATA_DIR: directory, TMPDIR: temporary }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  let error = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { error += chunk; });
  try {
    await once(child.stdout, 'readable', { signal: AbortSignal.timeout(4000) });
    const firstChunk = child.stdout.read();
    assert.equal(firstChunk?.subarray(0, 16).toString(), 'SQLite format 3\0', error);
    assert.equal((await readdir(temporary)).length, 1);

    const stopped = once(child, 'exit', { signal: AbortSignal.timeout(4000) });
    assert(child.kill('SIGTERM'));
    const [code, exitSignal] = await stopped;
    assert.equal(code, 143, error);
    assert.equal(exitSignal, null);
    child.stdout.resume();
    await closed;
    assert.match(error, /バックアップの処理を中断しました/);
    assert.deepEqual(await readdir(temporary), []);
    const original = new DatabaseSync(source, { readOnly: true });
    try {
      assert.equal(original.prepare('SELECT length(value) AS bytes FROM fixture').get().bytes, 4 * 1024 ** 2);
    } finally {
      original.close();
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    child.stdout.resume();
    await closed;
  }
});

test('interrupting backup verification or restore removes the partial snapshot', { skip: process.platform === 'win32', timeout: 15_000 }, async t => {
  const rootDirectory = await mkdtemp(resolve(tmpdir(), 'chat-interrupted-snapshot-'));
  t.after(() => rm(rootDirectory, { recursive: true, force: true }));
  const header = Buffer.alloc(100);
  header.write('SQLite format 3\0');
  header.writeUInt16BE(4096, 16);
  header.writeUInt32BE(2, 28);
  const pipedReport = Buffer.from(JSON.stringify({ valid: true, sha256: '0'.repeat(64), bytes: 8192 }) + '\n');

  for (const [command, signal, expectedCode, args, input] of [
    ['verify', 'SIGINT', 130, [], header],
    ['restore', 'SIGTERM', 143, ['--report', '--expect-report', '-'], Buffer.concat([pipedReport, header])],
  ]) {
    const directory = resolve(rootDirectory, command);
    await mkdir(directory);
    const child = spawn(process.execPath, ['database.js', command, ...args], {
      cwd: root, env: { ...process.env, CHAT_DATA_DIR: directory, TMPDIR: directory }, stdio: 'pipe',
    });
    const closed = once(child, 'close');
    let output = '';
    let error = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { error += chunk; });
    child.stdin.on('error', () => {});
    try {
      child.stdin.write(input);
      const deadline = Date.now() + 4000;
      let written = false;
      while (!written && Date.now() < deadline && child.exitCode === null) {
        const [temporary] = await readdir(directory);
        if (temporary) {
          const workDirectory = resolve(directory, temporary);
          if ((await readdir(workDirectory)).includes('chat.sqlite')) {
            written = (await stat(resolve(workDirectory, 'chat.sqlite'))).size === header.length;
          }
        }
        if (!written) await delay(10);
      }
      assert(written, error || 'The snapshot header was not written');
      const interrupted = once(child, 'close', { signal: AbortSignal.timeout(4000) });
      assert(child.kill(signal));
      const [code, exitSignal] = await interrupted;
      assert.equal(code, expectedCode, error);
      assert.equal(exitSignal, null);
      assert.equal(output, '');
      assert.match(error, /バックアップの処理を中断しました/);
      assert.deepEqual(await readdir(directory), []);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      child.stdin.destroy();
      await closed;
    }
  }
});

test('the Docker backup command publishes only verified snapshots', { skip: process.platform === 'win32' }, async t => {
  const directory = await mkdtemp(resolve(tmpdir(), 'chat backup-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = resolve(directory, 'backup files');
  const sha256 = createHash('sha256').update('synthetic snapshot').digest('hex');
  const bytes = Buffer.byteLength('synthetic snapshot');
  await writeFile(resolve(directory, 'docker'), `#!/bin/sh
case "$*" in
  'compose exec -T chat node database.js backup')
    if [ "$CHAT_BACKUP_FIXTURE" = interrupted ]; then
      printf 'partial output'
      exit 13
    fi
    printf 'synthetic snapshot'
    ;;
  'compose exec -T chat node database.js verify'|'compose exec -T chat node database.js verify --sha256')
    [ "$(cat)" = 'synthetic snapshot' ] || exit 3
    [ "$CHAT_BACKUP_FIXTURE" != invalid ] || exit 1
    if [ "$#" -eq 8 ]; then
      printf '{"valid":true,"sha256":"${sha256}","bytes":${bytes}}\\n'
    else
      printf '{"valid":true}\\n'
    fi
    ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
  await writeFile(resolve(directory, 'ln'), `#!/bin/sh
case "$CHAT_BACKUP_FIXTURE:$1" in
  *publish-failed:*.sqlite|rollback-sync-failed:*.sqlite|report-failed:*.report.json) exit 17 ;;
esac
command -p ln "$@"
`, { mode: 0o700 });
  await writeFile(resolve(directory, 'sync'), `#!/bin/sh
if [ "$1" = '--version' ]; then
  [ "$CHAT_BACKUP_FIXTURE" != host-sync ]
  exit "$?"
fi
if [ "$#" -eq 0 ]; then
  phase=host-sync
elif [ -d "$1" ]; then
  staged=$(cat "$CHAT_BACKUP_SYNC_LOG.staged") || exit 18
  name=$(basename "$staged")
  if [ "$staged" -ef "$1/$name" ]; then
    phase=archive-sync
  elif [ "$staged.report.json" -ef "$1/$name.report.json" ]; then
    phase=report-sync
  else
    phase=rollback-sync
  fi
else
  [ -f "$1" ] || exit 18
  [ "$#" -le 1 ] || [ -f "$2" ] || exit 18
  phase=file-sync
  printf '%s\\n' "$1" > "$CHAT_BACKUP_SYNC_LOG.staged"
fi
printf '%s\\n' "$phase" >> "$CHAT_BACKUP_SYNC_LOG"
case "$CHAT_BACKUP_FIXTURE:$phase" in
  parallel-*:report-sync)
    gate=$(dirname "$CHAT_BACKUP_SYNC_LOG")
    : > "$gate/$CHAT_BACKUP_FIXTURE.ready"
    attempts=0
    until [ -f "$gate/parallel-success.ready" ] && [ -f "$gate/parallel-publish-failed.ready" ]; do
      [ "$attempts" -lt 300 ] || exit 18
      attempts=$((attempts + 1))
      sleep 0.01
    done
    ;;
esac
[ "$CHAT_BACKUP_FIXTURE" != "$phase-failed" ] || exit 19
`, { mode: 0o700 });

  function backupOptions(mode, args) {
    return {
      cwd: root, env: {
        ...process.env, PATH: `${directory}:${process.env.PATH}`, CHAT_BACKUP_FIXTURE: mode,
        CHAT_BACKUP_SYNC_LOG: resolve(directory, `${mode}-${args.length}.sync`),
      },
      encoding: 'utf8', timeout: 5000,
    };
  }

  function run(mode, args = []) {
    const result = spawnSync('./scripts/backup.sh', [...args, output], backupOptions(mode, args));
    assert.equal(result.error, undefined);
    return result;
  }
  for (const [mode, status, reason] of [
    ['interrupted', 13, /バックアップの作成に失敗/],
    ['invalid', 1, /バックアップの検証に失敗/],
    ['publish-failed', 17, /検証済みバックアップを保存先に配置できません/],
  ]) {
    const failed = run(mode);
    assert.equal(failed.status, status, failed.stderr);
    assert.equal(failed.stdout, '');
    assert.match(failed.stderr, reason);
    assert.deepEqual(await readdir(output), []);
  }
  const first = run('success');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stderr.trim(), '{"valid":true}');
  const filename = first.stdout.trim();
  assert.match(filename, /\/chat-\d{8}T\d{6}Z-[a-zA-Z0-9]+\.sqlite$/);
  assert.equal((await stat(filename)).mode & 0o777, 0o600);
  const second = run('success');
  assert.equal(second.status, 0, second.stderr);
  assert.notEqual(second.stdout.trim(), filename);
  assert.equal((await readdir(output)).length, 2);
  assert.equal(await readFile(filename, 'utf8'), 'synthetic snapshot');
  assert.equal(await readFile(resolve(directory, 'success-0.sync'), 'utf8'), 'file-sync\narchive-sync\n'.repeat(2));

  const existing = (await readdir(output)).sort();
  for (const [mode, status, reason] of [
    ['file-sync-failed', 19, /バックアップと検証結果の同期に失敗/],
    ['report-failed', 17, /検証結果を保存先に配置できません/],
    ['report-sync-failed', 19, /検証結果を配置した後の保存先の同期に失敗/],
    ['publish-failed', 17, /検証済みバックアップを保存先に配置できません/],
    ['rollback-sync-failed', 17, /検証結果を取り除いた後の保存先の同期に失敗/],
  ]) {
    const failed = run(mode, ['--report']);
    assert.equal(failed.status, status, failed.stderr);
    assert.equal(failed.stdout, '');
    assert.match(failed.stderr, reason);
    assert.deepEqual((await readdir(output)).sort(), existing);
  }
  const withReport = run('success', ['--report']);
  assert.equal(withReport.status, 0, withReport.stderr);
  const reportedPath = withReport.stdout.trim();
  const reportPath = `${reportedPath}.report.json`;
  assert.match(reportedPath, /\/chat-\d{8}T\d{6}Z-[a-zA-Z0-9]+\.sqlite$/);
  assert.equal((await stat(reportPath)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(reportPath, 'utf8')), { valid: true, sha256, bytes });
  assert.deepEqual(JSON.parse(withReport.stderr), { valid: true, sha256, bytes });
  assert.equal(await readFile(reportedPath, 'utf8'), 'synthetic snapshot');
  assert.equal((await readdir(output)).length, 4);
  assert.equal(await readFile(resolve(directory, 'success-1.sync'), 'utf8'), 'file-sync\nreport-sync\narchive-sync\n');

  const beforeFailedSync = await readdir(output);
  const failedSync = run('archive-sync-failed', ['--report']);
  assert.equal(failedSync.status, 19, failedSync.stderr);
  assert.equal(failedSync.stdout, '');
  assert.match(failedSync.stderr, /バックアップを配置しましたが、保存先の同期に失敗/);
  const published = (await readdir(output)).filter(entry => !beforeFailedSync.includes(entry)).sort();
  assert.equal(published.length, 2);
  assert.equal(published[1], `${published[0]}.report.json`);
  assert(failedSync.stderr.includes(resolve(output, published[0])));
  assert.equal(await readFile(resolve(output, published[0]), 'utf8'), 'synthetic snapshot');
  assert.deepEqual(JSON.parse(await readFile(resolve(output, published[1]), 'utf8')), { valid: true, sha256, bytes });

  const portable = run('host-sync', ['--report']);
  assert.equal(portable.status, 0, portable.stderr);
  assert.equal(await readFile(resolve(directory, 'host-sync-1.sync'), 'utf8'), 'host-sync\n'.repeat(3));

  const beforeParallel = await readdir(output);
  const [parallelSuccess, parallelFailure] = await Promise.all(
    ['parallel-success', 'parallel-publish-failed'].map(mode => new Promise(resolve => {
      const args = ['--report'];
      execFile('./scripts/backup.sh', [...args, output], backupOptions(mode, args), (error, stdout, stderr) => {
        resolve({ status: error ? error.code : 0, stdout, stderr });
      });
    })),
  );
  assert.equal(parallelSuccess.status, 0, parallelSuccess.stderr);
  assert.equal(parallelFailure.status, 17, parallelFailure.stderr);
  assert.equal(parallelFailure.stdout, '');
  const successfulPath = parallelSuccess.stdout.trim();
  const successfulName = basename(successfulPath);
  assert.deepEqual((await readdir(output)).sort(), [...beforeParallel, successfulName, `${successfulName}.report.json`].sort());
  assert.equal(await readFile(successfulPath, 'utf8'), 'synthetic snapshot');
  assert.deepEqual(JSON.parse(await readFile(`${successfulPath}.report.json`, 'utf8')), { valid: true, sha256, bytes });
  assert.equal(await readFile(resolve(directory, 'parallel-success-1.sync'), 'utf8'), 'file-sync\nreport-sync\narchive-sync\n');
  assert.equal(await readFile(resolve(directory, 'parallel-publish-failed-1.sync'), 'utf8'), 'file-sync\nreport-sync\nrollback-sync\n');
});

test('backup exports and restores strip authentication credentials while preserving live credentials', { timeout: 20_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'redacted-backup-');
  const member = await login(url, 'member');
  const issued = await request(url, '/api/admin/users/member/password-reset', { cookie: admin, method: 'POST', status: 201 });
  const { payload: { id } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '保存するチャンネル', invitees: ['member'] }, status: 201,
  });
  const endpoint = `/api/channels/${id}/messages`;
  await request(url, endpoint, { cookie: member, json: { text: '保存する本文' }, status: 201 });
  const sourcePath = resolve(directory, 'chat.sqlite');
  const legacyPath = resolve(directory, 'legacy.sqlite');
  const source = new DatabaseSync(sourcePath);
  const retired = Buffer.alloc(32, 0xd9);
  let totpCredential;
  let fingerprints;
  try {
    source.exec('PRAGMA secure_delete = OFF');
    totpCredential = source.prepare("SELECT secret, last_step FROM admin_totp_credentials WHERE user_id = 'admin'").get();
    source.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(retired, 'member', Date.now() + 60_000);
    source.prepare('DELETE FROM sessions WHERE token_hash = ?').run(retired);
    fingerprints = [
      ...source.prepare('SELECT token_hash FROM sessions').all(),
      ...source.prepare('SELECT token_hash FROM password_resets').all(),
    ].map(row => Buffer.from(row.token_hash));
    assert(fingerprints.length >= 3);
    await sqliteBackup(source, legacyPath);
  } finally {
    source.close();
  }

  const legacy = await readFile(legacyPath);
  for (const fingerprint of fingerprints) assert(legacy.includes(fingerprint));
  assert(legacy.includes(retired));
  assert(legacy.includes(totpCredential.secret));
  const result = await databaseCommand(directory, 'backup');
  assert.equal(result.code, 0, result.error);
  for (const fingerprint of [...fingerprints, retired]) assert(!result.output.includes(fingerprint));
  assert(!result.output.includes(totpCredential.secret));
  const outputPath = resolve(directory, 'redacted.sqlite');
  await writeFile(outputPath, result.output, { flag: 'wx', mode: 0o600 });
  const output = new DatabaseSync(outputPath, { readOnly: true });
  try {
    assert.equal(output.prepare('SELECT count(*) AS count FROM sessions').get().count, 0);
    assert.equal(output.prepare('SELECT count(*) AS count FROM password_resets').get().count, 0);
    assert.equal(output.prepare('SELECT count(*) AS count FROM admin_totp_credentials').get().count, 0);
    assert.equal(output.prepare('SELECT count(*) AS count FROM account_events WHERE action = ?').get('issue_reset').count, 1);
    assert.equal(output.prepare('SELECT text FROM messages').get().text, '保存する本文');
    assert.equal(output.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    assert.equal(output.prepare('PRAGMA freelist_count').get().freelist_count, 0);
  } finally {
    output.close();
  }

  await request(url, '/api/me', { cookie: admin });
  await request(url, '/api/me', { cookie: member });
  const live = new DatabaseSync(sourcePath, { readOnly: true });
  try {
    const credential = live.prepare('SELECT secret, last_step FROM admin_totp_credentials WHERE user_id = ?').get('admin');
    assert.deepEqual(credential, totpCredential);
  } finally {
    live.close();
  }
  const reset = { id: 'member', code: issued.payload.code, password: 'another-fixture-password-35' };
  const restoredDirectory = resolve(directory, 'legacy-restore');
  const verification = await databaseCommand(restoredDirectory, 'verify', legacy);
  assert.equal(verification.code, 0, verification.error);
  assert.deepEqual(JSON.parse(verification.output), {
    valid: true, users: 2, channels: 1, messages: 1, attachments: 0, sessions: 2, passwordResets: 1,
  });
  await assert.rejects(access(restoredDirectory), { code: 'ENOENT' });
  const incorrectOption = await databaseCommand(restoredDirectory, 'restore', legacy, '--reports');
  assert.equal(incorrectOption.code, 1);
  assert.equal(incorrectOption.output.length, 0);
  assert.match(incorrectOption.error, /restore \[--report\]/);
  await assert.rejects(access(restoredDirectory), { code: 'ENOENT' });
  const imported = await databaseCommand(restoredDirectory, 'restore', legacy, '--report');
  assert.equal(imported.code, 0, imported.error);
  assert.deepEqual(JSON.parse(imported.output), {
    restored: true, users: 2, channels: 1, messages: 1, attachments: 0, sessions: 0, passwordResets: 0,
  });
  const restoredPath = resolve(restoredDirectory, 'chat.sqlite');
  assert(!(await readFile(restoredPath)).includes(totpCredential.secret));
  const restoredDb = new DatabaseSync(restoredPath, { readOnly: true });
  try {
    assert.equal(restoredDb.prepare('SELECT count(*) AS count FROM admin_totp_credentials').get().count, 0);
  } finally {
    restoredDb.close();
  }
  const refusalToReplace = await databaseCommand(restoredDirectory, 'restore', result.output, '--report');
  assert.equal(refusalToReplace.code, 1);
  assert.equal(refusalToReplace.output.length, 0);
  assert.match(refusalToReplace.error, /空のボリューム/);
  const restored = await start(restoredDirectory, false, { enrollAdmin: false });
  try {
    await request(restored.url, '/api/me', { cookie: member, status: 401 });
    await request(restored.url, '/api/password/reset', { json: reset, status: 403 });
    assert.equal(await login(restored.url, 'admin', 403), 'totp_setup');
    const reenrolled = await databaseCommand(restoredDirectory, 'setup-admin-totp', undefined, 'admin');
    assert.equal(reenrolled.code, 0, reenrolled.error);
    const restoredAdmin = await login(restored.url, 'admin');
    await request(restored.url, '/api/admin/users', { cookie: restoredAdmin });
    const restoredMember = await login(restored.url, 'member');
    assert.equal((await request(restored.url, endpoint, { cookie: restoredMember })).payload.items[0].text, '保存する本文');
  } finally {
    await restored.stop();
  }
  await request(url, '/api/password/reset', { json: reset });
});

test('backup verification reports counts and rejects invalid snapshots before installation', { timeout: 20_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'verify-backup-');
  const { payload: { id } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '検証するチャンネル', invitees: ['member'] }, status: 201,
  });
  const { payload: { item: text } } = await request(url, `/api/channels/${id}/messages`, {
    cookie: admin, json: { text: '合成本文' }, status: 201,
  });
  const bytes = Buffer.from('synthetic file');
  const { payload: { item: file } } = await request(url, `/api/channels/${id}/files`, {
    cookie: admin, method: 'POST', body: bytes, status: 201,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': 'fixture.bin' },
  });
  await request(url, `/api/channels/${id}/files`, {
    cookie: admin, method: 'POST', body: Buffer.alloc(0), status: 201,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': 'empty.bin' },
  });
  const snapshot = await databaseCommand(directory, 'backup');
  assert.equal(snapshot.code, 0, snapshot.error);
  const report = { valid: true, users: 2, channels: 1, messages: 3, attachments: 2, sessions: 0, passwordResets: 0 };
  const verified = await databaseCommand(directory, 'verify', snapshot.output);
  assert.equal(verified.code, 0, verified.error);
  assert.deepEqual(JSON.parse(verified.output), report);
  const sha256 = createHash('sha256').update(snapshot.output).digest('hex');
  const sizedReport = { ...report, sha256, bytes: snapshot.output.length };
  const verifiedWithSha256 = await databaseCommand(directory, 'verify', snapshot.output, '--sha256');
  assert.equal(verifiedWithSha256.code, 0, verifiedWithSha256.error);
  assert.deepEqual(JSON.parse(verifiedWithSha256.output), sizedReport);
  await request(url, '/api/me', { cookie: admin });

  const candidate = resolve(directory, 'candidate.sqlite');
  await writeFile(candidate, snapshot.output, { flag: 'wx', mode: 0o600 });
  const db = new DatabaseSync(candidate);
  t.after(() => db.close());
  db.exec(`
    DROP TABLE password_resets;
    DROP TABLE message_withdrawals;
    DROP TABLE message_reactions;
    DROP TABLE message_activity;
  `);
  const olderBackup = await readFile(candidate);
  const olderSnapshot = await databaseCommand(directory, 'verify', olderBackup);
  assert.equal(olderSnapshot.code, 0, olderSnapshot.error);
  assert.deepEqual(JSON.parse(olderSnapshot.output), report);

  const checksumDestination = resolve(directory, 'checked-restore');
  const invalidSha256 = await databaseCommand(checksumDestination, 'restore', snapshot.output, '--expect-sha256', 'invalid');
  assert.equal(invalidSha256.code, 1);
  assert.match(invalidSha256.error, /64桁の16進数/);
  await assert.rejects(access(checksumDestination), { code: 'ENOENT' });
  const wrongBackup = await databaseCommand(checksumDestination, 'restore', olderBackup,
    '--report', '--expect-sha256', sha256);
  assert.equal(wrongBackup.code, 1);
  assert.equal(wrongBackup.output.length, 0);
  assert.match(wrongBackup.error, /SHA-256 が指定した値と一致しません/);
  assert.deepEqual(await readdir(checksumDestination), []);
  const matchingBackup = await databaseCommand(checksumDestination, 'restore', snapshot.output,
    '--expect-sha256', sha256.toUpperCase(), '--report');
  assert.equal(matchingBackup.code, 0, matchingBackup.error);
  assert.deepEqual(JSON.parse(matchingBackup.output), {
    restored: true, users: 2, channels: 1, messages: 3, attachments: 2, sessions: 0, passwordResets: 0, sha256,
  });

  const reportFile = resolve(directory, 'snapshot.report.json');
  const reportDestination = resolve(directory, 'report-checked-restore');
  async function refuseReport(reason, ...args) {
    const result = await databaseCommand(reportDestination, 'restore', snapshot.output,
      '--expect-report', reportFile, '--report', ...args);
    assert.equal(result.code, 1, result.error);
    assert.equal(result.output.length, 0);
    assert.match(result.error, reason);
    await assert.rejects(access(reportDestination), { code: 'ENOENT' });
  }
  await refuseReport(/検証レポートを読み込めません/);
  await writeFile(reportFile, '{', { mode: 0o600 });
  await refuseReport(/検証レポートを読み込めません/);
  await writeFile(reportFile, JSON.stringify({ valid: false, sha256 }));
  await refuseReport(/検証レポートに有効な SHA-256 がありません/);
  await writeFile(reportFile, verified.output);
  await refuseReport(/検証レポートに有効な SHA-256 がありません/);
  await writeFile(reportFile, JSON.stringify({ ...sizedReport, bytes: '100' }));
  await refuseReport(/検証レポートに有効なバイト数がありません/);
  await writeFile(reportFile, verifiedWithSha256.output);
  await refuseReport(/どちらか一方を指定してください/, '--expect-sha256', sha256);
  const verifyDestination = resolve(directory, 'verify-against-report');
  const verifiedAgainstReport = await databaseCommand(verifyDestination, 'verify', snapshot.output, '--expect-report', reportFile);
  assert.equal(verifiedAgainstReport.code, 0, verifiedAgainstReport.error);
  assert.deepEqual(JSON.parse(verifiedAgainstReport.output), sizedReport);
  const verifiedAgainstPipedReport = await databaseCommand(verifyDestination, 'verify',
    Buffer.concat([verifiedWithSha256.output, snapshot.output]), '--expect-report', '-');
  assert.equal(verifiedAgainstPipedReport.code, 0, verifiedAgainstPipedReport.error);
  assert.deepEqual(JSON.parse(verifiedAgainstPipedReport.output), sizedReport);
  const legacyReport = Buffer.from(JSON.stringify({ ...report, sha256 }) + '\n');
  const verifiedAgainstLegacyReport = await databaseCommand(verifyDestination, 'verify',
    Buffer.concat([legacyReport, snapshot.output]), '--expect-report', '-');
  assert.equal(verifiedAgainstLegacyReport.code, 0, verifiedAgainstLegacyReport.error);
  assert.deepEqual(JSON.parse(verifiedAgainstLegacyReport.output), sizedReport);
  const refusedVerification = await databaseCommand(verifyDestination, 'verify',
    Buffer.concat([verifiedWithSha256.output, olderBackup]), '--expect-report', '-');
  assert.equal(refusedVerification.code, 1);
  assert.equal(refusedVerification.output.length, 0);
  assert.match(refusedVerification.error, /SHA-256 が指定した値と一致しません/);
  await assert.rejects(access(verifyDestination), { code: 'ENOENT' });

  const wrongReportBackup = await databaseCommand(reportDestination, 'restore', olderBackup,
    '--expect-report', reportFile, '--report');
  assert.equal(wrongReportBackup.code, 1, wrongReportBackup.error);
  assert.equal(wrongReportBackup.output.length, 0);
  assert.match(wrongReportBackup.error, /SHA-256 が指定した値と一致しません/);
  assert.deepEqual(await readdir(reportDestination), []);
  const matchingReportBackup = await databaseCommand(reportDestination, 'restore', snapshot.output,
    '--expect-report', reportFile, '--report');
  assert.equal(matchingReportBackup.code, 0, matchingReportBackup.error);
  assert.deepEqual(JSON.parse(matchingReportBackup.output), JSON.parse(matchingBackup.output));

  const pipedDestination = resolve(directory, 'piped-report-restore');
  async function restorePipedBackup(input) {
    return databaseCommand(pipedDestination, 'restore', input, '--expect-report', '-', '--report');
  }
  const truncatedPipedReport = await restorePipedBackup(verifiedWithSha256.output.subarray(0, -1));
  assert.equal(truncatedPipedReport.code, 1);
  assert.match(truncatedPipedReport.error, /検証レポートの行が途中で切れています/);
  const oversizedPipedReport = await restorePipedBackup(Buffer.alloc(4097, ' '));
  assert.equal(oversizedPipedReport.code, 1);
  assert.match(oversizedPipedReport.error, /4096 バイト以内の1行/);
  assert.equal(truncatedPipedReport.output.length + oversizedPipedReport.output.length, 0);
  await assert.rejects(access(pipedDestination), { code: 'ENOENT' });

  const wrongPipedBackup = await restorePipedBackup(Buffer.concat([verifiedWithSha256.output, olderBackup]));
  assert.equal(wrongPipedBackup.code, 1);
  assert.equal(wrongPipedBackup.output.length, 0);
  assert.match(wrongPipedBackup.error, /SHA-256 が指定した値と一致しません/);
  assert.deepEqual(await readdir(pipedDestination), []);
  const matchingPipedBackup = await restorePipedBackup(Buffer.concat([verifiedWithSha256.output, snapshot.output]));
  assert.equal(matchingPipedBackup.code, 0, matchingPipedBackup.error);
  assert.deepEqual(JSON.parse(matchingPipedBackup.output), JSON.parse(matchingBackup.output));

  const stalePageCount = Buffer.from(snapshot.output);
  stalePageCount.writeUInt32BE(stalePageCount.readUInt32BE(28) - 1, 28);
  stalePageCount.writeUInt32BE((stalePageCount.readUInt32BE(24) ^ 1) >>> 0, 92);
  const verifiedStale = await databaseCommand(directory, 'verify', stalePageCount);
  assert.equal(verifiedStale.code, 0, verifiedStale.error);
  assert.deepEqual(JSON.parse(verifiedStale.output), report);
  const restoredStale = await databaseCommand(resolve(directory, 'stale-page-count-restore'), 'restore', stalePageCount);
  assert.equal(restoredStale.code, 0, restoredStale.error);

  const staleReport = await databaseCommand(directory, 'verify', stalePageCount, '--sha256');
  assert.equal(staleReport.code, 0, staleReport.error);
  const badSizeDestination = resolve(directory, 'report-size-mismatch');
  for (const command of ['verify', 'restore']) {
    for (const input of [Buffer.concat([stalePageCount, Buffer.alloc(1)]), stalePageCount.subarray(0, -1)]) {
      const badSize = await databaseCommand(badSizeDestination, command,
        Buffer.concat([staleReport.output, input]), '--expect-report', '-');
      assert.equal(badSize.code, 1);
      assert.equal(badSize.output.length, 0);
      assert.match(badSize.error, /バイト数が検証レポートと一致しません/);
    }
  }
  assert.deepEqual(await readdir(badSizeDestination), []);

  const destination = resolve(directory, 'verify-restore');
  await mkdir(destination);
  async function reject(input, reason) {
    for (const command of ['verify', 'restore']) {
      const refused = await databaseCommand(destination, command, input);
      assert.equal(refused.code, 1, refused.error);
      assert.equal(refused.output.length, 0);
      assert.match(refused.error, reason);
      await assert.rejects(access(resolve(destination, 'chat.sqlite')), { code: 'ENOENT' });
    }
  }
  await reject(Buffer.alloc(0), /先頭が途中で切れています/);
  await reject(snapshot.output.subarray(0, 15), /先頭が途中で切れています/);
  await reject(Buffer.from('SQLite format 3x'), /ファイル形式と一致しません/);
  await reject(snapshot.output.subarray(0, 512), /database|SQLite/i);
  await reject(Buffer.concat([snapshot.output, Buffer.alloc(1)]), /バイト数がページ構成と一致しません/);
  await reject(Buffer.concat([snapshot.output, snapshot.output]), /バイト数がページ構成と一致しません/);
  db.exec('PRAGMA foreign_keys = OFF');
  const moveFile = db.prepare('UPDATE attachments SET message_id = ? WHERE message_id = ?');
  moveFile.run(987654, file.id);
  await reject(await readFile(candidate), /整合性/);
  moveFile.run(text.id, 987654);
  await reject(await readFile(candidate), /添付と投稿の整合性/);
  moveFile.run(file.id, text.id);
  const resize = db.prepare('UPDATE attachments SET size = ? WHERE message_id = ?');
  resize.run(bytes.length + 1, file.id);
  await reject(await readFile(candidate), /添付と投稿の整合性/);
  resize.run(bytes.length, file.id);
  const renameFile = db.prepare('UPDATE attachments SET name = ? WHERE message_id = ?');
  for (const name of [' fixture.bin ', '', '記'.repeat(86)]) {
    renameFile.run(name, file.id);
    await reject(await readFile(candidate), /添付ファイル名が共有名の規則に一致しません/);
  }
  db.prepare('DELETE FROM attachments WHERE message_id = ?').run(file.id);
  await reject(await readFile(candidate), /保存されていない添付/);
  db.exec('ALTER TABLE messages RENAME COLUMN text TO previous_text');
  await reject(await readFile(candidate), /バックアップ形式/);

  const { payload: { id: otherChannel } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '別の検証チャンネル', invitees: ['member'] }, status: 201,
  });
  await request(url, `/api/channels/${id}/messages/${text.id}`, { cookie: admin, method: 'DELETE' });
  await request(url, `/api/channels/${id}/messages/${file.id}`, { cookie: admin, method: 'DELETE' });
  const withdrawn = await databaseCommand(directory, 'backup');
  assert.equal(withdrawn.code, 0, withdrawn.error);
  const retained = await databaseCommand(directory, 'verify', withdrawn.output);
  assert.equal(retained.code, 0, retained.error);
  assert.deepEqual(JSON.parse(retained.output), { ...report, channels: 2, attachments: 1 });
  const inconsistent = resolve(directory, 'inconsistent-withdrawal.sqlite');
  await writeFile(inconsistent, withdrawn.output, { mode: 0o600 });
  const withdrawnDb = new DatabaseSync(inconsistent);
  try {
    withdrawnDb.prepare('INSERT INTO attachments (message_id, name, size, content) VALUES (?, ?, ?, ?)')
      .run(file.id, 'fixture.bin', bytes.length, bytes);
    await reject(await readFile(inconsistent), /添付と投稿の整合性/);
    withdrawnDb.prepare('DELETE FROM attachments WHERE message_id = ?').run(file.id);
    const updateText = withdrawnDb.prepare('UPDATE messages SET text = ? WHERE id = ?');
    updateText.run('合成の残存本文', text.id);
    await reject(await readFile(inconsistent), /投稿の取り消し記録と保存内容が一致しません/);
    updateText.run(null, text.id);
    withdrawnDb.prepare('UPDATE message_withdrawals SET channel_id = ? WHERE message_id = ?').run(otherChannel, text.id);
    await reject(await readFile(inconsistent), /投稿の取り消し記録と保存内容が一致しません/);
  } finally {
    withdrawnDb.close();
  }
});

test('backup verification checks staff approval and suspension against account history', { timeout: 20_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'backup-account-state-');
  const setAccess = (id, suspended) => request(url, `/api/admin/users/${id}/access`, { cookie: admin, json: { suspended } });
  for (const id of ['resumed', 'declined']) {
    await request(url, '/api/register', { json: { id, password, fullName: '検証用職員' }, status: 202 });
    await request(url, `/api/admin/users/${id}`, {
      cookie: admin, json: { decision: id === 'resumed' ? 'approved' : 'rejected' },
    });
  }
  await setAccess('member', true);
  await setAccess('resumed', true);
  await setAccess('resumed', false);

  const snapshot = await databaseCommand(directory, 'backup');
  assert.equal(snapshot.code, 0, snapshot.error);
  const verified = await databaseCommand(directory, 'verify', snapshot.output);
  assert.equal(verified.code, 0, verified.error);

  const variations = [
    ["INSERT INTO user_suspensions (user_id) VALUES ('admin')", /利用停止記録が承認済みの職員/],
    ["DELETE FROM user_suspensions WHERE user_id = 'member'", /利用停止状態と操作履歴/],
    ["INSERT INTO user_suspensions (user_id) VALUES ('resumed')", /利用停止状態と操作履歴/],
    ["UPDATE users SET status = 'pending' WHERE id = 'declined'", /承認状態と操作履歴/],
    ['DROP TABLE user_suspensions', /利用停止状態を保存するテーブル/],
  ];
  const rejected = resolve(directory, 'rejected-account-state');
  for (const [index, [sql, reason]] of variations.entries()) {
    const candidate = resolve(directory, `account-state-${index}.sqlite`);
    await writeFile(candidate, snapshot.output, { flag: 'wx', mode: 0o600 });
    const db = new DatabaseSync(candidate);
    try {
      db.exec(sql);
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
    } finally {
      db.close();
    }
    const bytes = await readFile(candidate);
    for (const command of ['verify', 'restore']) {
      const refused = await databaseCommand(rejected, command, bytes);
      assert.equal(refused.code, 1, refused.error);
      assert.match(refused.error, reason);
      await assert.rejects(access(resolve(rejected, 'chat.sqlite')), { code: 'ENOENT' });
    }
  }

  const legacy = resolve(directory, 'before-account-history.sqlite');
  await writeFile(legacy, snapshot.output, { flag: 'wx', mode: 0o600 });
  const db = new DatabaseSync(legacy);
  try {
    db.exec('DROP TABLE account_events');
  } finally {
    db.close();
  }
  for (const [label, bytes] of [['current', snapshot.output], ['legacy', await readFile(legacy)]]) {
    const destination = resolve(directory, `restored-account-state-${label}`);
    const restored = await databaseCommand(destination, 'restore', bytes);
    assert.equal(restored.code, 0, restored.error);
    const app = await start(destination, false);
    try {
      assert.equal(await login(app.url, 'member', 403), 'suspended');
      await login(app.url, 'resumed');
    } finally {
      await app.stop();
    }
  }
});

test('backup verification checks reply and pin references', { timeout: 20_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'backup-message-links-');
  async function channel(title) {
    const { payload } = await request(url, '/api/channels', {
      cookie: admin, json: { title, invitees: ['member'] }, status: 201,
    });
    return payload.id;
  }
  async function post(room, text, replyTo = null) {
    const { payload } = await request(url, `/api/channels/${room}/messages`, {
      cookie: admin, json: { text, replyTo }, status: 201,
    });
    return payload.item.id;
  }
  const room = await channel('返信と固定を検証するチャンネル');
  const other = await channel('別の合成チャンネル');
  const outside = await post(other, '別の合成投稿');
  const parent = await post(room, '固定する合成投稿');
  const withdrawn = await post(room, '取り消す合成投稿');
  const reply = await post(room, '合成の返信', parent);
  await post(room, '返信先を後で取り消す合成返信', withdrawn);
  const withdrawnReply = await post(room, '取り消す合成返信', parent);
  await request(url, `/api/channels/${room}/pins/${parent}`, { cookie: admin, method: 'PUT' });
  await request(url, `/api/channels/${room}/messages/${withdrawn}`, { cookie: admin, method: 'DELETE' });
  await request(url, `/api/channels/${room}/messages/${withdrawnReply}`, { cookie: admin, method: 'DELETE' });
  const snapshot = await databaseCommand(directory, 'backup');
  assert.equal(snapshot.code, 0, snapshot.error);
  const valid = await databaseCommand(directory, 'verify', snapshot.output);
  assert.equal(valid.code, 0, valid.error);

  const variations = [
    ['UPDATE message_replies SET parent_id = ? WHERE message_id = ?', [outside, reply], /返信と返信先/],
    ['UPDATE channel_pins SET channel_id = ? WHERE message_id = ?', [other, parent], /固定記録と投稿/],
    ['INSERT INTO channel_pins (channel_id, message_id) VALUES (?, ?)', [room, withdrawn], /固定記録と投稿/],
    ['INSERT INTO message_replies (message_id, parent_id) VALUES (?, ?)', [withdrawnReply, parent], /返信と返信先/],
  ];
  const destination = resolve(directory, 'verify-message-links');
  for (const [index, [sql, parameters, reason]] of variations.entries()) {
    const candidate = resolve(directory, `message-links-${index}.sqlite`);
    await writeFile(candidate, snapshot.output, { flag: 'wx', mode: 0o600 });
    const db = new DatabaseSync(candidate);
    try {
      db.prepare(sql).run(...parameters);
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
    } finally {
      db.close();
    }
    const bytes = await readFile(candidate);
    for (const command of ['verify', 'restore']) {
      const refused = await databaseCommand(destination, command, bytes);
      assert.equal(refused.code, 1, refused.error);
      assert.equal(refused.output.length, 0);
      assert.match(refused.error, reason);
      await assert.rejects(access(resolve(destination, 'chat.sqlite')), { code: 'ENOENT' });
    }
  }

  const older = resolve(directory, 'before-message-links.sqlite');
  await writeFile(older, snapshot.output, { flag: 'wx', mode: 0o600 });
  const db = new DatabaseSync(older);
  try {
    db.exec('DROP TABLE message_replies; DROP TABLE channel_pins');
  } finally {
    db.close();
  }
  const legacy = await databaseCommand(directory, 'verify', await readFile(older));
  assert.equal(legacy.code, 0, legacy.error);
});

test('backup verification checks the saved read position against its channel', { timeout: 20_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'backup-read-positions-');
  const member = await login(url, 'member');
  async function channel(title) {
    const { payload } = await request(url, '/api/channels', {
      cookie: admin, json: { title, invitees: ['member'] }, status: 201,
    });
    return `/api/channels/${payload.id}`;
  }
  async function post(room, text) {
    const { payload: { item } } = await request(url, `${room}/messages`, { cookie: admin, json: { text }, status: 201 });
    return item.id;
  }

  const room = await channel('既読位置を確認する合成チャンネル');
  const other = await channel('別の合成チャンネル');
  const read = await post(room, '確認済みの合成連絡');
  const firstUnread = await post(room, '未読の合成連絡');
  const outside = await post(other, '別の会話の合成連絡');
  await request(url, `${room}/read`, { cookie: member, json: { through: read } });
  await request(url, `${room}/messages/${read}`, { cookie: admin, method: 'DELETE' });
  const snapshot = await databaseCommand(directory, 'backup');
  assert.equal(snapshot.code, 0, snapshot.error);
  const valid = await databaseCommand(directory, 'verify', snapshot.output);
  assert.equal(valid.code, 0, valid.error);

  const candidate = resolve(directory, 'read-position.sqlite');
  const rejected = resolve(directory, 'rejected-read-position');
  await writeFile(candidate, snapshot.output, { flag: 'wx', mode: 0o600 });
  const db = new DatabaseSync(candidate);
  try {
    const update = db.prepare('UPDATE channel_reads SET read_through = ? WHERE user_id = ? AND read_through = ?');
    let previous = read;
    for (const position of [outside, outside + 1]) {
      assert.equal(update.run(position, 'member', previous).changes, 1);
      previous = position;
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
      const bytes = await readFile(candidate);
      for (const command of ['verify', 'restore']) {
        const refused = await databaseCommand(rejected, command, bytes);
        assert.equal(refused.code, 1, refused.error);
        assert.match(refused.error, /既読位置とチャンネル内の投稿/);
        await assert.rejects(access(resolve(rejected, 'chat.sqlite')), { code: 'ENOENT' });
      }
    }
    db.exec('DROP TABLE channel_reads');
  } finally {
    db.close();
  }

  for (const [label, bytes, readThrough, unread] of [
    ['current', snapshot.output, read, firstUnread],
    ['legacy', await readFile(candidate), firstUnread, null],
  ]) {
    const destination = resolve(directory, `restored-read-position-${label}`);
    const restored = await databaseCommand(destination, 'restore', bytes);
    assert.equal(restored.code, 0, restored.error);
    const app = await start(destination, false);
    try {
      const cookie = await login(app.url, 'member');
      const { payload } = await request(app.url, `${room}/messages?unread=1`, { cookie });
      assert.equal(payload.readThrough, readThrough);
      assert.equal(payload.firstUnread, unread);
    } finally {
      await app.stop();
    }
  }
});

test('backup verification checks retry receipts against saved submissions and channel creation', { timeout: 20_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'backup-retry-receipts-');
  const creation = { cookie: admin, headers: { 'Idempotency-Key': '1'.repeat(32) },
    json: { title: '再試行を確認する合成チャンネル', invitees: ['member'] } };
  const { payload: { id } } = await request(url, '/api/channels', { ...creation, status: 201 });
  const { payload: { id: other } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '別の合成チャンネル', invitees: ['member'] }, status: 201,
  });
  const room = `/api/channels/${id}`;
  const submission = { cookie: admin, headers: { 'Idempotency-Key': '2'.repeat(32) }, json: { text: '取り消す合成投稿' } };
  const { payload: { item } } = await request(url, `${room}/messages`, { ...submission, status: 201 });
  await request(url, `${room}/messages/${item.id}`, { cookie: admin, method: 'DELETE' });
  const invitation = { cookie: admin, headers: { 'Idempotency-Key': 'a3'.repeat(16) }, json: { invitees: ['member'] } };
  await request(url, `${room}/members`, invitation);
  await request(url, `${room}/members/member`, { cookie: admin, method: 'DELETE' });

  const snapshot = await databaseCommand(directory, 'backup');
  assert.equal(snapshot.code, 0, snapshot.error);
  const valid = await databaseCommand(directory, 'verify', snapshot.output);
  assert.equal(valid.code, 0, valid.error);
  const restoredDirectory = resolve(directory, 'restored-retry-receipts');
  const restored = await databaseCommand(restoredDirectory, 'restore', snapshot.output);
  assert.equal(restored.code, 0, restored.error);
  const app = await start(restoredDirectory, false);
  try {
    const cookie = await login(app.url, 'admin');
    assert.equal((await request(app.url, '/api/channels', { ...creation, cookie })).payload.id, id);
    const replayed = await request(app.url, `${room}/messages`, { ...submission, cookie });
    assert.equal(replayed.payload.item.id, item.id);
    assert.equal(replayed.payload.item.text, null);
    await request(app.url, `${room}/members`, { ...invitation, cookie });
    const members = await request(app.url, `${room}/members`, { cookie });
    assert.deepEqual(members.payload.items.map(member => member.id), ['admin']);
  } finally {
    await app.stop();
  }

  const variations = [
    ['UPDATE submission_receipts SET channel_id = ?', [other], /送信記録と投稿/],
    ['UPDATE submission_receipts SET author_id = ?', ['member'], /送信記録と投稿/],
    ['UPDATE channel_creation_receipts SET creator_id = ?', ['member'], /作成記録とチャンネル/],
    ['UPDATE channel_invitation_receipts SET request_id = ?', ['g'.repeat(32)], /再試行記録の形式/],
    ['UPDATE channel_invitation_receipts SET request_id = ?', ['A'.repeat(32)], /再試行記録の形式/],
    ['UPDATE channel_invitation_receipts SET request_id = ?', ['a'.repeat(32) + '\0b'], /再試行記録の形式/],
    ['UPDATE channel_invitation_receipts SET fingerprint = zeroblob(31)', [], /再試行記録の形式/],
  ];
  const rejected = resolve(directory, 'rejected-retry-receipts');
  for (const [index, [sql, parameters, reason]] of variations.entries()) {
    const candidate = resolve(directory, `retry-receipt-${index}.sqlite`);
    await writeFile(candidate, snapshot.output, { flag: 'wx', mode: 0o600 });
    const db = new DatabaseSync(candidate);
    try {
      assert.equal(db.prepare(sql).run(...parameters).changes, 1);
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
    } finally {
      db.close();
    }
    const bytes = await readFile(candidate);
    for (const command of ['verify', 'restore']) {
      const refused = await databaseCommand(rejected, command, bytes);
      assert.equal(refused.code, 1, refused.error);
      assert.match(refused.error, reason);
      await assert.rejects(access(resolve(rejected, 'chat.sqlite')), { code: 'ENOENT' });
    }
  }

  const legacy = resolve(directory, 'before-retry-receipts.sqlite');
  await writeFile(legacy, snapshot.output, { flag: 'wx', mode: 0o600 });
  const db = new DatabaseSync(legacy);
  try {
    db.exec('DROP TABLE submission_receipts; DROP TABLE channel_creation_receipts; DROP TABLE channel_invitation_receipts');
  } finally {
    db.close();
  }
  const older = await databaseCommand(directory, 'verify', await readFile(legacy));
  assert.equal(older.code, 0, older.error);
});

test('backup verification checks channel access against membership and management history', { timeout: 20_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'backup-channel-access-');
  const { payload: { id } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '管理の復元を検証', invitees: ['member'] }, status: 201,
  });
  await request(url, `/api/channels/${id}/manager`, { cookie: admin, json: { target: 'member' } });
  await request(url, '/api/admin/users/member/access', { cookie: admin, json: { suspended: true } });
  const snapshot = await databaseCommand(directory, 'backup');
  assert.equal(snapshot.code, 0, snapshot.error);
  const verified = await databaseCommand(directory, 'verify', snapshot.output);
  assert.equal(verified.code, 0, verified.error);

  const candidate = resolve(directory, 'access-candidate.sqlite');
  const destination = resolve(directory, 'verify-channel-access');
  await writeFile(candidate, snapshot.output, { flag: 'wx', mode: 0o600 });
  const db = new DatabaseSync(candidate);
  t.after(() => db.close());

  async function reject(reason) {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
    const bytes = await readFile(candidate);
    for (const command of ['verify', 'restore']) {
      const refused = await databaseCommand(destination, command, bytes);
      assert.equal(refused.code, 1, refused.error);
      assert.match(refused.error, reason);
      assert.equal(refused.output.length, 0);
      await assert.rejects(access(resolve(destination, 'chat.sqlite')), { code: 'ENOENT' });
    }
  }

  db.prepare('DELETE FROM channel_managers WHERE channel_id = ?').run(id);
  await reject(/チャンネルの管理者/);
  db.prepare('INSERT INTO channel_managers (channel_id, user_id) VALUES (?, ?)').run(id, 'admin');
  await reject(/引き継ぎの記録/);
  db.prepare('UPDATE channel_managers SET user_id = ? WHERE channel_id = ?').run('member', id);
  db.prepare('DELETE FROM memberships WHERE channel_id = ? AND user_id = ?').run(id, 'admin');
  await reject(/参加状態と操作履歴/);
  db.prepare('INSERT INTO memberships (channel_id, user_id) VALUES (?, ?)').run(id, 'admin');
  db.prepare('UPDATE users SET status = ? WHERE id = ?').run('pending', 'member');
  await reject(/承認済みの職員/);
  db.prepare('UPDATE users SET status = ? WHERE id = ?').run('approved', 'member');
  db.exec('DROP TABLE channel_managers');
  await reject(/管理者の記録/);

  db.exec('DROP TABLE channel_access_events');
  const legacy = await readFile(candidate);
  const imported = await databaseCommand(destination, 'restore', legacy);
  assert.equal(imported.code, 0, imported.error);
  const restored = await start(destination, false);
  try {
    const restoredAdmin = await login(restored.url, 'admin');
    const { payload } = await request(restored.url, `/api/channels/${id}/members`, { cookie: restoredAdmin });
    assert.equal(payload.managerId, 'admin');
    assert.deepEqual(payload.items, [{ id: 'admin', available: true }, { id: 'member', available: false }]);
  } finally {
    await restored.stop();
  }
});

test('admin login requires TOTP, persists its use atomically and rejects replay', async t => {
  const directory = await mkdtemp(resolve(tmpdir(), 'admin-totp-login-'));
  let app;
  t.after(async () => {
    if (app) await app.stop();
    await rm(directory, { recursive: true, force: true });
  });
  app = await start(directory, true, { enrollAdmin: false });
  const { url } = app;
  const attempt = (totp, status) => request(url, '/api/login', { json: { id: 'admin', password, totp }, status });
  const noEnrollment = await attempt(undefined, 403);
  assert.deepEqual(noEnrollment.payload, { error: 'totp_setup' });
  assert.equal(noEnrollment.response.headers.get('Set-Cookie'), null);

  const enrolled = await databaseCommand(directory, 'setup-admin-totp', undefined, 'admin');
  assert.equal(enrolled.code, 0, enrolled.error);
  for (const totp of [undefined, 'invalid']) {
    const denied = await attempt(totp, 401);
    assert.deepEqual(denied.payload, { error: 'totp_required' });
    assert.equal(denied.response.headers.get('Set-Cookie'), null);
  }
  const secret = enrolled.output.toString().trim();
  const totp = TOTP.generate({ secret });
  const unauthorized = await request(url, '/api/login', {
    json: { id: 'admin', password: 'wrong-password-for-test', totp }, status: 401,
  });
  assert.deepEqual(unauthorized.payload, { error: 'credentials' });
  const db = new DatabaseSync(resolve(directory, 'chat.sqlite'));
  try {
    db.exec(`
      CREATE TRIGGER fail_admin_session BEFORE INSERT ON sessions
      BEGIN
        SELECT RAISE(ROLLBACK, 'synthetic session write failure');
      END;
    `);
    const unavailable = await attempt(totp, 500);
    assert.equal(unavailable.response.headers.get('Set-Cookie'), null);
    assert.equal(db.prepare('SELECT last_step FROM admin_totp_credentials').get().last_step, -1);
    db.exec('DROP TRIGGER fail_admin_session');
    const replies = await Promise.all([0, 1].map(() => fetch(url + '/api/login', {
      method: 'POST', headers: { 'X-Chat-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'admin', password, totp }), signal: AbortSignal.timeout(8000),
    })));
    assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 401]);
    const accepted = replies.find(reply => reply.ok);
    const cookie = accepted.headers.get('Set-Cookie').split(';')[0];
    assert.equal(replies.find(reply => !reply.ok).headers.get('Set-Cookie'), null);
    await Promise.all(replies.map(reply => reply.json()));
    await request(url, '/api/admin/users', { cookie });
  } finally {
    db.close();
  }

  await app.stop();
  app = await start(directory, false, { enrollAdmin: false });
  await request(app.url, '/api/login', { json: { id: 'admin', password, totp }, status: 401 });
});

test('login migration revokes old administrator sessions and preserves staff sessions', async t => {
  const { directory, url } = await startWithMember(t, 'admin-totp-migration-');
  const member = await login(url, 'member');
  const token = Buffer.alloc(32, 23).toString('base64url');
  const db = new DatabaseSync(resolve(directory, 'chat.sqlite'));
  try {
    db.exec('ALTER TABLE sessions DROP COLUMN admin_totp_verified');
    db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(createHash('sha256').update(token).digest(), 'admin', Date.now() + 60_000);
  } finally {
    db.close();
  }
  const migrated = await start(directory, false);
  try {
    await request(migrated.url, '/api/admin/users', { cookie: `chat_session=${token}`, status: 401 });
    await request(migrated.url, '/api/me', { cookie: member });
    const admin = await login(migrated.url, 'admin');
    await request(migrated.url, '/api/admin/users', { cookie: admin });
  } finally {
    await migrated.stop();
  }
});

test('operator TOTP setup rotates only an approved administrator key and revokes their sessions', async t => {
  const { directory, url, admin } = await startWithMember(t, 'admin-totp-setup-');
  const member = await login(url, 'member');
  const setup = (...args) => databaseCommand(directory, 'setup-admin-totp', undefined, ...args);

  for (const args of [['member'], ['admin', '--unknown'], ['admin', 'extra']]) {
    const refused = await setup(...args);
    assert.equal(refused.code, 1);
    assert.equal(refused.output.length, 0);
  }
  await request(url, '/api/me', { cookie: admin });
  const enrolled = await setup('admin', '--replace');
  assert.equal(enrolled.code, 0, enrolled.error);
  const firstKey = enrolled.output.toString().trim();
  assert.match(firstKey, /^[A-Z2-7]{32}$/);
  await request(url, '/api/me', { cookie: admin, status: 401 });

  const db = new DatabaseSync(resolve(directory, 'chat.sqlite'));
  try {
    const readKey = db.prepare('SELECT secret, last_step FROM admin_totp_credentials WHERE user_id = ?');
    assert.equal(readKey.get('admin').secret, firstKey);
    assert.equal(readKey.get('admin').last_step, -1);
    const secondLogin = await login(url, 'admin');
    const usedStep = readKey.get('admin').last_step;
    const refused = await setup('admin');
    assert.equal(refused.code, 1);
    assert.equal(refused.output.length, 0);
    assert.equal(readKey.get('admin').secret, firstKey);
    assert.equal(readKey.get('admin').last_step, usedStep);
    await request(url, '/api/me', { cookie: secondLogin });

    const replaced = await setup('admin', '--replace');
    assert.equal(replaced.code, 0, replaced.error);
    const secondKey = replaced.output.toString().trim();
    assert.match(secondKey, /^[A-Z2-7]{32}$/);
    assert.notEqual(secondKey, firstKey);
    assert.equal(readKey.get('admin').secret, secondKey);
    assert.equal(readKey.get('admin').last_step, -1);
    assert.equal(readKey.get('member'), undefined);
    await request(url, '/api/me', { cookie: secondLogin, status: 401 });
    await request(url, '/api/me', { cookie: member });
    const freshAdmin = await login(url, 'admin');
    await request(url, '/api/admin/users', { cookie: freshAdmin });
  } finally {
    db.close();
  }
});

test('administrator recovery and restored snapshots keep account history but revoke recovery codes', { timeout: 20_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'admin-recovery-');
  const newAdminPassword = '\uFEFF管理者の回復用パスワード-93';
  const recovery = await databaseCommand(directory, 'recover-admin', newAdminPassword, 'member');
  assert.equal(recovery.code, 1);
  const same = await databaseCommand(directory, 'recover-admin', password, 'admin');
  assert.equal(same.code, 1);
  const command = await databaseCommand(directory, 'recover-admin', newAdminPassword, 'admin');
  assert.equal(command.code, 0, command.error);
  await request(url, '/api/admin/users', { cookie: admin, status: 401 });
  await login(url, 'admin', 401);
  const freshAdmin = await login(url, 'admin', 200, newAdminPassword);
  const accessPath = '/api/admin/users/member/access';
  for (let index = 0; index < 25; index++) {
    await request(url, accessPath, { cookie: freshAdmin, json: { suspended: true } });
    await request(url, accessPath, { cookie: freshAdmin, json: { suspended: false } });
  }
  const { payload: { code } } = await request(url, '/api/admin/users/member/password-reset', {
    method: 'POST', cookie: freshAdmin, status: 201,
  });
  const { payload: page } = await request(url, '/api/admin/account-events', { cookie: freshAdmin });
  assert.equal(page.items.length, 50);
  assert.equal(page.more, true);
  const { payload: earlier } = await request(url, `/api/admin/account-events?before=${page.items.at(-1).id}`, { cookie: freshAdmin });
  assert.equal(earlier.more, false);
  const recoveryEvent = earlier.items.find(event => event.action === 'recover_admin');
  assert.equal(recoveryEvent.actor, null);
  assert.equal(recoveryEvent.target, 'admin');

  const snapshot = await databaseCommand(directory, 'backup');
  assert.equal(snapshot.code, 0, snapshot.error);
  const restoredDirectory = resolve(directory, 'restored');
  const imported = await databaseCommand(restoredDirectory, 'restore', snapshot.output);
  assert.equal(imported.code, 0, imported.error);
  const restored = await start(restoredDirectory, false);
  try {
    await request(restored.url, '/api/admin/account-events', { cookie: freshAdmin, status: 401 });
    await request(restored.url, '/api/password/reset', {
      json: { id: 'member', code, password: 'other-test-passphrase-60' }, status: 403,
    });
    const authenticated = await login(restored.url, 'admin', 200, newAdminPassword);
    const afterRestore = await request(restored.url, '/api/admin/account-events', { cookie: authenticated });
    assert.deepEqual(afterRestore.payload, page);
  } finally {
    await restored.stop();
  }
});

test('channel list validators omit an unchanged body only after current session checks', { timeout: 15_000 }, async t => {
  const { url, admin } = await startWithMember(t, 'channel-validator-');
  const first = await login(url, 'member');
  const second = await login(url, 'member');
  const target = (await request(url, '/api/me', { cookie: first })).payload.logoutTarget;
  const { payload: { id } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '変更確認用のチャンネル', invitees: ['member'] }, status: 201,
  });
  const room = `/api/channels/${id}`;
  const representation = await request(url, '/api/channels', { cookie: first });
  const tag = representation.response.headers.get('ETag');
  assert.match(tag, /^"[a-zA-Z0-9_-]+"$/);
  const check = (etag, cookie = first, status = 200) => request(url, '/api/channels', {
    cookie, status, headers: { 'If-None-Match': etag },
  });
  const same = await check(`"different", W/${tag}`, first, 304);
  assert.equal(same.payload.length, 0);
  assert.equal(same.response.headers.get('Cache-Control'), 'no-store');
  assert.equal(same.response.headers.get('ETag'), tag);
  const otherSession = await check(tag, second);
  assert.deepEqual(otherSession.payload, representation.payload);
  assert.notEqual(otherSession.response.headers.get('ETag'), tag);
  const stale = await request(url, '/api/channels', {
    cookie: second, status: 409, headers: { 'If-None-Match': tag, 'X-Chat-Session': target },
  });
  assert.equal(stale.response.headers.get('ETag'), null);

  const { payload: { item } } = await request(url, `${room}/messages`, {
    cookie: admin, json: { text: '新しい合成連絡' }, status: 201,
  });
  const unread = await check(tag);
  assert.equal(unread.payload.items[0].unread, true);
  assert.notEqual(unread.response.headers.get('ETag'), tag);
  await request(url, `${room}/read`, { cookie: first, json: { through: item.id } });
  const read = await check(unread.response.headers.get('ETag'));
  assert.equal(read.payload.items[0].unread, false);
  await request(url, `${room}/title`, {
    cookie: admin, method: 'PATCH', json: { title: '更新した名前', previousTitle: '変更確認用のチャンネル' },
  });
  const renamed = await check(read.response.headers.get('ETag'));
  assert.equal(renamed.payload.items[0].title, '更新した名前');
  await request(url, `${room}/members/member`, { cookie: admin, method: 'DELETE' });
  const removed = await check(renamed.response.headers.get('ETag'));
  assert.deepEqual(removed.payload.items, []);
  await request(url, '/api/logout', { cookie: first, method: 'POST' });
  const expired = await check(removed.response.headers.get('ETag'), first, 401);
  assert.equal(expired.response.headers.get('ETag'), null);
});

test('unread state is private, starts at invitation, and only advances within the channel', { timeout: 15_000 }, async t => {
  const { url, admin } = await startWithMember(t, 'channel-reads-');
  const member = await login(url, 'member');
  await request(url, '/api/register', { json: { id: 'new-staff', password, fullName: '検証用職員' }, status: 202 });
  await request(url, '/api/admin/users/new-staff', { cookie: admin, json: { decision: 'approved' } });
  const invited = await login(url, 'new-staff');

  const { payload: { id } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '引き継ぎ', invitees: ['member'] }, status: 201,
  });
  const room = `/api/channels/${id}`;
  const other = await request(url, '/api/channels', {
    cookie: admin, json: { title: '別の部署', invitees: ['member'] }, status: 201,
  });
  const forwarded = await request(url, `/api/channels/${other.payload.id}/messages`, {
    cookie: admin, json: { text: '別の部署向け' }, status: 201,
  });

  async function unread(cookie) {
    const { payload } = await request(url, '/api/channels', { cookie });
    return payload.items.find(channel => channel.id === id).unread;
  }

  assert.equal(await unread(member), false);
  const first = await request(url, `${room}/messages`, { cookie: admin, json: { text: '今日の連絡' }, status: 201 });
  assert.equal(await unread(admin), false);
  assert.equal(await unread(member), true);
  await request(url, `${room}/read`, { cookie: invited, json: { through: first.payload.item.id }, status: 404 });
  await request(url, `${room}/read`, { cookie: member, json: { through: forwarded.payload.item.id }, status: 404 });
  assert.equal(await unread(member), true);
  await request(url, `${room}/read`, { cookie: member, json: { through: first.payload.item.id } });
  assert.equal(await unread(member), false);

  await request(url, `${room}/members`, { cookie: member, json: { invitees: ['new-staff'] } });
  assert.equal(await unread(invited), false);
  const second = await request(url, `${room}/messages`, { cookie: admin, json: { text: '新しい連絡' }, status: 201 });
  assert.equal(await unread(member), true);
  assert.equal(await unread(invited), true);
  await request(url, `${room}/read`, { cookie: member, json: { through: second.payload.item.id } });
  await request(url, `${room}/read`, { cookie: member, json: { through: first.payload.item.id } });
  assert.equal(await unread(member), false);
  assert.equal(await unread(invited), true);

  const opening = `${room}/messages?unread=1`;
  await request(url, opening, { status: 401 });
  await request(url, `/api/channels/${other.payload.id}/messages?unread=1`, { cookie: invited, status: 404 });
  await request(url, `${opening}&after=0`, { cookie: member, status: 400 });
  await request(url, `${room}/messages?unread=0`, { cookie: member, status: 400 });
  const invitedView = (await request(url, opening, { cookie: invited })).payload;
  assert.equal(invitedView.readThrough, first.payload.item.id);
  assert.equal(invitedView.firstUnread, second.payload.item.id);
  assert.deepEqual(invitedView.items.map(item => item.id), [second.payload.item.id]);
  assert.equal(invitedView.moreOlder, true);

  const { payload: { item: own } } = await request(url, `${room}/messages`, {
    cookie: member, json: { text: '自分の投稿' }, status: 201,
  });
  const caughtUp = (await request(url, opening, { cookie: member })).payload;
  assert.equal(caughtUp.firstUnread, null);
  assert.equal(caughtUp.items.at(-1).id, own.id);
  assert.equal(caughtUp.moreNewer, false);
  const latest = `${room}/messages?latest=1`;
  const ownLatest = (await request(url, latest, { cookie: member })).payload;
  assert.equal(ownLatest.firstUnread, null);
  assert.equal(ownLatest.readThrough, second.payload.item.id);
  assert.equal(ownLatest.items.at(-1).id, own.id);

  const backlog = [];
  for (let index = 0; index < 53; index++) {
    const { payload: { item } } = await request(url, `${room}/messages`, {
      cookie: admin, json: { text: `未読の連絡 ${index}` }, status: 201,
    });
    backlog.push(item.id);
  }
  const firstPage = (await request(url, opening, { cookie: member })).payload;
  assert.equal(firstPage.readThrough, second.payload.item.id);
  assert.equal(firstPage.firstUnread, backlog[0]);
  assert.equal(firstPage.moreOlder, true);
  assert.equal(firstPage.moreNewer, true);
  assert.deepEqual(firstPage.items.map(item => item.id), backlog.slice(0, 50));
  const previous = await request(url, `${room}/messages?before=${firstPage.firstUnread}`, { cookie: member });
  assert.equal(previous.payload.items.at(-1).id, own.id);
  assert.equal(await unread(member), true);

  await request(url, latest, { status: 401 });
  await request(url, `/api/channels/${other.payload.id}/messages?latest=1`, { cookie: invited, status: 404 });
  await request(url, `${latest}&unread=1`, { cookie: member, status: 400 });
  await request(url, `${room}/messages?latest=0`, { cookie: member, status: 400 });
  const latestPage = (await request(url, `${latest}&replyTo=${own.id}`, { cookie: member })).payload;
  assert.deepEqual(latestPage.items.map(item => item.id), backlog.slice(-50));
  assert.equal(latestPage.readThrough, firstPage.readThrough);
  assert.equal(latestPage.firstUnread, backlog[0]);
  assert.equal(latestPage.moreOlder, true);
  assert.equal(latestPage.moreNewer, false);
  assert.equal(latestPage.replyAvailable, true);
  assert.equal((await request(url, opening, { cookie: member })).payload.firstUnread, backlog[0]);

  await request(url, `${room}/read`, { cookie: member, json: { through: backlog[49] } });
  const resumed = (await request(url, opening, { cookie: member })).payload;
  assert.equal(resumed.firstUnread, backlog[50]);
  assert.equal(resumed.moreNewer, false);
  assert.deepEqual(resumed.items.map(item => item.id), backlog.slice(50));
  assert.equal((await request(url, opening, { cookie: invited })).payload.firstUnread, second.payload.item.id);
});

test('history search matches text and filenames without exposing other channels or reading them', { timeout: 15_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'search-');
  const member = await login(url, 'member');
  await request(url, '/api/register', { json: { id: 'other-staff', password, fullName: '検証用職員' }, status: 202 });
  await request(url, '/api/admin/users/other-staff', { cookie: admin, json: { decision: 'approved' } });
  const outsider = await login(url, 'other-staff');
  const channel = (await request(url, '/api/channels', {
    cookie: admin, json: { title: '当番連絡', invitees: ['member'] }, status: 201,
  })).payload.id;
  const other = (await request(url, '/api/channels', {
    cookie: admin, json: { title: '別のチャンネル', invitees: ['other-staff'] }, status: 201,
  })).payload.id;
  const path = `/api/channels/${channel}`;
  const latest = await request(url, `/api/channels/${other}/messages`, {
    cookie: admin, json: { text: '引き継ぎ%_ 閲覧範囲の外' }, status: 201,
  });

  const older = await request(url, `${path}/messages`, {
    cookie: admin, json: { text: '引き継ぎ%_ Jun' }, status: 201,
  });
  const attachment = await request(url, `${path}/files`, {
    cookie: admin, method: 'POST', body: Buffer.from([32, 19]), status: 201,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': encodeURIComponent('引き継ぎ%_ June.pdf') },
  });
  const later = await request(url, `${path}/messages`, {
    cookie: admin, json: { text: '前後の文脈' }, status: 201,
  });
  const search = (query, before, status = 200) => request(url, `${path}/search`, {
    cookie: member, json: { query, before }, status,
  });
  const expected = [attachment.payload.item.id, older.payload.item.id];
  assert.deepEqual((await search('引き継ぎ%_')).payload.items.map(message => message.id), expected);
  assert.deepEqual((await search('JUN')).payload.items.map(message => message.id), expected);
  assert.deepEqual((await search('閲覧範囲の外')).payload.items, []);
  await search(' ', undefined, 400);
  await search('あ'.repeat(101), undefined, 400);
  await search('引き継ぎ', -1, 400);
  await request(url, `${path}/search`, { cookie: outsider, json: { query: '引き継ぎ' }, status: 404 });
  await request(url, `${path}/search`, { cookie: member, csrf: false, json: { query: '引き継ぎ' }, status: 403 });

  const around = `${path}/messages?around=`;
  const context = await request(url, around + attachment.payload.item.id, { cookie: member });
  assert.deepEqual(context.payload.items.map(item => item.id), [older.payload.item.id, attachment.payload.item.id, later.payload.item.id]);
  await request(url, around + latest.payload.item.id, { cookie: member, status: 404 });
  await request(url, around + older.payload.item.id, { cookie: outsider, status: 404 });
  await request(url, around + older.payload.item.id + '&after=0', { cookie: member, status: 400 });
  const visible = await request(url, '/api/channels', { cookie: member });
  assert.equal(visible.payload.items.find(item => item.id === channel).unread, true);

  const database = new DatabaseSync(resolve(directory, 'chat.sqlite'));
  try {
    const insert = database.prepare('INSERT INTO messages (channel_id, author_id, text, created_at) VALUES (?, ?, ?, ?)');
    database.exec('BEGIN IMMEDIATE');
    for (let index = 0; index < 4001; index++) insert.run(channel, 'admin', index < 27 ? '繰り返し語' : '別の投稿', Date.now());
    database.exec('COMMIT');
  } finally {
    database.close();
  }
  const emptyWindow = (await search('引き継ぎ')).payload;
  assert.equal(emptyWindow.items.length, 0);
  assert(emptyWindow.before > 0);
  assert.deepEqual((await search('引き継ぎ', emptyWindow.before)).payload.items.map(message => message.id), expected);
  const page = (await search('繰り返し語')).payload;
  assert.equal(page.items.length, 25);
  const continuation = (await search('繰り返し語', page.before)).payload;
  assert.equal(continuation.items.length, 2);
  assert(continuation.items.every(item => item.id < page.items.at(-1).id));
});

test('history date filters bound the search and page equal timestamps without marking posts read', { timeout: 15_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'history-dates-');
  const member = await login(url, 'member');
  const { payload: { id } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '日付で探す履歴', invitees: ['member'] }, status: 201,
  });
  const room = `/api/channels/${id}`;
  const from = Date.UTC(2026, 2, 8, 5);
  const until = Date.UTC(2026, 2, 9, 4);
  const search = (criteria, status = 200) => request(url, `${room}/search`, {
    cookie: member, json: { query: '', from, until, ...criteria }, status,
  });
  const files = [];
  for (const [index, time] of [from - 1, until - 1, until].entries()) {
    const { payload: { item } } = await request(url, `${room}/files`, {
      method: 'POST', cookie: admin, body: Buffer.from([index]), status: 201,
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': `Timeline-${index}.bin` },
    });
    files.push({ id: item.id, time });
  }
  const dated = [];
  const database = new DatabaseSync(resolve(directory, 'chat.sqlite'));
  try {
    const setTime = database.prepare('UPDATE messages SET created_at = ? WHERE id = ?');
    const insert = database.prepare('INSERT INTO messages (channel_id, author_id, text, created_at) VALUES (?, ?, ?, ?)');
    database.exec('BEGIN IMMEDIATE');
    for (const file of files) setTime.run(file.time, file.id);
    insert.run(id, 'admin', 'Shift before', from - 1);
    for (let index = 0; index < 29; index++) {
      const time = index % 2 === 0 ? from : from + 9000;
      dated.push({ id: insert.run(id, 'admin', `Shift ${index}`, time).lastInsertRowid, time });
    }
    for (let index = 0; index < 4001; index++) insert.run(id, 'admin', 'Outside the date', until);
    database.exec('COMMIT');
  } finally {
    database.close();
  }
  const removed = dated.pop();
  await request(url, `${room}/messages/${removed.id}`, { cookie: admin, method: 'DELETE' });
  const expected = dated.sort((a, b) => b.time - a.time || b.id - a.id).map(item => item.id);
  const { payload: first } = await search({ query: 'SHIFT' });
  assert.deepEqual(first.items.map(item => item.id), expected.slice(0, 25));
  assert.deepEqual(first.before, { id: first.items.at(-1).id, createdAt: first.items.at(-1).createdAt });
  const { payload: rest } = await search({ query: 'SHIFT', before: first.before });
  assert.deepEqual(rest.items.map(item => item.id), expected.slice(25));
  assert.equal(rest.before, null);

  const { payload: wider } = await search({ query: 'SHIFT', until: until + 1 });
  assert.deepEqual(wider.items, []);
  assert.equal(wider.before.createdAt, until);
  const { payload: resumed } = await search({ query: 'SHIFT', until: until + 1, before: wider.before });
  assert.deepEqual(resumed.items.map(item => item.id), expected.slice(0, 25));
  assert.equal((await search({})).payload.items[0].id, files[1].id);
  assert.deepEqual((await search({ filesOnly: true, query: 'LINE' })).payload.items.map(item => item.id), [files[1].id]);
  assert.equal((await search({ filesOnly: true, from: null })).payload.items.length, 2);
  assert.equal((await search({ filesOnly: true, until: null })).payload.items.length, 2);
  assert.equal((await request(url, '/api/channels', { cookie: member })).payload.items[0].unread, true);
  await search({ from: '2026-03-08' }, 400);
  await search({ until: from }, 400);
  await search({ before: 123 }, 400);
  await request(url, `${room}/search`, { json: { query: '', from, until }, status: 401 });
});

test('author search selects exact IDs across dated history and attachments after an author leaves', { timeout: 15_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'history-author-');
  const member = await login(url, 'member');
  await request(url, '/api/register', { json: { id: 'member-other', password, fullName: '検証用職員' }, status: 202 });
  await request(url, '/api/admin/users/member-other', { cookie: admin, json: { decision: 'approved' } });
  const writer = await login(url, 'member-other');
  const { payload: { id } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '投稿者の確認', invitees: ['member', 'member-other'] }, status: 201,
  });
  const room = `/api/channels/${id}`;
  const from = Date.UTC(2026, 1, 8);
  const until = from + 86_400_000;
  const search = (criteria, status = 200) => request(url, `${room}/search`, {
    cookie: member, json: { author: ' MeMbEr-OtHeR ', query: '', ...criteria }, status,
  });
  const attachments = [];
  for (const cookie of [member, writer]) {
    const { payload: { item } } = await request(url, `${room}/files`, {
      method: 'POST', cookie, body: Buffer.from([attachments.length]), status: 201,
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': 'shift-note.bin' },
    });
    attachments.push(item.id);
  }
  const dated = [];
  const date = from + 123;
  const database = new DatabaseSync(resolve(directory, 'chat.sqlite'));
  try {
    const setTime = database.prepare('UPDATE messages SET created_at = ? WHERE id = ?');
    const insert = database.prepare('INSERT INTO messages (channel_id, author_id, text, created_at) VALUES (?, ?, ?, ?)');
    database.exec('BEGIN IMMEDIATE');
    for (const attachment of attachments) setTime.run(date, attachment);
    for (let index = 0; index < 27; index++) dated.push(insert.run(id, 'member-other', `Relay ${index}`, date).lastInsertRowid);
    for (let index = 0; index < 4001; index++) insert.run(id, 'member-other', 'Routine text without an attachment', until);
    insert.run(id, 'member-other', 'Relay from another day', until);
    for (let index = 0; index < 4001; index++) insert.run(id, 'member', 'Relay by another author', date);
    database.exec('COMMIT');
  } finally {
    database.close();
  }
  await request(url, `${room}/members/member-other`, { cookie: writer, method: 'DELETE' });
  await request(url, `${room}/search`, { cookie: writer, json: { author: 'member-other', query: '' }, status: 404 });
  const { payload: anyDay } = await search({});
  assert.equal(anyDay.items[0].text, 'Relay from another day');
  assert(anyDay.items.every(item => item.author === 'member-other'));
  const criteria = { from, until, query: 'RELAY' };
  const expected = dated.reverse();
  const { payload: first } = await search(criteria);
  assert.deepEqual(first.items.map(item => item.id), expected.slice(0, 25));
  const { payload: next } = await search({ ...criteria, before: first.before });
  assert.deepEqual(next.items.map(item => item.id), expected.slice(25));
  assert.equal(next.before, null);
  const { payload: files } = await search({ from, until, query: 'note', filesOnly: true });
  assert.deepEqual(files.items.map(item => item.id), [attachments[1]]);
  const { payload: sparseFiles } = await search({ from, until: until + 1, query: 'note', filesOnly: true });
  assert.deepEqual(sparseFiles, { items: files.items, before: null });
  assert.deepEqual((await search({ query: 'note', filesOnly: true })).payload, sparseFiles);
  assert.deepEqual((await search({ author: 'other', filesOnly: true })).payload.items, []);
  assert.equal((await request(url, '/api/channels', { cookie: member })).payload.items[0].unread, true);
  await search({ author: 'member other' }, 400);
  await search({ author: false }, 400);
  await search({ before: 123 }, 400);
});

test('the shared file list pages and filters metadata within the member channel', { timeout: 15_000 }, async t => {
  const { url, admin } = await startWithMember(t, 'shared-files-');
  const member = await login(url, 'member');
  const channel = (await request(url, '/api/channels', {
    cookie: admin, json: { title: '共有ファイル', invitees: ['member'] }, status: 201,
  })).payload.id;
  const secondary = (await request(url, '/api/channels', {
    cookie: admin, json: { title: '別資料', invitees: ['member'] }, status: 201,
  })).payload.id;
  const idList = [];
  for (let index = 0; index < 27; index++) {
    const { payload } = await request(url, `/api/channels/${channel}/files`, {
      method: 'POST', cookie: admin, body: Buffer.from([index]), status: 201,
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': `Reference-${index}.bin` },
    });
    idList.push(payload.item.id);
  }
  await request(url, `/api/channels/${secondary}/files`, {
    method: 'POST', cookie: admin, body: Buffer.from([123]), status: 201,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': 'Reference-26.bin' },
  });
  await request(url, `/api/channels/${channel}/messages`, {
    cookie: admin, json: { text: 'Reference-26.bin' }, status: 201,
  });

  const path = `/api/channels/${channel}/search`;
  const { payload: page } = await request(url, path, { cookie: member, json: { query: '', filesOnly: true } });
  assert.deepEqual(page.items.map(item => item.id), idList.slice(2).reverse());
  assert(page.items.every(item => item.text === null && item.filename && item.filesize === 1));
  assert.deepEqual(Object.keys(page.items[0]).sort(), ['author', 'createdAt', 'filename', 'filesize', 'id', 'text']);
  const { payload: next } = await request(url, path, {
    cookie: member, json: { query: '', filesOnly: true, before: page.before },
  });
  assert.deepEqual(next.items.map(item => item.id), [idList[1], idList[0]]);
  assert.equal(next.before, null);
  const { payload: filtered } = await request(url, path, {
    cookie: member, json: { query: 'reference-26.BIN', filesOnly: true },
  });
  assert.deepEqual(filtered.items.map(item => item.id), [idList.at(-1)]);
  await request(url, path, { cookie: member, json: { query: '', filesOnly: 'true' }, status: 400 });
  await request(url, path, { json: { query: '', filesOnly: true }, status: 401 });
  const received = await request(url, `/api/channels/${channel}/files/${idList.at(-1)}`, { cookie: member });
  assert.deepEqual(received.payload, Buffer.from([26]));
});

test('channel member searches page only current participants and reflect management changes', { timeout: 15_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'member-directory-');
  const member = await login(url, 'member');
  const { payload: { id } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '参加者を探すチャンネル', invitees: ['member'] }, status: 201,
  });
  const { payload: { id: other } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '別のチャンネルの参加者', invitees: ['member'] }, status: 201,
  });
  const ids = Array.from({ length: 102 }, (_, index) => `ward-a-${String(index).padStart(3, '0')}`);
  const db = new DatabaseSync(resolve(directory, 'chat.sqlite'));
  try {
    const user = db.prepare('INSERT INTO users (id, salt, password_hash, status, created_at) VALUES (?, ?, ?, ?, ?)');
    const membership = db.prepare('INSERT INTO memberships (channel_id, user_id) VALUES (?, ?)');
    db.exec('BEGIN IMMEDIATE');
    for (const person of [...ids, 'ward-a-outside']) {
      user.run(person, Buffer.alloc(16), Buffer.alloc(64), 'approved', Date.now());
      membership.run(person === 'ward-a-outside' ? other : id, person);
    }
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  const room = `/api/channels/${id}`;
  const path = `${room}/members`;
  const matching = `${path}?query=%20WARD-A%20`;
  const { payload: first } = await request(url, matching, { cookie: member });
  assert.equal(first.memberCount, ids.length + 2);
  assert.equal(first.managerId, 'admin');
  assert.deepEqual(first.items.map(item => item.id), ids.slice(0, 50));
  assert.equal(first.after, ids[49]);
  const { payload: second } = await request(url, `${matching}&after=${first.after}`, { cookie: member });
  assert.deepEqual(second.items.map(item => item.id), ids.slice(50, 100));
  assert.equal(second.after, ids[99]);
  const { payload: tail } = await request(url, `${matching}&after=${second.after}`, { cookie: member });
  assert.deepEqual(tail.items.map(item => item.id), ids.slice(100));
  assert.equal(tail.after, null);
  const { payload: legacy } = await request(url, path, { cookie: member });
  assert.deepEqual(Object.keys(legacy).sort(), ['items', 'managerId']);
  assert.equal(legacy.items.length, ids.length + 2);

  await request(url, `${path}?query=ward*`, { cookie: member, status: 400 });
  await request(url, `${path}?after=%2B`, { cookie: member, status: 400 });
  await request(url, matching, { status: 401 });
  await request(url, `/api/admin/users/${ids[100]}/access`, { cookie: admin, json: { suspended: true } });
  const { payload: suspended } = await request(url, `${path}?query=${ids[100]}`, { cookie: member });
  assert.deepEqual(suspended.items, [{ id: ids[100], available: false }]);
  for (const target of ids.slice(100)) await request(url, `${path}/${target}`, { cookie: admin, method: 'DELETE' });
  await request(url, `${room}/manager`, { cookie: admin, json: { target: 'member' } });
  const { payload: afterChanges } = await request(url, `${matching}&after=${second.after}`, { cookie: member });
  assert.deepEqual(afterChanges, { managerId: 'member', items: [], memberCount: 102, after: null });
  await request(url, `${path}/admin`, { cookie: admin, method: 'DELETE' });
  await request(url, matching, { cookie: admin, status: 404 });
});

test('site administrators can manage an unjoined channel without gaining access to its content', async t => {
  const directory = await mkdtemp(resolve(tmpdir(), 'chat-site-channel-admin-'));
  let app;
  t.after(async () => {
    if (app) await app.stop();
    await rm(directory, { recursive: true, force: true });
  });
  app = await start(directory, true);
  const { url } = app;
  const admin = await login(url, 'admin');
  for (const id of ['owner', 'member', 'new-member', 'pending-member']) {
    await request(url, '/api/register', { json: { id, password, fullName: '検証用職員' }, status: 202 });
    if (id !== 'pending-member') {
      await request(url, `/api/admin/users/${id}`, { cookie: admin, json: { decision: 'approved' } });
    }
  }
  const owner = await login(url, 'owner');
  const member = await login(url, 'member');
  const newMember = await login(url, 'new-member');
  const title = '夜間連絡';
  const { payload: { id } } = await request(url, '/api/channels', {
    cookie: owner, json: { title, invitees: ['member'] }, status: 201,
  });
  const base = `/api/channels/${id}`;
  const priorText = 'サイト管理者が職員を追加する前の連絡';
  await request(url, `${base}/messages`, { cookie: owner, json: { text: priorText }, status: 201 });
  const { payload: { item: file } } = await request(url, `${base}/files`, {
    cookie: owner, method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': 'example.bin' },
    body: Buffer.from([1, 2, 3]), status: 201,
  });
  const filePath = `${base}/files/${file.id}`;
  const adminSearch = '/api/admin/channels/search';
  const adminChannel = `/api/admin/channels/${id}`;
  await request(url, adminSearch, { json: {}, status: 401 });
  await request(url, adminSearch, { cookie: owner, json: {}, status: 403 });
  await request(url, `${adminChannel}/member-search`, { cookie: owner, json: {}, status: 403 });
  await request(url, `${adminChannel}/members`, { cookie: owner, json: { invitees: ['new-member'] }, status: 403 });
  await request(url, `${adminChannel}/members/member`, { cookie: owner, method: 'DELETE', status: 403 });

  const { payload: directoryPage } = await request(url, adminSearch, { cookie: admin, json: { query: '夜間' } });
  assert.deepEqual(directoryPage, { items: [{ id, title }], after: null });
  assert.deepEqual((await request(url, adminSearch, { cookie: admin, json: { after: id } })).payload.items, []);
  assert.deepEqual((await request(url, adminSearch, { cookie: admin, json: { query: '存在しない' } })).payload.items, []);
  const { payload: members } = await request(url, `${adminChannel}/member-search`, { cookie: admin, json: {} });
  assert.equal(members.title, title);
  assert.equal(members.managerId, 'owner');
  assert.deepEqual(members.items.map(item => item.id), ['member', 'owner']);
  await request(url, '/api/admin/channels/99999/member-search', { cookie: admin, json: {}, status: 404 });

  await request(url, `${adminChannel}/members`, { cookie: admin, json: { invitees: ['admin'] }, status: 400 });
  await request(url, `${adminChannel}/members`, { cookie: admin, json: { invitees: ['pending-member'] }, status: 400 });
  await request(url, `${adminChannel}/members/owner`, { cookie: admin, method: 'DELETE', status: 409 });
  await request(url, `${adminChannel}/messages`, { cookie: admin, status: 404 });
  await request(url, `${base}/members`, { cookie: admin, status: 404 });
  await request(url, `${base}/messages`, { cookie: admin, status: 404 });
  await request(url, `${base}/messages`, { cookie: newMember, status: 404 });
  await request(url, filePath, { cookie: admin, status: 404 });
  await request(url, filePath, { cookie: newMember, status: 404 });
  await request(url, `${adminChannel}/members`, { cookie: admin, json: { invitees: ['new-member'] }, csrf: false, status: 403 });
  const addition = { cookie: admin, json: { invitees: ['new-member'] } };
  await request(url, `${adminChannel}/members`, addition);
  await request(url, `${adminChannel}/members`, addition);
  assert((await request(url, `${base}/messages`, { cookie: newMember })).payload.items.some(item => item.text === priorText));
  assert.deepEqual((await request(url, filePath, { cookie: newMember })).payload, Buffer.from([1, 2, 3]));
  await request(url, `${adminChannel}/members/member`, { cookie: admin, method: 'DELETE' });
  await request(url, filePath, { cookie: member, status: 404 });
  await request(url, filePath, { cookie: admin, status: 404 });
  assert.deepEqual((await request(url, '/api/channels', { cookie: admin })).payload.items, []);

  const { payload: { items } } = await request(url, `${base}/access-events`, { cookie: owner });
  assert.deepEqual(items.filter(event => event.actor === 'admin').map(({ target, action }) => [target, action]), [
    ['member', 'remove'], ['new-member', 'invite'],
  ]);
});

test('channel management can be transferred and removed members lose only that channel', { timeout: 20_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'member-access-');
  const owner = await login(url, 'member');
  for (const id of ['successor', 'coworker']) {
    await request(url, '/api/register', { json: { id, password, fullName: '検証用職員' }, status: 202 });
    await request(url, `/api/admin/users/${id}`, { cookie: admin, json: { decision: 'approved' } });
  }
  const successor = await login(url, 'successor');
  const coworker = await login(url, 'coworker');
  const { payload: { id } } = await request(url, '/api/channels', {
    cookie: owner, json: { title: 'メンバー検証', invitees: ['successor', 'coworker'] }, status: 201,
  });
  const shared = await request(url, '/api/channels', {
    cookie: owner, json: { title: '別の会話', invitees: ['successor'] }, status: 201,
  });
  const room = `/api/channels/${id}`;
  const { payload: { item } } = await request(url, `${room}/files`, {
    method: 'POST', cookie: owner, body: Buffer.from([0, 37, 255]), status: 201,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': 'note.bin' },
  });
  const file = `${room}/files/${item.id}`;
  const transfer = `${room}/manager`;
  const remove = (token, target, status = 200, csrf = true) => request(url, `${room}/members/${target}`, {
    cookie: token, method: 'DELETE', status, csrf,
  });

  const initial = await request(url, `${room}/members`, { cookie: owner });
  assert.equal(initial.payload.managerId, 'member');
  await remove(owner, 'member', 409);
  await remove(successor, 'coworker', 403);
  await remove(admin, 'coworker', 404);
  await remove(owner, 'coworker', 403, false);
  await request(url, transfer, { cookie: successor, json: { target: 'coworker' }, status: 403 });
  await request(url, transfer, { cookie: admin, json: { target: 'successor' }, status: 404 });
  await request(url, transfer, { cookie: owner, json: { target: 'admin' }, status: 409 });
  await request(url, '/api/admin/users/coworker/access', { cookie: admin, json: { suspended: true } });
  await request(url, transfer, { cookie: owner, json: { target: 'coworker' }, status: 409 });
  await request(url, '/api/admin/users/coworker/access', { cookie: admin, json: { suspended: false } });
  await request(url, '/api/me', { cookie: coworker, status: 401 });
  const freshCoworker = await login(url, 'coworker');

  const transfers = await Promise.all([1, 2].map(() => fetch(url + transfer, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Chat-Request': '1', Cookie: owner },
    body: JSON.stringify({ target: 'successor' }),
  })));
  assert.deepEqual(transfers.map(response => response.status).sort(), [200, 403]);
  await Promise.all(transfers.map(response => response.json()));
  const changed = await request(url, `${room}/members`, { cookie: successor });
  assert.equal(changed.payload.managerId, 'successor');
  await remove(owner, 'coworker', 403);
  await remove(successor, 'coworker');
  await request(url, file, { cookie: freshCoworker, status: 404 });

  // Invitations are still available to every remaining member after management changes.
  await request(url, `${room}/members`, { cookie: owner, json: { invitees: ['coworker'] } });
  await request(url, file, { cookie: freshCoworker });
  await remove(freshCoworker, 'coworker');
  await remove(owner, 'member');

  await request(url, '/api/me', { cookie: owner });
  await request(url, `/api/channels/${shared.payload.id}/messages`, { cookie: owner });
  for (const path of [`${room}/members`, `${room}/messages`, file]) {
    await request(url, path, { cookie: owner, status: 404 });
  }
  await request(url, `${room}/search`, { cookie: owner, json: { query: 'note' }, status: 404 });
  await request(url, `${room}/messages`, { cookie: owner, json: { text: '退室後' }, status: 404 });
  await request(url, `${room}/read`, { cookie: owner, json: { through: item.id }, status: 404 });
  const download = await request(url, file, { cookie: successor });
  assert.deepEqual(download.payload, Buffer.from([0, 37, 255]));

  const snapshot = await databaseCommand(directory, 'backup');
  assert.equal(snapshot.code, 0, snapshot.error);
  const restoredDirectory = resolve(directory, 'managed-restore');
  const imported = await databaseCommand(restoredDirectory, 'restore', snapshot.output);
  assert.equal(imported.code, 0, imported.error);
  const restored = await start(restoredDirectory, false);
  try {
    const restoredSuccessor = await login(restored.url, 'successor');
    const restoredOwner = await login(restored.url, 'member');
    const current = await request(restored.url, `${room}/members`, { cookie: restoredSuccessor });
    assert.equal(current.payload.managerId, 'successor');
    assert.deepEqual(current.payload.items.map(person => person.id), ['successor']);
    await request(restored.url, file, { cookie: restoredOwner, status: 404 });
    assert.deepEqual((await request(restored.url, file, { cookie: restoredSuccessor })).payload, Buffer.from([0, 37, 255]));
  } finally {
    await restored.stop();
  }
});

test('channel renaming follows current management and keeps the same conversation', { timeout: 20_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'channel-title-');
  const owner = await login(url, 'member');
  for (const id of ['successor', 'outside']) {
    await request(url, '/api/register', { json: { id, password, fullName: '検証用職員' }, status: 202 });
    await request(url, '/api/admin/users/' + id, { cookie: admin, json: { decision: 'approved' } });
  }
  const successor = await login(url, 'successor');
  const outside = await login(url, 'outside');
  const original = '日勤の引き継ぎ';
  const create = { cookie: owner, json: { title: original, invitees: ['admin', 'successor'] },
    headers: { 'Idempotency-Key': '5'.repeat(32) } };
  const { payload: { id } } = await request(url, '/api/channels', { ...create, status: 201 });
  const room = `/api/channels/${id}`;
  const newTitle = room + '/title';
  const text = '名前を変えても開ける連絡';
  const { payload: { item } } = await request(url, room + '/messages', { cookie: owner, json: { text }, status: 201 });
  const bytes = Buffer.from([2, 90, 201]);
  const { payload: { item: attachment } } = await request(url, room + '/files', {
    method: 'POST', cookie: owner, body: bytes, status: 201,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': 'shift.bin' },
  });
  await request(url, `${room}/pins/${item.id}`, { method: 'PUT', cookie: owner });

  const rename = (cookie, title, previousTitle = original, status = 200, csrf = true) => request(url, newTitle, {
    cookie, method: 'PATCH', json: { title, previousTitle }, status, csrf,
  });
  await rename(undefined, '未認証', original, 401);
  await rename(outside, '参加していない職員', original, 404);
  await rename(admin, '管理権限がない職員', original, 403);
  await rename(owner, '別のページから送信', original, 403, false);
  await rename(owner, '　 ', original, 400);
  await rename(owner, '長'.repeat(81), original, 400);

  const concurrent = await Promise.all(['夜勤の引き継ぎ', '休日の引き継ぎ'].map(title => fetch(url + newTitle, {
    method: 'PATCH', body: JSON.stringify({ title, previousTitle: original }), signal: AbortSignal.timeout(8000),
    headers: { Cookie: owner, 'Content-Type': 'application/json', 'X-Chat-Request': '1' },
  })));
  assert.deepEqual(concurrent.map(response => response.status).sort(), [200, 409]);
  const winner = await concurrent.find(response => response.status === 200).json();
  const conflict = await concurrent.find(response => response.status === 409).json();
  assert.deepEqual(conflict, { error: 'channel_title_changed', title: winner.title });
  assert.deepEqual((await rename(owner, winner.title, original)).payload, winner);
  const latestTitle = '引き継ぎと共有資料';
  await rename(owner, latestTitle, winner.title);
  assert.equal((await request(url, '/api/channels', { cookie: admin })).payload.items.find(item => item.id === id).title, latestTitle);
  assert.equal((await request(url, '/api/channels', create)).payload.title, latestTitle);
  assert.equal((await request(url, room + '/messages', { cookie: admin })).payload.items[0].text, text);
  assert.deepEqual((await request(url, `${room}/files/${attachment.id}`, { cookie: admin })).payload, bytes);
  assert.equal((await request(url, room + '/pins', { cookie: admin })).payload.items[0].id, item.id);

  await request(url, room + '/manager', { cookie: owner, json: { target: 'successor' } });
  await rename(owner, '引き継ぎ前の編集', latestTitle, 403);
  const finalTitle = '新しい管理者の引き継ぎ';
  assert.deepEqual((await rename(successor, ` ${finalTitle} `, latestTitle)).payload, { title: finalTitle });
  const snapshot = await databaseCommand(directory, 'backup');
  assert.equal(snapshot.code, 0, snapshot.error);
  const restoredDirectory = resolve(directory, 'channel-title-restore');
  const imported = await databaseCommand(restoredDirectory, 'restore', snapshot.output);
  assert.equal(imported.code, 0, imported.error);
  const restored = await start(restoredDirectory, false);
  try {
    const restoredOwner = await login(restored.url, 'member');
    const channel = await request(restored.url, '/api/channels', { ...create, cookie: restoredOwner });
    assert.deepEqual(channel.payload, { id, title: finalTitle, memberCount: 3, canManage: false });
  } finally {
    await restored.stop();
  }
});

test('channel creation retries reuse one channel and respect later membership changes', { timeout: 20_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'channel-creation-receipts-');
  const creator = await login(url, 'member');
  await request(url, '/api/register', { json: { id: 'successor', password, fullName: '検証用職員' }, status: 202 });
  await request(url, '/api/admin/users/successor', { cookie: admin, json: { decision: 'approved' } });
  const successor = await login(url, 'successor');
  const endpoint = '/api/channels';
  const title = '作成結果を確認するチャンネル';
  const json = { title, invitees: ['admin', 'successor'] };
  const key = 'c'.repeat(32);
  const receipt = endpoint + '/creation-status';
  const receiptHeaders = { 'Idempotency-Key': key };
  const create = (cookie, value, status = 200, requestId = key) => request(url, endpoint, {
    cookie, json: value, status, headers: { 'Idempotency-Key': requestId },
  });
  await create(creator, json, 400, 'invalid-key');
  await request(url, receipt, { cookie: creator, status: 400 });
  await request(url, receipt, { headers: receiptHeaders, status: 401 });
  assert.deepEqual((await request(url, receipt, { cookie: creator, headers: receiptHeaders })).payload, { saved: false });
  const parallel = await Promise.all([json, { title: ` ${title} `, invitees: ['SUCCESSOR', 'admin', 'admin'] }]
    .map(body => fetch(url + endpoint, {
      method: 'POST', headers: { Cookie: creator, 'Content-Type': 'application/json', 'X-Chat-Request': '1', 'Idempotency-Key': key },
      body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
    })));
  assert.deepEqual(parallel.map(result => result.status).sort(), [200, 201]);
  const [first, retried] = await Promise.all(parallel.map(result => result.json()));
  assert.deepEqual(first, retried);
  const { id } = first;
  assert.deepEqual(first, { id, title, memberCount: 3, canManage: true });
  const saved = await request(url, receipt, { cookie: creator, headers: receiptHeaders });
  assert.equal(saved.response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(saved.payload, { saved: true, channel: first });
  assert.deepEqual((await request(url, receipt, { cookie: admin, headers: receiptHeaders })).payload, { saved: false });
  const room = `/api/channels/${id}`;
  const audit = (await request(url, room + '/access-events', { cookie: creator })).payload;
  assert.deepEqual(audit.items.map(entry => entry.action).sort(), ['create', 'invite', 'invite']);
  assert.deepEqual((await request(url, endpoint, { cookie: creator })).payload.items.map(item => item.id), [id]);
  await create(creator, { ...json, title: '変えた名前' }, 409);
  await create(creator, { ...json, invitees: ['admin'] }, 409);

  const independent = await create(admin, { title, invitees: ['successor'] }, 201);
  assert.notEqual(independent.payload.id, id);
  const legacy = await request(url, endpoint, { cookie: admin, json: { title, invitees: ['successor'] }, status: 201 });
  assert.deepEqual(Object.keys(legacy.payload), ['id']);
  assert.notEqual(legacy.payload.id, independent.payload.id);

  await request(url, '/api/register', { json: { id: 'waiting', password, fullName: '検証用職員' }, status: 202 });
  const unavailable = { title: '承認後に作成', invitees: ['waiting'] };
  const waitingKey = 'd'.repeat(32);
  await create(admin, unavailable, 400, waitingKey);
  await request(url, '/api/admin/users/waiting', { cookie: admin, json: { decision: 'approved' } });
  await create(admin, unavailable, 201, waitingKey);

  await request(url, room + '/manager', { cookie: creator, json: { target: 'successor' } });
  await request(url, room + '/members/admin', { cookie: successor, method: 'DELETE' });
  const currentTitle = '作成後に変更した名前';
  await request(url, room + '/title', { cookie: successor, method: 'PATCH', json: { title: currentTitle, previousTitle: title } });
  const reopened = (await create(creator, json)).payload;
  assert.deepEqual(reopened, { id, title: currentTitle, memberCount: 2, canManage: false });
  assert.deepEqual((await request(url, receipt, { cookie: creator, headers: receiptHeaders })).payload, { saved: true, channel: reopened });
  const snapshot = await databaseCommand(directory, 'backup');
  assert.equal(snapshot.code, 0, snapshot.error);
  const restoredDirectory = resolve(directory, 'channel-creation-restore');
  const imported = await databaseCommand(restoredDirectory, 'restore', snapshot.output);
  assert.equal(imported.code, 0, imported.error);
  const restored = await start(restoredDirectory, false);
  try {
    const restoredCreator = await login(restored.url, 'member');
    const fromBackup = await request(restored.url, endpoint, {
      cookie: restoredCreator, json, headers: { 'Idempotency-Key': key },
    });
    assert.deepEqual(fromBackup.payload, reopened);
    const restoredReceipt = await request(restored.url, receipt, { cookie: restoredCreator, headers: receiptHeaders });
    assert.deepEqual(restoredReceipt.payload, { saved: true, channel: reopened });
  } finally {
    await restored.stop();
  }

  await request(url, room + '/members/member', { cookie: successor, method: 'DELETE' });
  await create(creator, json, 404);
  const denied = await request(url, receipt, { cookie: creator, headers: receiptHeaders, status: 404 });
  assert.deepEqual(denied.payload, { error: 'channel' });
  assert.deepEqual((await request(url, endpoint, { cookie: creator })).payload.items, []);
  const finalAudit = (await request(url, room + '/access-events', { cookie: successor })).payload.items;
  assert.deepEqual(finalAudit.map(entry => entry.action), ['remove', 'remove', 'transfer', 'invite', 'invite', 'create']);
});

test('retrying an invitation does not restore access that was later removed', { timeout: 20_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'invitation-receipts-');
  const actor = await login(url, 'member');
  for (const id of ['first-staff', 'second-staff']) {
    await request(url, '/api/register', { json: { id, password, fullName: '検証用職員' }, status: 202 });
    await request(url, `/api/admin/users/${id}`, { cookie: admin, json: { decision: 'approved' } });
  }
  const { payload: { id } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '招待の再試行用チャンネル', invitees: ['member'] }, status: 201,
  });
  const room = `/api/channels/${id}`;
  const members = room + '/members';
  const events = room + '/access-events';
  const receipt = room + '/invitation-status';
  const headers = { 'Idempotency-Key': 'a'.repeat(32) };
  const invitees = ['first-staff', 'second-staff'];
  const invite = (ids, status = 200, options = {}) => request(url, members, {
    cookie: actor, json: { invitees: ids }, headers, status, ...options,
  });
  await invite(invitees, 400, { headers: { 'Idempotency-Key': 'invalid' } });
  await request(url, receipt, { cookie: actor, headers: { 'Idempotency-Key': 'invalid' }, status: 400 });
  assert.deepEqual((await request(url, receipt, { cookie: actor, headers })).payload, { saved: false });
  await Promise.all([invite(invitees), invite(['SECOND-STAFF', 'first-staff', 'first-staff'])]);
  assert.deepEqual((await request(url, receipt, { cookie: actor, headers })).payload, { saved: true });
  assert.deepEqual((await request(url, receipt, { cookie: admin, headers })).payload, { saved: false });
  await invite(['first-staff'], 409);
  const original = (await request(url, events, { cookie: admin })).payload.items;
  assert.deepEqual(original.filter(item => item.actor === 'member').map(item => item.target).sort(), invitees);

  await request(url, members + '/first-staff', { cookie: admin, method: 'DELETE' });
  assert.deepEqual((await request(url, receipt, { cookie: actor, headers })).payload, { saved: true });
  await invite(invitees);
  const remaining = ['admin', 'member', 'second-staff'];
  assert.deepEqual((await request(url, members, { cookie: admin })).payload.items.map(item => item.id), remaining);
  const afterRemoval = (await request(url, events, { cookie: admin })).payload.items;
  assert.equal(afterRemoval.length, original.length + 1);

  const snapshot = await databaseCommand(directory, 'backup');
  assert.equal(snapshot.code, 0, snapshot.error);
  const restoredDirectory = resolve(directory, 'invitation-restore');
  const imported = await databaseCommand(restoredDirectory, 'restore', snapshot.output);
  assert.equal(imported.code, 0, imported.error);
  const restored = await start(restoredDirectory, false);
  try {
    const restoredActor = await login(restored.url, 'member');
    const restoredAdmin = await login(restored.url, 'admin');
    await request(restored.url, members, { cookie: restoredActor, json: { invitees }, headers });
    assert.deepEqual((await request(restored.url, receipt, { cookie: restoredActor, headers })).payload, { saved: true });
    assert.deepEqual((await request(restored.url, events, { cookie: restoredAdmin })).payload.items, afterRemoval);
    assert.deepEqual((await request(restored.url, members, { cookie: restoredAdmin })).payload.items.map(item => item.id), remaining);
  } finally {
    await restored.stop();
  }

  // A separate invitation can restore access, and only current participants can replay a request.
  await invite(['first-staff'], 200, { headers: { 'Idempotency-Key': 'b'.repeat(32) } });
  await request(url, members + '/member', { cookie: admin, method: 'DELETE' });
  await invite(invitees, 404);
  await request(url, receipt, { cookie: actor, headers, status: 404 });
  const audit = (await request(url, events, { cookie: admin })).payload.items;
  assert.deepEqual(audit.slice(0, 3).map(item => [item.action, item.target]),
    [['remove', 'member'], ['invite', 'first-staff'], ['remove', 'first-staff']]);
});

test('directory searches accept JSON filters and enforce current access', { timeout: 15_000 }, async t => {
  const { url, admin } = await startWithMember(t, 'directory-search-body-');
  const member = await login(url, 'member');
  for (const user of ['other-staff', 'pending-staff']) {
    await request(url, '/api/register', { json: { id: user, password, fullName: '検証用職員' }, status: 202 });
  }
  await request(url, '/api/admin/users/other-staff', { cookie: admin, json: { decision: 'approved' } });
  const outside = await login(url, 'other-staff');
  const { payload: { id } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '名簿検索の確認', invitees: ['member'] }, status: 201,
  });
  const room = `/api/channels/${id}`;
  const queries = [
    { path: '/api/admin/users', cookie: admin, query: ' staff ', cursors: { registeredAfter: 'member' } },
    { path: '/api/users', cookie: member, query: 'STAFF', cursors: { after: 'admin' } },
    { path: room + '/invitees', cookie: member, query: 'STAFF', cursors: { after: 'admin' } },
    { path: room + '/member-search', legacy: room + '/members', cookie: member, query: 'm', cursors: { after: 'admin' } },
  ];
  for (const { path, legacy = path, cookie, query, cursors } of queries) {
    const json = { query, ...cursors };
    const previous = await request(url, `${legacy}?${new URLSearchParams(json)}`, { cookie });
    const current = await request(url, path, { cookie, json });
    assert.deepEqual(current.payload, previous.payload);
    assert.equal(current.response.headers.get('Cache-Control'), 'no-store');
  }

  await request(url, '/api/users', { cookie: member, json: { query: 'staff' }, csrf: false, status: 403 });
  await request(url, '/api/users', { cookie: member, json: { query: [] }, status: 400 });
  await request(url, '/api/admin/users', { cookie: admin, json: { pendingAfter: ['0:pending-staff'] }, status: 400 });
  await request(url, '/api/admin/users', { cookie: member, json: {}, status: 403 });
  await request(url, room + '/invitees', { cookie: outside, json: {}, status: 404 });
  await request(url, room + '/member-search', { cookie: outside, json: {}, status: 404 });
  await request(url, room + '/member-search', { cookie: member, json: { after: 5 }, status: 400 });
  await request(url, room + '/members/member', { cookie: admin, method: 'DELETE' });
  await request(url, room + '/member-search', { cookie: member, json: {}, status: 404 });
});

test('invite candidates are paginated and exclude ineligible accounts and current members', { timeout: 15_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'invite-candidates-');
  const member = await login(url, 'member');
  await request(url, '/api/register', { json: { id: 'outside', password, fullName: '検証用職員' }, status: 202 });
  await request(url, '/api/admin/users/outside', { cookie: admin, json: { decision: 'approved' } });
  const outside = await login(url, 'outside');
  const approved = Array.from({ length: 55 }, (_, index) => `ward-${String(index + 1).padStart(3, '0')}`);
  const database = new DatabaseSync(resolve(directory, 'chat.sqlite'));
  try {
    const insert = database.prepare('INSERT INTO users (id, salt, password_hash, status, created_at) VALUES (?, ?, ?, ?, ?)');
    const now = Date.now();
    const addFixtureUser = (id, status) => insert.run(id, Buffer.alloc(16), Buffer.alloc(64), status, now);
    for (const id of approved) addFixtureUser(id, 'approved');
    addFixtureUser('ward-pending', 'pending');
    addFixtureUser('ward-rejected', 'rejected');
    addFixtureUser('ward_staff', 'approved');
  } finally {
    database.close();
  }
  await request(url, '/api/admin/users/ward-002/access', { cookie: admin, json: { suspended: true } });
  const { payload: { id } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '招待候補の確認', invitees: ['member', 'ward-001'] }, status: 201,
  });
  const room = `/api/channels/${id}`;
  const candidates = `${room}/invitees`;
  await request(url, candidates, { status: 401 });
  await request(url, candidates, { cookie: outside, status: 404 });
  const ids = data => data.items.map(item => item.id);
  const { payload: first } = await request(url, `${candidates}?query=WaRd-`, { cookie: member });
  assert.deepEqual(ids(first), approved.slice(2, 52));
  assert.equal(first.after, approved[51]);
  const { payload: second } = await request(url, `${candidates}?query=ward-&after=${first.after}`, { cookie: member });
  assert.deepEqual(ids(second), approved.slice(52));
  assert.equal(second.after, null);
  const { payload: literal } = await request(url, `${candidates}?query=_`, { cookie: member });
  assert.deepEqual(ids(literal), ['ward_staff']);
  await request(url, `${candidates}?query=%25`, { cookie: member, status: 400 });
  await request(url, `${candidates}?after=.%25`, { cookie: member, status: 400 });
  const { payload: list } = await request(url, '/api/users?query=ward-00', { cookie: member });
  assert.deepEqual(ids(list), [approved[0], ...approved.slice(2, 9)]);
  const selected = [approved[0], approved[1], approved[3].toUpperCase(), approved.at(-1), 'ward-pending', 'missing-staff'];
  const { payload: checked } = await request(url, candidates, {
    cookie: member, json: { query: 'ward-00', selected },
  });
  assert.deepEqual(ids(checked), approved.slice(2, 9));
  assert.deepEqual(checked.selected, [approved[3], approved.at(-1)]);
  const { payload: createCandidates } = await request(url, '/api/users', {
    cookie: member, json: { query: 'ward-00', selected },
  });
  assert.deepEqual(createCandidates.selected, [approved[0], approved[3], approved.at(-1)]);
  const { payload: emptySelection } = await request(url, candidates, { cookie: member, json: { selected: [] } });
  assert.deepEqual(emptySelection.selected, []);
  await request(url, candidates, { cookie: member, json: { selected: ['member'] }, status: 400 });
  await request(url, candidates, { cookie: member, json: { selected: approved }, status: 400 });
  await request(url, candidates, { cookie: outside, json: { selected }, status: 404 });
  const { payload: current } = await request(url, `${candidates}?query=member`, { cookie: member });
  assert.deepEqual(ids(current), []);
  await request(url, room + '/members', { cookie: member, json: { invitees: [approved[3]] } });
  const { payload: refreshed } = await request(url, `${candidates}?query=${approved[3]}`, { cookie: member });
  assert.deepEqual(ids(refreshed), []);
  const { payload: afterInvitation } = await request(url, candidates, { cookie: member, json: { selected } });
  assert.deepEqual(afterInvitation.selected, [approved.at(-1)]);
  await request(url, room + '/members/member', { cookie: admin, method: 'DELETE' });
  await request(url, candidates, { cookie: member, status: 404 });
});

test('channel access history records changes once and follows current management', { timeout: 20_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'channel-access-events-');
  const creator = await login(url, 'member');
  for (const id of ['guest', 'rotation', 'outside']) {
    await request(url, '/api/register', { json: { id, password, fullName: '検証用職員' }, status: 202 });
    await request(url, '/api/admin/users/' + id, { cookie: admin, json: { decision: 'approved' } });
  }
  const guest = await login(url, 'guest');
  const rotation = await login(url, 'rotation');
  const outside = await login(url, 'outside');
  const create = async (cookie, title, invitees) => (await request(url, '/api/channels', {
    cookie, json: { title, invitees }, status: 201,
  })).payload.id;
  const room = `/api/channels/${await create(creator, '参加操作の確認', ['admin', 'guest'])}`;
  const other = `/api/channels/${await create(admin, '独立したチャンネル', ['outside'])}`;
  const history = room + '/access-events';
  const details = events => events.map(({ action, actor, target }) => [action, actor, target]);
  await request(url, history, { status: 401 });
  await request(url, history, { cookie: admin, status: 403 });
  await request(url, history, { cookie: guest, status: 403 });
  await request(url, history, { cookie: outside, status: 404 });
  await request(url, other + '/access-events', { cookie: creator, status: 404 });
  await request(url, history + '?before=0', { cookie: creator, status: 400 });
  assert.deepEqual(details((await request(url, other + '/access-events', { cookie: admin })).payload.items), [
    ['invite', 'admin', 'outside'], ['create', 'admin', 'admin'],
  ]);
  const initial = (await request(url, history, { cookie: creator })).payload;
  assert.deepEqual(initial.items.map(item => item.id), [3, 2, 1]);
  assert.deepEqual(details(initial.items), [
    ['invite', 'member', 'guest'], ['invite', 'member', 'admin'], ['create', 'member', 'member'],
  ]);
  assert(initial.items.every(item => Number.isSafeInteger(item.createdAt) && item.createdAt > 0));

  const invite = (invitees, status = 200) => request(url, room + '/members', { cookie: guest, json: { invitees }, status });
  await invite(['rotation', 'not-registered'], 400);
  assert.deepEqual((await request(url, history, { cookie: creator })).payload, initial);
  await Promise.all([invite(['rotation']), invite(['rotation'])]);
  await request(url, history, { cookie: rotation, status: 403 });
  await request(url, room + '/members/rotation', { cookie: rotation, method: 'DELETE' });
  await request(url, history, { cookie: rotation, status: 404 });
  const afterLeave = (await request(url, history, { cookie: creator })).payload;
  assert.deepEqual(details(afterLeave.items).slice(0, 2), [
    ['leave', 'rotation', 'rotation'], ['invite', 'guest', 'rotation'],
  ]);
  assert.equal(afterLeave.items.length, 5);

  for (let index = 0; index < 25; index++) {
    await invite(['rotation']);
    await request(url, room + '/members/rotation', { cookie: creator, method: 'DELETE' });
  }
  await request(url, room + '/manager', { cookie: creator, json: { target: 'outside' }, status: 409 });
  await request(url, room + '/manager', { cookie: creator, json: { target: 'guest' } });
  await request(url, history, { cookie: creator, status: 403 });
  await request(url, room + '/members/member', { cookie: creator, method: 'DELETE' });
  await request(url, history, { cookie: creator, status: 404 });
  const page = (await request(url, history, { cookie: guest })).payload;
  assert.deepEqual(details(page.items).slice(0, 4), [
    ['leave', 'member', 'member'], ['transfer', 'member', 'guest'],
    ['remove', 'member', 'rotation'], ['invite', 'guest', 'rotation'],
  ]);
  assert.equal(page.items.length, 50);
  assert.equal(page.more, true);
  const old = (await request(url, `${history}?before=${page.items.at(-1).id}`, { cookie: guest })).payload;
  assert.deepEqual(old.items.slice(-5), afterLeave.items);
  assert.equal(old.more, false);
  assert.deepEqual([...page.items, ...old.items].map(item => item.id), Array.from({ length: 57 }, (_, index) => 57 - index));

  const snapshot = await databaseCommand(directory, 'backup');
  assert.equal(snapshot.code, 0, snapshot.error);
  const restoredDirectory = resolve(directory, 'access-events-restore');
  const imported = await databaseCommand(restoredDirectory, 'restore', snapshot.output);
  assert.equal(imported.code, 0, imported.error);
  const restored = await start(restoredDirectory, false);
  try {
    const restoredGuest = await login(restored.url, 'guest');
    assert.deepEqual((await request(restored.url, history, { cookie: restoredGuest })).payload, page);
  } finally {
    await restored.stop();
  }
});

test('text replies stay in their channel and preserve their parent through retries and restore', { timeout: 20_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'message-replies-');
  const member = await login(url, 'member');
  const create = async title => (await request(url, '/api/channels', {
    cookie: admin, json: { title, invitees: ['member'] }, status: 201,
  })).payload.id;
  const channel = await create('返信するチャンネル');
  const other = await create('別チャンネル');
  const room = `/api/channels/${channel}`;
  const endpoint = room + '/messages';
  const longText = '当直連絡'.repeat(34);
  const { payload: { item: original } } = await request(url, endpoint, {
    cookie: admin, json: { text: longText }, status: 201,
  });
  const { payload: { item: foreign } } = await request(url, `/api/channels/${other}/messages`, {
    cookie: admin, json: { text: '別チャンネルの元投稿' }, status: 201,
  });
  const { payload: { item: file } } = await request(url, room + '/files', {
    method: 'POST', cookie: admin, body: Buffer.from([1, 9, 255]), status: 201,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': encodeURIComponent('資料.bin') },
  });
  const headers = { 'Idempotency-Key': '8'.repeat(32) };
  const receipt = room + '/submission-status';
  const reply = (replyTo, status, options = headers) => request(url, endpoint, {
    cookie: member, json: { text: '了解しました', replyTo }, headers: options, status,
  });

  for (const invalid of [0, Number.MAX_SAFE_INTEGER + 1, '1']) await reply(invalid, 400);
  await reply(foreign.id, 404);
  await reply(file.id + 1000, 404);
  assert.deepEqual((await request(url, receipt, { cookie: member, headers })).payload, { saved: false });
  const { payload: { item } } = await reply(original.id, 201);
  assert.deepEqual(item.reply, { id: original.id, author: 'admin', text: longText.slice(0, 120) + '…', filename: null });
  assert.deepEqual((await request(url, receipt, { cookie: member, headers })).payload, { saved: true });
  assert.deepEqual((await request(url, receipt + '?include=message', { cookie: member, headers })).payload,
    { saved: true, messageId: item.id });
  assert.deepEqual((await reply(original.id, 200)).payload.item, item);
  await reply(file.id, 409);
  const { payload: { item: toFile } } = await reply(file.id, 201, { 'Idempotency-Key': '4'.repeat(32) });
  assert.deepEqual(toFile.reply, { id: file.id, author: 'admin', text: null, filename: '資料.bin' });

  const { payload: history } = await request(url, endpoint, { cookie: admin });
  assert.deepEqual(history.items, [original, file, item, toFile]);
  const { payload: matching } = await request(url, room + '/search', {
    cookie: admin, json: { query: '了解' },
  });
  assert.deepEqual(matching.items, [toFile, item]);
  const { payload: around } = await request(url, endpoint + `?around=${original.id}`, { cookie: member });
  assert.deepEqual(around.items, [original, file, item, toFile]);

  const denied = await request(url, room + '/members/member', { method: 'DELETE', cookie: admin });
  assert.deepEqual(denied.payload, { ok: true });
  await reply(original.id, 404);
  await request(url, receipt, { cookie: member, headers, status: 404 });
  await request(url, endpoint + `?around=${original.id}`, { cookie: member, status: 404 });

  const snapshot = await databaseCommand(directory, 'backup');
  assert.equal(snapshot.code, 0, snapshot.error);
  const restoredDirectory = resolve(directory, 'replies-restore');
  const imported = await databaseCommand(restoredDirectory, 'restore', snapshot.output);
  assert.equal(imported.code, 0, imported.error);
  const restored = await start(restoredDirectory, false);
  try {
    const restoredAdmin = await login(restored.url, 'admin');
    assert.deepEqual((await request(restored.url, endpoint, { cookie: restoredAdmin })).payload.items, history.items);
  } finally {
    await restored.stop();
  }
});

test('authors can edit and members can react without duplicating state, including after restore', { timeout: 25_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'message-activity-');
  const member = await login(url, 'member');
  const { payload: { id } } = await request(url, '/api/channels', {
    cookie: admin, json: { title: '投稿変更の確認', invitees: ['member'] }, status: 201,
  });
  const room = `/api/channels/${id}`;
  const receiptHeaders = { 'Idempotency-Key': 'abcdef0123456789abcdef0123456789' };
  const original = { text: '修正前の連絡' };
  const { payload: { item } } = await request(url, `${room}/messages`, { cookie: member, json: original, headers: receiptHeaders, status: 201 });
  const reply = (await request(url, `${room}/messages`, { cookie: admin, json: { text: '確認しました', replyTo: item.id }, status: 201 })).payload.item;
  const post = `${room}/messages/${item.id}`;
  const reaction = `${room}/reactions/${item.id}`;
  const editedText = '修正後の連絡';
  const edit = (cookie, text, version, status = 200) => request(url, post, { cookie, method: 'PATCH', json: { text, version }, status });
  const react = (cookie, kind, selected, status = 200) => request(url, reaction, { cookie, method: 'PUT', json: { kind, selected }, status });

  await edit(admin, editedText, 0, 403);
  await edit(member, '　 ', 0, 400);
  const { payload: { activity: edited } } = await edit(member, editedText, 0);
  assert.equal(edited.editVersion, 1);
  assert.equal(edited.text, editedText);
  assert.deepEqual((await edit(member, editedText, 0)).payload.activity, edited);
  assert.equal((await edit(member, '古い画面からの修正', 0, 409)).payload.error, 'edit_conflict');
  const retry = (await request(url, `${room}/messages`, { cookie: member, json: original, headers: receiptHeaders })).payload.item;
  assert.equal(retry.id, item.id);
  assert.equal(retry.text, editedText);

  const liked = (await react(member, 'like', true)).payload.activity;
  assert.ok(liked.revision > edited.revision);
  assert.deepEqual(liked.reactions, [{ kind: 'like', count: 1, mine: true }]);
  assert.deepEqual((await react(member, 'like', true)).payload.activity, liked);
  await react(admin, 'not-a-reaction', true, 400);
  const shared = (await react(admin, 'like', true)).payload.activity;
  assert.deepEqual(shared.reactions, [{ kind: 'like', count: 2, mine: true }]);
  const removed = (await react(member, 'like', false)).payload.activity;
  assert.deepEqual(removed.reactions, [{ kind: 'like', count: 1, mine: false }]);
  assert.ok(removed.revision > shared.revision);
  const changes = (await request(url, `${room}/updates?withdrawalsAfter=0&changesAfter=${liked.revision}`, { cookie: member })).payload.changes;
  assert.deepEqual(changes, { items: [removed], more: false });

  const history = (await request(url, `${room}/messages?latest=1`, { cookie: member })).payload;
  assert.equal(history.items.find(row => row.id === item.id).text, editedText);
  assert.equal(history.items.find(row => row.id === reply.id).reply.text, editedText);
  assert.equal((await request(url, `${room}/search`, { cookie: member, json: { query: original.text } })).payload.items.length, 0);
  assert.deepEqual((await request(url, `${room}/search`, { cookie: member, json: { query: editedText } })).payload.items.map(row => row.id), [item.id]);

  const snapshot = await databaseCommand(directory, 'backup');
  assert.equal(snapshot.code, 0, snapshot.error);
  const destination = resolve(directory, 'activity-restore');
  const imported = await databaseCommand(destination, 'restore', snapshot.output);
  assert.equal(imported.code, 0, imported.error);
  const restored = await start(destination, false);
  try {
    const restoredMember = await login(restored.url, 'member');
    const result = (await request(restored.url, `${room}/messages?latest=1`, { cookie: restoredMember })).payload;
    assert.deepEqual(result.items, history.items);
  } finally {
    await restored.stop();
  }

  await request(url, post, { cookie: member, method: 'DELETE' });
  await edit(member, editedText, 1, 404);
  await react(member, 'like', true, 404);
  const withdrawn = (await request(url, `${room}/messages?around=${item.id}`, { cookie: member })).payload.items.find(row => row.id === item.id);
  assert.equal(withdrawn.activity, undefined);
  assert.equal(withdrawn.text, null);
  await request(url, `${room}/members/member`, { cookie: admin, method: 'DELETE' });
  await react(member, 'heart', true, 404);
});

test('channel updates page messages and withdrawals independently within the member channel', { timeout: 15_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'channel-updates-');
  const member = await login(url, 'member');
  await request(url, '/api/register', { json: { id: 'outside', password, fullName: '検証用職員' }, status: 202 });
  await request(url, '/api/admin/users/outside', { cookie: admin, json: { decision: 'approved' } });
  const outside = await login(url, 'outside');
  const create = async (title, invitees) => (await request(url, '/api/channels', {
    cookie: admin, json: { title, invitees }, status: 201,
  })).payload.id;
  const channel = await create('一緒に取得する更新', ['member']);
  const other = await create('参加していないチャンネル', ['outside']);
  const endpoint = `/api/channels/${channel}/updates`;
  await request(url, endpoint + '?withdrawalsAfter=0', { status: 401 });
  await request(url, endpoint + '?withdrawalsAfter=0', { cookie: outside, status: 404 });
  await request(url, endpoint + '?after=0', { cookie: member, status: 400 });
  await request(url, endpoint + '?after=-1&withdrawalsAfter=0', { cookie: member, status: 400 });
  await request(url, endpoint + '?after=0&withdrawalsAfter=1.5', { cookie: member, status: 400 });
  const empty = (await request(url, endpoint + '?after=0&withdrawalsAfter=0', { cookie: member })).payload;
  assert.deepEqual(empty, { history: { items: [], more: false }, withdrawals: { items: [], more: false }, readThrough: 0, firstUnread: null });

  const visible = [];
  const withdrawn = [];
  const database = new DatabaseSync(resolve(directory, 'chat.sqlite'));
  try {
    const post = database.prepare('INSERT INTO messages (channel_id, author_id, text, created_at) VALUES (?, ?, ?, ?)');
    const withdraw = database.prepare('INSERT INTO message_withdrawals (channel_id, message_id) VALUES (?, ?)');
    const now = Date.now();
    const foreign = post.run(other, 'admin', null, now).lastInsertRowid;
    withdraw.run(other, foreign);
    for (let index = 0; index < 108; index++) {
      const id = post.run(channel, 'admin', null, now + index).lastInsertRowid;
      withdrawn.push({ id: withdraw.run(channel, id).lastInsertRowid, messageId: id });
    }
    for (let index = 0; index < 57; index++) {
      visible.push(post.run(channel, 'admin', `更新後の投稿 ${index}`, now + 108 + index).lastInsertRowid);
    }
  } finally {
    database.close();
  }

  const first = (await request(url, `${endpoint}?after=${withdrawn.at(-1).messageId}&withdrawalsAfter=0`, { cookie: member })).payload;
  assert.deepEqual(first.history.items.map(item => item.id), visible.slice(0, 50));
  assert.equal(first.history.more, true);
  assert.deepEqual(first.withdrawals, { items: withdrawn.slice(0, 100), more: true });
  assert.equal(first.readThrough, 0);
  assert.equal(first.firstUnread, visible[0]);
  await request(url, `/api/channels/${channel}/read`, { cookie: member, json: { through: visible[2] } });
  const after = first.history.items.at(-1).id;
  const withdrawalsAfter = first.withdrawals.items.at(-1).id;
  const later = (await request(url, `${endpoint}?after=${after}&withdrawalsAfter=${withdrawalsAfter}`, { cookie: member })).payload;
  assert.deepEqual(later.history.items.map(item => item.id), visible.slice(50));
  assert.equal(later.history.more, false);
  assert.deepEqual(later.withdrawals, { items: withdrawn.slice(100), more: false });
  assert.equal(later.readThrough, visible[2]);
  const waiting = (await request(url, `${endpoint}?withdrawalsAfter=${withdrawalsAfter}`, { cookie: member })).payload;
  assert.deepEqual(waiting, { history: null, withdrawals: later.withdrawals, readThrough: visible[2], firstUnread: visible[3] });
  const manager = (await request(url, `${endpoint}?withdrawalsAfter=${withdrawalsAfter}`, { cookie: admin })).payload;
  assert.equal(manager.readThrough, 0);
  assert.equal(manager.firstUnread, null);
  const opening = (await request(url, `/api/channels/${channel}/messages?unread=1`, { cookie: member })).payload;
  assert.equal(opening.firstUnread, visible[3]);
  await request(url, `/api/channels/${channel}/messages`, { cookie: member, json: { text: '本人の投稿' }, status: 201 });
  const tail = (await request(url, `/api/channels/${channel}/messages`, {
    cookie: admin, json: { text: '末尾で取り消す投稿' }, status: 201,
  })).payload.item.id;
  await request(url, `/api/channels/${channel}/messages/${tail}`, { cookie: admin, method: 'DELETE' });
  await request(url, `/api/channels/${channel}/read`, { cookie: member, json: { through: visible.at(-1) } });
  const caughtUp = (await request(url, `${endpoint}?withdrawalsAfter=${withdrawalsAfter}`, { cookie: member })).payload;
  assert.equal(caughtUp.readThrough, visible.at(-1));
  assert.equal(caughtUp.firstUnread, null);
  await request(url, `/api/channels/${channel}/members/member`, { cookie: admin, method: 'DELETE' });
  await request(url, endpoint + '?after=0&withdrawalsAfter=0', { cookie: member, status: 404 });
});

test('only the author can withdraw a post and its content disappears from every server view', { timeout: 20_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'message-withdraw-');
  const member = await login(url, 'member');
  await request(url, '/api/register', { json: { id: 'outside', password, fullName: '検証用職員' }, status: 202 });
  await request(url, '/api/admin/users/outside', { cookie: admin, json: { decision: 'approved' } });
  const outside = await login(url, 'outside');
  const create = async (title, invitees) => (await request(url, '/api/channels', {
    cookie: admin, json: { title, invitees }, status: 201,
  })).payload.id;
  const channel = await create('取り消しの確認', ['member']);
  const room = `/api/channels/${channel}`;
  const other = `/api/channels/${await create('もう一つの会話', ['outside'])}`;
  const text = '取り消される固有の本文';
  const filename = '取り消す資料.bin';
  const textRequest = { cookie: admin, json: { text }, headers: { 'Idempotency-Key': 'a'.repeat(32) } };
  const fileRequest = { cookie: admin, method: 'POST', body: Buffer.from([14, 2, 255]),
    headers: { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': encodeURIComponent(filename),
      'Idempotency-Key': 'b'.repeat(32) } };
  const { payload: { item: original } } = await request(url, room + '/messages', { ...textRequest, status: 201 });
  const { payload: { item: attachment } } = await request(url, room + '/files', { ...fileRequest, status: 201 });
  const { payload: { item: reply } } = await request(url, room + '/messages', {
    cookie: member, json: { text: '受け取りました', replyTo: attachment.id }, status: 201,
  });
  assert.equal(reply.reply.filename, filename);
  for (const item of [original, attachment]) {
    await request(url, `${room}/pins/${item.id}`, { method: 'PUT', cookie: admin });
  }
  const remove = (path, cookie, message, status = 200, csrf = true) =>
    request(url, `${path}/messages/${message}`, { method: 'DELETE', cookie, status, csrf });
  await remove(room, undefined, attachment.id, 401);
  await remove(room, admin, attachment.id, 403, false);
  await remove(room, outside, attachment.id, 404);
  await remove(room, member, attachment.id, 403);
  await remove(room, admin, reply.id, 403);
  await remove(other, admin, attachment.id, 404);
  await request(url, room + '/withdrawals', { cookie: outside, status: 404 });
  await request(url, other + '/withdrawals?after=-1', { cookie: admin, status: 400 });

  const initial = (await request(url, room + '/messages?unread=1', { cookie: member })).payload;
  assert.equal(initial.firstUnread, original.id);
  const removals = await Promise.all([remove(room, admin, original.id), remove(room, admin, original.id)]);
  for (const result of removals) assert.deepEqual(result.payload, { ok: true });
  await remove(room, admin, attachment.id);
  const { payload: events } = await request(url, `${room}/withdrawals?after=${initial.withdrawalsThrough}`, { cookie: member });
  assert.deepEqual(events.items.map(item => item.messageId), [original.id, attachment.id]);
  assert.equal(events.more, false);
  assert.deepEqual((await request(url, other + '/withdrawals', { cookie: outside })).payload.items, []);
  assert.deepEqual((await request(url, `${room}/withdrawals?after=${events.items[0].id}`, { cookie: member })).payload.items,
    events.items.slice(1));

  const opened = (await request(url, `${room}/messages?unread=1&replyTo=${attachment.id}`, { cookie: member })).payload;
  assert.equal(opened.firstUnread, null);
  assert.equal(opened.replyAvailable, false);
  assert.equal(opened.withdrawalsThrough, events.items.at(-1).id);
  const [textMarker, fileMarker, survivingReply] = opened.items;
  assert.deepEqual(textMarker, { ...original, text: null });
  assert.deepEqual(fileMarker, { ...attachment, filename: null, filesize: null });
  assert.deepEqual(survivingReply, { ...reply, reply: { ...reply.reply, filename: null } });
  assert.deepEqual((await request(url, room + '/messages', textRequest)).payload.item, textMarker);
  assert.deepEqual((await request(url, room + '/files', fileRequest)).payload.item, fileMarker);
  await request(url, room + '/messages', { ...textRequest, json: { text: '変えた本文' }, status: 409 });
  await request(url, `${room}/files/${attachment.id}`, { cookie: member, status: 404 });
  await request(url, `${room}/pins/${attachment.id}`, { method: 'PUT', cookie: admin, status: 404 });
  await request(url, room + '/messages', { cookie: member, json: { text: '新しい返信', replyTo: attachment.id }, status: 404 });
  assert.deepEqual((await request(url, room + '/pins', { cookie: member })).payload.items, []);
  for (const query of [{ query: text }, { query: filename }, { query: '', filesOnly: true }]) {
    assert.deepEqual((await request(url, room + '/search', { cookie: member, json: query })).payload.items, []);
  }
  const context = await request(url, `${room}/messages?around=${attachment.id}`, { cookie: member });
  assert.deepEqual(context.payload.items, opened.items);
  const summary = (await request(url, '/api/channels', { cookie: member })).payload.items.find(item => item.id === channel);
  assert.equal(summary.unread, false);

  const snapshot = await databaseCommand(directory, 'backup');
  assert.equal(snapshot.code, 0, snapshot.error);
  const restoredDirectory = resolve(directory, 'withdraw-restore');
  const imported = await databaseCommand(restoredDirectory, 'restore', snapshot.output);
  assert.equal(imported.code, 0, imported.error);
  const restored = await start(restoredDirectory, false);
  try {
    const restoredMember = await login(restored.url, 'member');
    assert.deepEqual((await request(restored.url, room + '/messages', { cookie: restoredMember })).payload.items, opened.items);
    await request(restored.url, `${room}/files/${attachment.id}`, { cookie: restoredMember, status: 404 });
  } finally {
    await restored.stop();
  }
});

test('shared pins are paginated and follow current channel management and membership', { timeout: 20_000 }, async t => {
  const { directory, url, admin } = await startWithMember(t, 'channel-pins-');
  const manager = await login(url, 'member');
  await request(url, '/api/register', { json: { id: 'staff', password, fullName: '検証用職員' }, status: 202 });
  await request(url, '/api/admin/users/staff', { cookie: admin, json: { decision: 'approved' } });
  const staff = await login(url, 'staff');
  const create = async title => (await request(url, '/api/channels', {
    cookie: manager, json: { title, invitees: ['staff'] }, status: 201,
  })).payload.id;
  const channel = await create('固定するチャンネル');
  const other = await create('別のチャンネル');
  const room = `/api/channels/${channel}`;
  const pins = room + '/pins';
  const setPin = (actor, messageId, method = 'PUT', status = 200, csrf = true) => request(url, `${pins}/${messageId}`, {
    cookie: actor, method, status, csrf,
  });
  assert.deepEqual((await request(url, pins, { cookie: staff })).payload, { items: [], before: null });
  await request(url, pins, { cookie: admin, status: 404 });

  const ids = [];
  for (let i = 0; i < 26; i++) {
    const { payload: { item } } = await request(url, room + '/messages', {
      cookie: manager, json: { text: '固定候補の投稿'.repeat(24) }, status: 201,
    });
    ids.push(item.id);
    await setPin(manager, item.id);
  }
  await setPin(manager, ids[0]);
  const { payload: { item: file } } = await request(url, room + '/files', {
    method: 'POST', cookie: manager, body: Buffer.from([19, 255]), status: 201,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Chat-Filename': encodeURIComponent('当番資料.bin') },
  });
  const { payload: { item: outside } } = await request(url, `/api/channels/${other}/messages`, {
    cookie: manager, json: { text: '範囲の外' }, status: 201,
  });
  await setPin(manager, outside.id, 'PUT', 404);
  await setPin(manager, file.id, 'PUT', 403, false);
  await setPin(staff, file.id, 'PUT', 403);
  await setPin(admin, file.id, 'PUT', 404);
  await setPin(manager, file.id);

  const page = (await request(url, pins, { cookie: staff })).payload;
  assert.deepEqual(page.items.map(item => item.id), [file.id, ...ids.slice(2).reverse()]);
  assert.equal(page.items[0].filename, '当番資料.bin');
  assert.equal(page.items[0].filesize, 2);
  assert.equal(page.items[1].text.length, 151);
  const rest = (await request(url, pins + '?before=' + page.before, { cookie: staff })).payload;
  assert.deepEqual(rest.items.map(item => item.id), [ids[1], ids[0]]);
  assert.equal(rest.before, null);
  assert((await request(url, '/api/channels', { cookie: staff })).payload.items.find(item => item.id === channel).unread);

  const details = room + '/messages?around=' + file.id;
  const beforeHandoff = (await request(url, details, { cookie: staff })).payload;
  assert.equal(beforeHandoff.pinned, true);
  assert.equal(beforeHandoff.canManage, false);
  await request(url, room + '/manager', { cookie: manager, json: { target: 'staff' } });
  const afterHandoff = (await request(url, details, { cookie: staff })).payload;
  assert.equal(afterHandoff.canManage, true);
  assert((await request(url, '/api/channels', { cookie: staff })).payload.items.find(item => item.id === channel).canManage);
  await setPin(manager, file.id, 'DELETE', 403);
  await setPin(staff, file.id, 'DELETE');
  await setPin(staff, file.id, 'DELETE');
  assert.equal((await request(url, details, { cookie: staff })).payload.pinned, false);
  assert.deepEqual((await request(url, room + '/files/' + file.id, { cookie: manager })).payload, Buffer.from([19, 255]));

  await request(url, room + '/members/member', { cookie: staff, method: 'DELETE' });
  await request(url, pins, { cookie: manager, status: 404 });
  await request(url, details, { cookie: manager, status: 404 });

  const snapshot = await databaseCommand(directory, 'backup');
  assert.equal(snapshot.code, 0, snapshot.error);
  const restoredDirectory = resolve(directory, 'pins-restore');
  const imported = await databaseCommand(restoredDirectory, 'restore', snapshot.output);
  assert.equal(imported.code, 0, imported.error);
  const restored = await start(restoredDirectory, false);
  try {
    const restoredStaff = await login(restored.url, 'staff');
    const surviving = (await request(restored.url, pins, { cookie: restoredStaff })).payload;
    assert.deepEqual(surviving.items.map(item => item.id), ids.slice(1).reverse());
    const restoredDetails = (await request(restored.url, details, { cookie: restoredStaff })).payload;
    assert.equal(restoredDetails.canManage, true);
    assert.equal(restoredDetails.pinned, false);
  } finally {
    await restored.stop();
  }
});
