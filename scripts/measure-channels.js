import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { TOTP } from 'otpauth';
import { openStore } from '../store.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const measureSearchMode = process.argv[2] === '--search';
const measureFilesMode = process.argv[2] === '--files';
const measureRepliesMode = process.argv[2] === '--replies';
const measurePinsMode = process.argv[2] === '--pins';
const measureUnreadMode = process.argv[2] === '--unread';
const measureWithdrawalsMode = process.argv[2] === '--withdrawals';
const measureAccessEventsMode = process.argv[2] === '--access-events';
const measureInviteesMode = process.argv[2] === '--invitees';
const measureCreationRetryMode = process.argv[2] === '--creation-retry';
const measureChannelTitleMode = process.argv[2] === '--channel-title';
const measureChannelUpdatesMode = process.argv[2] === '--channel-updates';
const measureAdminDirectoryMode = process.argv[2] === '--admin-directory';
const measureLogoutMode = process.argv[2] === '--logout-retry';
const measureResumeMode = process.argv[2] === '--resume-check';
const measureBindingMode = process.argv[2] === '--session-binding';
const singleChannel = measureSearchMode || measureFilesMode || measureRepliesMode || measurePinsMode
  || measureUnreadMode || measureWithdrawalsMode || measureInviteesMode || measureCreationRetryMode || measureChannelUpdatesMode
  || measureAdminDirectoryMode || measureLogoutMode || measureResumeMode || measureBindingMode;
const channelCount = singleChannel ? 1 : 32;
const messagesPerChannel = 96_000 / channelCount;
const unreadBacklog = 10_000;
const fileInterval = 400;
const replyCount = 25;
const pinInterval = 384;
const withdrawalInterval = 384;
const accessEventsPerChannel = 2000;
const directorySize = 10_000;
const adminDirectorySize = 12_000;
const parallel = 8;
const batches = 20;
const username = 'measure';
const author = 'measure-author';
const password = randomBytes(24).toString('base64url');
const searchBody = '院内チャットの計測用に作成した合成データ。'.repeat(8);

