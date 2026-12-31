import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, createWriteStream, statfsSync } from 'node:fs';
import { mkdir, mkdtemp, open, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { TOTP } from 'otpauth';
import { openStore } from '../store.js';

const script = fileURLToPath(import.meta.url);
const databaseScript = resolve(dirname(script), '../database.js');
const admin = 'measure-admin';
const staff = 'measure-staff';
const channelCount = 32;
const postsPerChannel = 3000;
const samples = 5;
const attachmentName = '計測用の合成添付.bin';
const attachment = Buffer.alloc(16 * 1024);
for (let index = 0; index < attachment.length; index++) attachment[index] = index % 251;
const body = '院内チャットの計測用に作成した合成連絡です。'.repeat(4);

export async function createBackupFixture(directory, password) {
  await mkdir(directory, { mode: 0o700 });
  const store = await openStore(directory, admin, password);
  const channels = [];
  try {
    await store.register(staff, password, 'バックアップ計測用職員');
    assert.equal(store.reviewUser(admin, staff, 'approved'), true);
    const { secret } = store.setupAdminTotp(admin, false);
    assert.equal((await store.login(admin, password, TOTP.generate({ secret }))).status, 'approved');
    assert.ok(store.issuePasswordReset(admin, staff));
    for (let index = 1; index <= channelCount; index++) {
      const result = store.createChannel(admin, `バックアップ計測用 ${index}`, [staff]);
      channels.push(result.channel);
    }
  } finally {
    store.close();
  }

  const db = new DatabaseSync(join(directory, 'chat.sqlite'));
  let attachments = 0;
  try {
    const insert = db.prepare('INSERT INTO messages (id, channel_id, author_id, text, created_at) VALUES (?, ?, ?, ?, ?)');
    const attach = db.prepare('INSERT INTO attachments (message_id, name, size, content) VALUES (?, ?, ?, ?)');
    const reply = db.prepare('INSERT INTO message_replies (message_id, parent_id) VALUES (?, ?)');
    const pin = db.prepare('INSERT INTO channel_pins (channel_id, message_id) VALUES (?, ?)');
    const withdraw = db.prepare('INSERT INTO message_withdrawals (channel_id, message_id) VALUES (?, ?)');
    const read = db.prepare('UPDATE channel_reads SET read_through = ? WHERE channel_id = ? AND user_id = ?');
    const receipt = db.prepare('INSERT INTO submission_receipts (channel_id, author_id, request_id, fingerprint, message_id) VALUES (?, ?, ?, ?, ?)');
    const receiptBytes = Buffer.alloc(32);
    const timestamp = Date.UTC(2025, 0, 1);
    db.exec('BEGIN IMMEDIATE');
    for (const { id: channel } of channels) {
      const first = (channel - 1) * postsPerChannel + 1;
      const last = first + postsPerChannel - 1;
      for (let index = 0; index < postsPerChannel; index++) {
        const id = first + index;
        const isAttachment = index % 400 === 390 || id === last;
        const withdrawn = index % 384 === 381;
        insert.run(id, channel, admin, isAttachment || withdrawn ? null : `${body} ${id}`, timestamp + id);
        receipt.run(channel, admin, id.toString(16).padStart(32, '0'), receiptBytes, id);
        if (isAttachment) {
          attach.run(id, attachmentName, attachment.length, attachment);
          attachments++;
        }
        if (withdrawn) withdraw.run(channel, id);
        if (id === last - 1) reply.run(id, first);
      }
      pin.run(channel, first);
      read.run(last - 3, channel, staff);
    }
    db.exec('COMMIT');
  } finally {
    db.close();
  }

  const messages = channelCount * postsPerChannel;
  return {
    channel: channels.at(-1), staff, attachmentName, attachment,
    expectedText: `${body} ${messages - 1}`,
    expected: { valid: true, users: 2, channels: channelCount, messages, attachments, sessions: 0, passwordResets: 0 },
  };
}

function timeCommand(command, directory, temporary, { input = 'ignore', output = 'pipe' } = {}) {
  const start = performance.now();
  const result = spawnSync(process.execPath, [databaseScript, command], {
    env: { ...process.env, CHAT_DATA_DIR: directory, TMPDIR: temporary },
    stdio: [input, output, 'pipe'], encoding: 'utf8', timeout: 120_000,
  });
  const ms = performance.now() - start;
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} が失敗しました。${result.stderr.trim() || result.signal}`);
  return { ms, output: result.stdout };
}

async function timeArchive(command, archive, directory, temporary) {
  const file = await open(archive, command === 'backup' ? 'w' : 'r', 0o600);
  try {
    return timeCommand(command, directory, temporary, command === 'backup' ? { output: file.fd } : { input: file.fd });
  } finally {
    await file.close();
  }
}

function confirmRestore(directory, fixture) {
  const db = new DatabaseSync(join(directory, 'chat.sqlite'), { readOnly: true });
  try {
    const { name, content } = db.prepare('SELECT name, content FROM attachments WHERE message_id = ?').get(fixture.expected.messages);
    assert.equal(name, fixture.attachmentName);
    assert.deepEqual(Buffer.from(content), fixture.attachment);
    assert.equal(db.prepare('SELECT text FROM messages WHERE id = ?').get(fixture.expected.messages - 1).text, fixture.expectedText);
    assert.equal(db.prepare('SELECT count(*) AS count FROM sessions').get().count, 0);
    assert.equal(db.prepare('SELECT count(*) AS count FROM password_resets').get().count, 0);
  } finally {
    db.close();
  }
}

function summarize(timings) {
  const sorted = [...timings].sort((a, b) => a - b);
  return {
    medianMs: Number(sorted[Math.floor(sorted.length / 2)].toFixed(2)),
    samplesMs: timings.map(ms => Number(ms.toFixed(2))),
  };
}

async function timeRejection(command, archive, destination, temporary) {
  function usedBytes() {
    const { blocks, bavail, bsize } = statfsSync(temporary);
    return (blocks - bavail) * bsize;
  }

  const initialUsage = usedBytes();
  let peakUsage = initialUsage;
  const start = performance.now();
  const child = spawn(process.execPath, [databaseScript, command], {
    env: { ...process.env, CHAT_DATA_DIR: destination, TMPDIR: temporary, SQLITE_TMPDIR: temporary },
    stdio: 'pipe', signal: AbortSignal.timeout(120_000),
  });
  let output = '';
  let error = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { error += chunk; });
  const transfer = pipeline(createReadStream(archive), child.stdin).catch(error => error);
  const timer = setInterval(() => { peakUsage = Math.max(peakUsage, usedBytes()); }, 2);
  try {
    const [code] = await once(child, 'close');
    const ms = performance.now() - start;
    const transferError = await transfer;
    if (transferError && !['EPIPE', 'ERR_STREAM_PREMATURE_CLOSE'].includes(transferError.code)) throw transferError;
    assert.equal(code, 1, error);
    assert.equal(output, '');
    assert.match(error, /バイト数がページ構成と一致しません/);
    assert.deepEqual(await readdir(temporary), []);
    assert.deepEqual(await readdir(destination), []);
    return { ms, peakBytes: peakUsage - initialUsage };
  } finally {
    clearInterval(timer);
  }
}

async function measureConcatenated(archive, source, temporary, fixture) {
  await timeArchive('backup', archive, source, temporary);
  const verified = await timeArchive('verify', archive, source, temporary);
  assert.deepEqual(JSON.parse(verified.output), fixture.expected);

  const input = join(temporary, 'concatenated.sqlite');
  const scratch = join(temporary, 'work');
  const destination = join(temporary, 'restored');
  await mkdir(scratch);
  await mkdir(destination);
  await pipeline((async function* () {
    yield* createReadStream(archive);
    yield* createReadStream(archive);
  })(), createWriteStream(input, { flags: 'wx', mode: 0o600 }));
  const { size: archiveBytes } = await stat(archive);
  const { size: inputBytes } = await stat(input);
  assert.equal(inputBytes, archiveBytes * 2);

  const report = { samples, archiveBytes, inputBytes };
  for (const command of ['verify', 'restore']) {
    const readings = [];
    for (let sample = 0; sample < samples; sample++) {
      readings.push(await timeRejection(command, input, destination, scratch));
    }
    const peakBytes = readings.map(reading => reading.peakBytes);
    const sortedPeaks = [...peakBytes].sort((a, b) => a - b);
    report[command] = {
      ...summarize(readings.map(reading => reading.ms)),
      medianPeakBytes: sortedPeaks[Math.floor(sortedPeaks.length / 2)],
      samplesPeakBytes: peakBytes,
    };
  }
  console.log(JSON.stringify(report, null, 2));
}

async function measure(concatenated) {
  process.umask(0o077);
  const temporary = await mkdtemp(join(tmpdir(), 'chat-measure-backup-'));
  try {
    const source = join(temporary, 'source');
    const destination = join(temporary, 'restored');
    const archive = join(temporary, 'archive.sqlite');
    const fixture = await createBackupFixture(source, randomBytes(24).toString('base64url'));
    if (concatenated) {
      await measureConcatenated(archive, source, temporary, fixture);
      return;
    }
    const timings = { backup: [], verify: [], restore: [] };
    for (let sample = 0; sample < samples; sample++) {
      const backup = await timeArchive('backup', archive, source, temporary);
      const verified = await timeArchive('verify', archive, source, temporary);
      assert.deepEqual(JSON.parse(verified.output), fixture.expected);
      const restored = await timeArchive('restore', archive, destination, temporary);
      confirmRestore(destination, fixture);
      timings.backup.push(backup.ms);
      timings.verify.push(verified.ms);
      timings.restore.push(restored.ms);
      await rm(destination, { recursive: true });
    }
    console.log(JSON.stringify({
      samples, archiveBytes: (await stat(archive)).size, ...fixture.expected,
      backup: summarize(timings.backup), verify: summarize(timings.verify), restore: summarize(timings.restore),
    }, null, 2));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  const { values } = parseArgs({ options: { concatenated: { type: 'boolean' } } });
  await measure(values.concatenated);
}