function seed(database) {
  const channel = database.prepare('INSERT INTO channels (title, created_by, created_at) VALUES (?, ?, ?)');
  const member = database.prepare('INSERT INTO memberships (channel_id, user_id) VALUES (?, ?)');
  const message = database.prepare('INSERT INTO messages (channel_id, author_id, text, created_at) VALUES (?, ?, ?, ?)');
  const attach = database.prepare('INSERT INTO attachments (message_id, name, size, content) VALUES (?, ?, ?, ?)');
  const reply = database.prepare('INSERT INTO message_replies (message_id, parent_id) VALUES (?, ?)');
  const pin = database.prepare('INSERT INTO channel_pins (channel_id, message_id) VALUES (?, ?)');
  const withdrawal = database.prepare('INSERT INTO message_withdrawals (channel_id, message_id) VALUES (?, ?)');
  const accessEvent = database.prepare(`
    INSERT INTO channel_access_events (channel_id, sequence, actor_id, target_id, action, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const read = database.prepare('INSERT INTO channel_reads (channel_id, user_id, read_through) VALUES (?, ?, ?)');
  const addStaff = database.prepare(`
    INSERT INTO users (id, salt, password_hash, status, created_at) VALUES (?, ?, ?, ?, ?)
  `);
  const fileContent = Buffer.alloc(512);
  const start = Date.now() - channelCount * messagesPerChannel;
  database.exec('BEGIN IMMEDIATE');
  try {
    for (let index = 0; index < channelCount; index++) {
      const { lastInsertRowid } = channel.run(`計測用 ${index + 1}`, username, start);
      member.run(lastInsertRowid, username);
      member.run(lastInsertRowid, author);
      if (measureInviteesMode) {
        const fixtureSalt = Buffer.alloc(16);
        const fixtureHash = Buffer.alloc(64);
        for (let number = 0; number < directorySize; number++) {
          const id = `staff-${String(number).padStart(5, '0')}`;
          addStaff.run(id, fixtureSalt, fixtureHash, 'approved', start);
          if (number >= 9000 && number < 9010) member.run(lastInsertRowid, id);
        }
      }
      if (measureAdminDirectoryMode) {
        const fixtureSalt = Buffer.alloc(16);
        const fixtureHash = Buffer.alloc(64);
        for (let number = 0; number < adminDirectorySize; number++) {
          const id = `staff-${String(number).padStart(5, '0')}`;
          addStaff.run(id, fixtureSalt, fixtureHash, number % 2 ? 'approved' : 'pending', start + number);
        }
      }
      let first = 0;
      let latest = 0;
      for (let row = 0; row < messagesPerChannel; row++) {
        const isFile = measureFilesMode && row % fileInterval === 0;
        const withdrawn = (measureWithdrawalsMode || measureChannelUpdatesMode || measureResumeMode) && row % withdrawalInterval === 0;
        let text = '合成メッセージ';
        if (measureSearchMode) {
          const keyword = row === 7 ? 'oldest-synthetic' : row % 3000 === 10 ? 'handoff-search' : '';
          text = searchBody + keyword;
        }
        latest = message.run(lastInsertRowid, author, isFile || withdrawn ? null : text,
          start + index * messagesPerChannel + row).lastInsertRowid;
        if (row === 0) first = latest;
        if (isFile) attach.run(latest, `Synthetic-${row}.bin`, fileContent.length, fileContent);
        if (measureRepliesMode && row >= messagesPerChannel - replyCount) reply.run(latest, first);
        if (measurePinsMode && row % pinInterval === 0) pin.run(lastInsertRowid, latest);
        if (withdrawn) withdrawal.run(lastInsertRowid, latest);
      }
      const seen = measureUnreadMode ? latest - unreadBacklog : latest - Number(index < channelCount / 2);
      read.run(lastInsertRowid, username, seen);
      read.run(lastInsertRowid, author, latest);
      if (measureAccessEventsMode) {
        for (let sequence = 1; sequence <= accessEventsPerChannel; sequence++) {
          accessEvent.run(lastInsertRowid, sequence, username, author, sequence % 2 ? 'invite' : 'remove',
            start + index * accessEventsPerChannel + sequence);
        }
      }
    }
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

async function readAddress(child) {
  let output = '';
  for await (const chunk of child.stdout.setEncoding('utf8').iterator({ destroyOnReturn: false })) {
    output += chunk;
    const match = /Listening on 127\.0\.0\.1:(\d+)/.exec(output);
    if (match) return `http://127.0.0.1:${match[1]}`;
  }
  throw new Error('計測用サーバーを起動できませんでした。');
}

async function session(address, secret) {
  const response = await fetch(address + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Chat-Request': '1' },
    body: JSON.stringify({ id: username, password, totp: TOTP.generate({ secret }) }),
    signal: AbortSignal.timeout(8000),
  });
  assert.equal(response.status, 200);
  await response.json();
  return { Cookie: response.headers.get('Set-Cookie').split(';')[0] };
}

async function measureList(address, headers) {
  return sampleLatency(async () => {
    const start = performance.now();
    const response = await fetch(address + '/api/channels', { headers, signal: AbortSignal.timeout(8000) });
    assert.equal(response.status, 200);
    const { items } = await response.json();
    assert.equal(items.length, channelCount);
    assert(items.every((channel, index) => channel.title === `計測用 ${channelCount - index}`));
    assert.equal(items.filter(channel => channel.unread).length, channelCount / 2);
    return performance.now() - start;
  });
}

async function getSingleChannel(address, headers) {
  const response = await fetch(address + '/api/channels', { headers, signal: AbortSignal.timeout(8000) });
  assert.equal(response.status, 200);
  const { items } = await response.json();
  assert.equal(items.length, 1);
  return items[0].id;
}

async function channelSearch(address, headers) {
  const path = `/api/channels/${await getSingleChannel(address, headers)}/search`;

  return async (payload) => {
    const start = performance.now();
    const response = await fetch(address + path, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'X-Chat-Request': '1' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(8000),
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    return { data, elapsed: performance.now() - start };
  };
}

async function measureSearch(search) {
  const current = await sampleLatency(async () => {
    const { data, elapsed } = await search({ query: 'handoff-search' });
    assert(data.items.length && data.items.every(item => item.text.endsWith('handoff-search')));
    return elapsed;
  });
  const start = performance.now();
  let pages = 0;
  let cursor;
  let oldest;
  do {
    const { data } = await search({ query: 'oldest-synthetic', before: cursor });
    pages++;
    oldest = data.items[0];
    cursor = data.before;
  } while (!oldest && cursor && pages <= 96);
  assert(oldest?.text.endsWith('oldest-synthetic'));
  return { current, historicalPages: pages, historicalScanMs: Number((performance.now() - start).toFixed(2)) };
}

function measureFiles(search) {
  return sampleLatency(async () => {
    const { data, elapsed } = await search({ query: '', filesOnly: true });
    assert.equal(data.items.length, 25);
    assert(data.items.every(item => item.filename?.endsWith('.bin') && item.filesize === 512));
    assert(data.before > 0);
    return elapsed;
  });
}

async function measureReplies(address, headers) {
  const channel = await getSingleChannel(address, headers);
  const path = `/api/channels/${channel}/messages`;

  async function history(query = '') {
    const start = performance.now();
    const response = await fetch(address + path + query, { headers, signal: AbortSignal.timeout(8000) });
    assert.equal(response.status, 200);
    const { items } = await response.json();
    return { items, elapsed: performance.now() - start };
  }

  const { items } = await history();
  const parent = items.at(-1).reply.id;
  const recent = await sampleLatency(async () => {
    const { items, elapsed } = await history();
    assert.equal(items.length, 50);
    assert.equal(items.filter(item => item.reply?.id === parent).length, replyCount);
    return elapsed;
  });
  const originalContext = await sampleLatency(async () => {
    const { items, elapsed } = await history(`?around=${parent}`);
    assert.equal(items[0].id, parent);
    assert.equal(items.length, 16);
    return elapsed;
  });
  return { repliesInRecentHistory: replyCount, recent, originalContext };
}

async function measurePins(address, headers) {
  const channel = await getSingleChannel(address, headers);
  const current = await sampleLatency(async () => {
    const start = performance.now();
    const response = await fetch(
      address + `/api/channels/${channel}/pins`, { headers, signal: AbortSignal.timeout(8000) },
    );
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.items.length, 25);
    assert(data.items.every((item, index) => index === 0 || data.items[index - 1].id > item.id));
    assert.equal(data.before, data.items.at(-1).id);
    return performance.now() - start;
  });
  return { pins: messagesPerChannel / pinInterval, current };
}

async function measureUnread(address, headers) {
  const channel = await getSingleChannel(address, headers);
  const endpoint = `${address}/api/channels/${channel}/messages?unread=1`;
  const current = await sampleLatency(async () => {
    const start = performance.now();
    const response = await fetch(endpoint, { headers, signal: AbortSignal.timeout(8000) });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.firstUnread, messagesPerChannel - unreadBacklog + 1);
    assert.equal(data.items.length, 50);
    assert(data.items.every((item, index) => item.id === data.firstUnread + index));
    assert.equal(data.moreOlder, true);
    assert.equal(data.moreNewer, true);
    return performance.now() - start;
  });
  return { unreadBacklog, current };
}

async function measureWithdrawals(address, headers) {
  const channel = await getSingleChannel(address, headers);
  const endpoint = `${address}/api/channels/${channel}/withdrawals`;
  const withdrawals = messagesPerChannel / withdrawalInterval;
  const load = (after, expectedCount, hasMore) => sampleLatency(async () => {
    const start = performance.now();
    const response = await fetch(`${endpoint}?after=${after}`, { headers, signal: AbortSignal.timeout(8000) });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.items.length, expectedCount);
    assert.equal(data.more, hasMore);
    assert(data.items.every((item, index) => item.id === after + index + 1
      && item.messageId === (item.id - 1) * withdrawalInterval + 1));
    return performance.now() - start;
  });
  return { withdrawals, empty: await load(withdrawals, 0, false), firstPage: await load(0, 100, true) };
}

async function measureAccessEvents(address, headers) {
  const channels = await fetch(address + '/api/channels', { headers, signal: AbortSignal.timeout(8000) });
  assert.equal(channels.status, 200);
  const { items } = await channels.json();
  assert.equal(items.length, channelCount);
  const endpoint = `${address}/api/channels/${items[0].id}/access-events`;
  const load = (before, hasMore) => sampleLatency(async () => {
    const start = performance.now();
    const query = before ? `?before=${before}` : '';
    const response = await fetch(endpoint + query, { headers, signal: AbortSignal.timeout(8000) });
    assert.equal(response.status, 200);
    const data = await response.json();
    const latest = before ? before - 1 : accessEventsPerChannel;
    assert.equal(data.items.length, 50);
    assert(data.items.every((item, index) => item.id === latest - index));
    assert.equal(data.more, hasMore);
    return performance.now() - start;
  });
  return { accessEvents: channelCount * accessEventsPerChannel,
    newest: await load(null, true), oldest: await load(51, false) };
}

async function measureInvitees(address, headers) {
  const channel = await getSingleChannel(address, headers);
  const endpoint = `${address}/api/channels/${channel}/invitees`;
  const load = (query, expectedIds, cursor) => sampleLatency(async () => {
    const start = performance.now();
    const response = await fetch(`${endpoint}?query=${query}`, { headers, signal: AbortSignal.timeout(8000) });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.deepEqual(data.items.map(item => item.id), expectedIds);
    assert.equal(data.after, cursor);
    return performance.now() - start;
  });
  const firstIds = Array.from({ length: 50 }, (_, index) => `staff-${String(9010 + index).padStart(5, '0')}`);
  return { syntheticStaff: directorySize, firstPage: await load('staff-09', firstIds, firstIds.at(-1)),
    singleMatch: await load('staff-09999', ['staff-09999'], null) };
}

async function measureCreationRetries(address, headers) {
  const endpoint = address + '/api/channels';
  const body = JSON.stringify({ title: '作成の再試行を測る合成チャンネル', invitees: [author] });
  const key = randomBytes(16).toString('hex');
  const send = () => fetch(endpoint, {
    method: 'POST', body, signal: AbortSignal.timeout(8000),
    headers: { ...headers, 'X-Chat-Request': '1', 'Content-Type': 'application/json', 'Idempotency-Key': key },
  });
  const response = await send();
  assert.equal(response.status, 201);
  const created = await response.json();
  const retry = await sampleLatency(async () => {
    const start = performance.now();
    const response = await send();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), created);
    return performance.now() - start;
  });
  const channels = await fetch(endpoint, { headers, signal: AbortSignal.timeout(8000) });
  assert.equal(channels.status, 200);
  const { items } = await channels.json();
  assert.equal(items.length, channelCount + 1);
  assert.equal(items.filter(item => item.title === created.title).length, 1);
  return { retry };
}

async function measureChannelTitles(address, headers) {
  const endpoint = address + '/api/channels';
  const response = await fetch(endpoint, { headers, signal: AbortSignal.timeout(8000) });
  assert.equal(response.status, 200);
  const { items } = await response.json();
  assert(items.length >= parallel);
  const targets = items.slice(0, parallel);
  const update = (channel, title, previousTitle = channel.title) => fetch(`${endpoint}/${channel.id}/title`, {
    method: 'PATCH', body: JSON.stringify({ title, previousTitle }), signal: AbortSignal.timeout(8000),
    headers: { ...headers, 'X-Chat-Request': '1', 'Content-Type': 'application/json' },
  });
  let number = 0;
  const changed = await sampleLatency(async (_, worker) => {
    const channel = targets[worker];
    const title = `計測用の変更 ${++number}`;
    const start = performance.now();
    const response = await update(channel, title);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { title });
    channel.title = title;
    return performance.now() - start;
  });
  const conflict = await sampleLatency(async (_, worker) => {
    const channel = targets[worker];
    const start = performance.now();
    const response = await update(channel, '計測中に保存しない名前', '計測前の名前');
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: 'channel_title_changed', title: channel.title });
    return performance.now() - start;
  });
  return { changed, conflict };
}

async function measureChannelUpdates(address, headers) {
  const channel = await getSingleChannel(address, headers);
  const base = `${address}/api/channels/${channel}`;
  const withdrawals = messagesPerChannel / withdrawalInterval;
  async function read(path) {
    const response = await fetch(base + path, { headers, signal: AbortSignal.timeout(8000) });
    assert.equal(response.status, 200);
    return response.json();
  }
  async function measure(after, withdrawalsAfter) {
    const separate = async () => {
      const [history, withdrawals] = await Promise.all([
        read(`/messages?after=${after}`), read(`/withdrawals?after=${withdrawalsAfter}`),
      ]);
      return { history, withdrawals };
    };
    const combined = () => read(`/updates?after=${after}&withdrawalsAfter=${withdrawalsAfter}`);
    const expected = await separate();
    const sample = operation => sampleLatency(async () => {
      const start = performance.now();
      assert.deepEqual(await operation(), expected);
      return performance.now() - start;
    });
    return { separate: await sample(separate), combined: await sample(combined) };
  }
  return { withdrawals, idle: await measure(messagesPerChannel, withdrawals), backlog: await measure(0, 0) };
}

async function measureAdminDirectory(address, headers) {
  const endpoint = address + '/api/admin/users';
  async function read(query) {
    const response = await fetch(endpoint + query, { headers, signal: AbortSignal.timeout(8000) });
    assert.equal(response.status, 200);
    const body = await response.text();
    return { data: JSON.parse(body), bytes: Buffer.byteLength(body) };
  }
  async function sample(query, pending, registered) {
    const { bytes } = await read(query);
    const latency = await sampleLatency(async () => {
      const start = performance.now();
      const { data } = await read(query);
      assert.equal(data.pending.length, pending);
      assert.equal(data.registered.length, registered);
      return performance.now() - start;
    });
    return { bytes, ...latency };
  }
  return {
    syntheticStaff: adminDirectorySize,
    full: await sample('', adminDirectorySize / 2, adminDirectorySize / 2 + 2),
    firstPages: await sample('?query=', 50, 50),
    singleMatch: await sample('?query=staff-11999', 0, 1),
  };
}

async function measureLogoutRetries(address, headers) {
  const endpoint = address + '/api/me';
  const response = await fetch(endpoint, { headers, signal: AbortSignal.timeout(8000) });
  assert.equal(response.status, 200);
  const { logoutTarget: target } = await response.json();
  const retry = () => fetch(address + '/api/logout/revoke', {
    method: 'POST', body: JSON.stringify({ target }), signal: AbortSignal.timeout(8000),
    headers: { ...headers, 'X-Chat-Request': '1', 'Content-Type': 'application/json' },
  });
  assert.equal((await retry()).status, 200);
  const ended = await fetch(endpoint, { headers, signal: AbortSignal.timeout(8000) });
  assert.equal(ended.status, 401);
  const acknowledgement = await sampleLatency(async () => {
    const start = performance.now();
    const response = await retry();
    assert.equal(response.status, 200);
    assert.equal(response.headers.has('Set-Cookie'), false);
    assert.deepEqual(await response.json(), { ok: true });
    return performance.now() - start;
  });
  return { acknowledgement };
}

async function measureResumeCheck(address, headers) {
  const channel = await getSingleChannel(address, headers);
  const withdrawals = messagesPerChannel / withdrawalInterval;
  const check = previous => sampleLatency(async () => {
    const start = performance.now();
    const response = await fetch(`${address}/api/me?channel=${channel}&withdrawalsAfter=${previous}`, {
      headers, signal: AbortSignal.timeout(8000),
    });
    assert.equal(response.status, 200);
    const state = await response.json();
    assert.equal(state.user.id, username);
    assert.equal(state.channel.canManage, true);
    assert.equal(state.channel.memberCount, 2);
    assert.equal(state.channel.withdrawals.items.length, withdrawals - previous);
    assert.equal(state.channel.withdrawals.more, false);
    return performance.now() - start;
  });
  return { withdrawals, unchanged: await check(withdrawals), missedWithdrawal: await check(withdrawals - 1) };
}

async function measureViewBinding(address, headers) {
  const channel = await getSingleChannel(address, headers);
  const me = await fetch(address + '/api/me', { headers, signal: AbortSignal.timeout(8000) });
  assert.equal(me.status, 200);
  const { logoutTarget } = await me.json();
  const endpoint = `${address}/api/channels/${channel}/updates?after=${messagesPerChannel}&withdrawalsAfter=0`;
  const sample = auth => sampleLatency(async () => {
    const start = performance.now();
    const response = await fetch(endpoint, { headers: auth, signal: AbortSignal.timeout(8000) });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      history: { items: [], more: false }, withdrawals: { items: [], more: false },
      readThrough: messagesPerChannel - 1, firstUnread: messagesPerChannel,
    });
    return performance.now() - start;
  });
  return { ordinary: await sample(headers), bound: await sample({ ...headers, 'X-Chat-Session': logoutTarget }) };
}

async function sampleLatency(operation) {
  for (let index = 0; index < 3; index++) await Promise.all(Array.from({ length: parallel }, operation));
  const samples = [];
  for (let index = 0; index < batches; index++) {
    samples.push(...await Promise.all(Array.from({ length: parallel }, operation)));
  }
  samples.sort((a, b) => a - b);
  const percentile = fraction => Number(samples[Math.ceil(fraction * samples.length) - 1].toFixed(2));
  return { p50Ms: percentile(0.5), p95Ms: percentile(0.95) };
}

const parent = join(root, 'data');
await mkdir(parent, { recursive: true, mode: 0o700 });
const directory = await mkdtemp(join(parent, 'measure-channels-'));
let database;
let child;
let close;
try {
  const store = await openStore(directory, username, password);
  await store.register(author, password, 'チャンネル計測用職員');
  store.reviewUser(username, author, 'approved');
  const { secret } = store.setupAdminTotp(username, false);
  store.close();
  database = new DatabaseSync(join(directory, 'chat.sqlite'));
  seed(database);

  child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', CHAT_DATA_DIR: directory, CHAT_ADMIN_PASSWORD: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  close = once(child, 'close');
  const address = await readAddress(child);
  const headers = await session(address, secret);
  let results;
  if (measureSearchMode) {
    results = await measureSearch(await channelSearch(address, headers));
  } else if (measureFilesMode) {
    const search = await channelSearch(address, headers);
    const current = await measureFiles(search);
    database.exec('DROP INDEX messages_with_attachments');
    const baseline = await measureFiles(search);
    results = { files: messagesPerChannel / fileInterval, withFileIndex: current, withoutFileIndex: baseline };
  } else if (measureRepliesMode) {
    results = await measureReplies(address, headers);
  } else if (measurePinsMode) {
    results = await measurePins(address, headers);
  } else if (measureUnreadMode) {
    results = await measureUnread(address, headers);
  } else if (measureWithdrawalsMode) {
    results = await measureWithdrawals(address, headers);
  } else if (measureAccessEventsMode) {
    results = await measureAccessEvents(address, headers);
  } else if (measureInviteesMode) {
    results = await measureInvitees(address, headers);
  } else if (measureCreationRetryMode) {
    results = await measureCreationRetries(address, headers);
  } else if (measureChannelTitleMode) {
    results = await measureChannelTitles(address, headers);
  } else if (measureChannelUpdatesMode) {
    results = await measureChannelUpdates(address, headers);
  } else if (measureAdminDirectoryMode) {
    results = await measureAdminDirectory(address, headers);
  } else if (measureLogoutMode) {
    results = await measureLogoutRetries(address, headers);
  } else if (measureResumeMode) {
    results = await measureResumeCheck(address, headers);
  } else if (measureBindingMode) {
    results = await measureViewBinding(address, headers);
  } else {
    const current = await measureList(address, headers);
    // Remove the index in the disposable database for the baseline measurement.
    database.exec('DROP INDEX messages_last_activity');
    const baseline = await measureList(address, headers);
    results = { withActivityIndex: current, withoutActivityIndex: baseline };
  }
  console.log(JSON.stringify({
    channels: channelCount, messages: channelCount * messagesPerChannel, parallel, samplesPerConfiguration: parallel * batches,
    ...results,
  }, null, 2));
} finally {
  if (child) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await close;
  }
  database?.close();
  await rm(directory, { recursive: true, force: true });
}
