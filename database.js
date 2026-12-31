import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, link, mkdir, mkdtemp, open, readdir, readFile, rm, stat, statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { addAbortSignal } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import { normalizeAttachmentName } from './public/attachment-name.js';
import { reactions } from './public/reactions.js';
import { isStorageFull, normalizeId, openStore, validPassword } from './store.js';

process.umask(0o077);

const directory = process.env.CHAT_DATA_DIR || 'data';
const filename = 'chat.sqlite';
const target = join(directory, filename);
const databaseFiles = [filename, `${filename}-wal`, `${filename}-shm`, `${filename}-journal`];
const sqliteSignature = Buffer.from('SQLite format 3\0');
const sqliteHeaderBytes = 100;
const snapshotSizeMismatch = 'SQLite バックアップのバイト数がページ構成と一致しません。';
const reportSizeMismatch = 'SQLite バックアップのバイト数が検証レポートと一致しません。';
const storageUsage = 'node database.js storage [--snapshot-bytes <バイト数>]';
const verifyUsage = 'node database.js verify [--sha256] [--expect-report <ファイルまたは->]';
const restoreUsage = 'node database.js restore [--report] [--expect-sha256 <値> | --expect-report <ファイルまたは->]';
const setupTotpUsage = 'node database.js setup-admin-totp <管理者 ID> [--replace]';
const sha256Pattern = /^[0-9a-f]{64}$/i;
const maxPipedReportBytes = 4096;
const capacityMessages = {
  backup: 'バックアップの作成に必要な空き容量が足りません。コンテナの一時領域と出力先を確認してください。',
  verify: 'バックアップの検証に必要な空き容量が足りません。コンテナの一時領域を確認してください。',
  restore: 'バックアップの復元に必要な空き容量が足りません。復元先のボリュームを確認してください。',
};
const requiredColumns = {
  users: ['id', 'salt', 'password_hash', 'role', 'status', 'created_at'],
  sessions: ['token_hash', 'user_id', 'expires_at'],
  channels: ['id', 'title', 'created_by', 'created_at'],
  memberships: ['channel_id', 'user_id'],
  messages: ['id', 'channel_id', 'author_id', 'text', 'created_at'],
  attachments: ['message_id', 'name', 'size', 'content'],
};
const receiptColumns = {
  submission_receipts: ['channel_id', 'author_id', 'request_id', 'fingerprint', 'message_id'],
  channel_creation_receipts: ['creator_id', 'request_id', 'fingerprint', 'channel_id'],
  channel_invitation_receipts: ['channel_id', 'actor_id', 'request_id', 'fingerprint'],
};

async function databaseFileSize(file) {
  try {
    const info = await stat(join(directory, file));
    if (!info.isFile()) throw new Error('SQLite の保存ファイルを確認できません。');
    return info.size;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return 0;
  }
}

async function storageReport(snapshotBytes) {
  const temporaryDirectory = tmpdir();
  const [dataSpace, temporarySpace, dataLocation, temporaryLocation, sizes] = await Promise.all([
    statfs(directory),
    statfs(temporaryDirectory),
    stat(directory, { bigint: true }),
    stat(temporaryDirectory, { bigint: true }),
    Promise.all(databaseFiles.map(databaseFileSize)),
  ]);
  const filesystem = ({ bsize, blocks, bavail }) => ({ totalBytes: blocks * bsize, availableBytes: bavail * bsize });
  const data = filesystem(dataSpace);
  const temporary = filesystem(temporarySpace);
  const [databaseBytes, walBytes, sharedMemoryBytes, journalBytes] = sizes;
  const report = {
    data,
    temporary,
    sameFilesystem: dataLocation.dev === temporaryLocation.dev,
    sqlite: { databaseBytes, walBytes, sharedMemoryBytes, journalBytes, totalBytes: sizes.reduce((total, size) => total + size, 0) },
  };
  if (snapshotBytes !== undefined) {
    report.snapshot = {
      bytes: snapshotBytes,
      verifyShortfallBytes: Math.max(0, snapshotBytes - temporary.availableBytes),
      restoreShortfallBytes: Math.max(0, snapshotBytes - data.availableBytes),
    };
  }
  console.log(JSON.stringify(report));
}

function clearSnapshotAuthentication(db) {
  const hasTable = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?");
  const hasResets = hasTable.get('password_resets');
  const hasAdminTotp = hasTable.get('admin_totp_credentials');
  db.exec(`
    PRAGMA journal_mode = DELETE;
    PRAGMA secure_delete = ON;
    BEGIN IMMEDIATE;
    DELETE FROM sessions;
    ${hasResets ? 'DELETE FROM password_resets;' : ''}
    ${hasAdminTotp ? 'DELETE FROM admin_totp_credentials;' : ''}
    COMMIT;
  `);
}

async function exportDatabase(signal) {
  const temporary = await mkdtemp(join(tmpdir(), 'chat-backup-'));
  try {
    signal.throwIfAborted();
    const workingCopy = join(temporary, 'working.sqlite');
    const snapshot = join(temporary, filename);
    const db = new DatabaseSync(target, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      await backup(db, workingCopy);
    } finally {
      db.close();
    }
    signal.throwIfAborted();
    const copy = new DatabaseSync(workingCopy);
    try {
      clearSnapshotAuthentication(copy);
      // Build the export without free pages or an in-place rewrite of the working copy.
      copy.prepare('VACUUM INTO ?').run(snapshot);
    } finally {
      copy.close();
    }
    await pipeline(createReadStream(snapshot), process.stdout, { signal });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  signal.throwIfAborted();
}

function validateSnapshotAttachments(db, hasWithdrawals) {
  const invalid = db.prepare(`
    SELECT 1 FROM attachments a LEFT JOIN messages m ON m.id = a.message_id
    WHERE m.id IS NULL OR m.text IS NOT NULL
      OR typeof(a.size) <> 'integer' OR typeof(a.content) <> 'blob' OR a.size <> length(a.content)
      ${hasWithdrawals ? 'OR a.message_id IN (SELECT message_id FROM message_withdrawals)' : ''}
    LIMIT 1
  `).get();
  if (invalid) throw new Error('バックアップの添付と投稿の整合性を確認できませんでした。');

  const missing = db.prepare(`
    SELECT 1 FROM messages m
    WHERE m.text IS NULL AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id)
      ${hasWithdrawals ? `AND NOT EXISTS (
        SELECT 1 FROM message_withdrawals w WHERE w.message_id = m.id AND w.channel_id = m.channel_id
      )` : ''}
    LIMIT 1
  `).get();
  if (missing) throw new Error('バックアップに保存されていない添付があります。');

  for (const { name } of db.prepare('SELECT name FROM attachments').iterate()) {
    if (typeof name !== 'string' || normalizeAttachmentName(name) !== name) {
      throw new Error('バックアップの添付ファイル名が共有名の規則に一致しません。');
    }
  }
}

function validateSnapshotWithdrawals(db) {
  const inconsistent = db.prepare(`
    SELECT 1 FROM message_withdrawals w
    LEFT JOIN messages m ON m.id = w.message_id AND m.channel_id = w.channel_id
    WHERE m.id IS NULL OR m.text IS NOT NULL
    LIMIT 1
  `).get();
  if (inconsistent) throw new Error('バックアップの投稿の取り消し記録と保存内容が一致しません。');
}

function validateSnapshotMessageLinks(db, tables) {
  const hasWithdrawals = tables.has('message_withdrawals');
  if (tables.has('message_replies')) {
    const invalidReply = db.prepare(`
      SELECT 1 FROM message_replies r
      LEFT JOIN messages m ON m.id = r.message_id
      LEFT JOIN messages p ON p.id = r.parent_id AND p.channel_id = m.channel_id
      WHERE p.id IS NULL OR r.parent_id >= r.message_id
        ${hasWithdrawals ? 'OR EXISTS (SELECT 1 FROM message_withdrawals w WHERE w.message_id = r.message_id)' : ''}
      LIMIT 1
    `).get();
    if (invalidReply) throw new Error('バックアップの返信と返信先の整合性を確認できませんでした。');
  }
  if (tables.has('channel_pins')) {
    const invalidPin = db.prepare(`
      SELECT 1 FROM channel_pins p
      LEFT JOIN messages m ON m.id = p.message_id AND m.channel_id = p.channel_id
      WHERE m.id IS NULL
        ${hasWithdrawals ? 'OR EXISTS (SELECT 1 FROM message_withdrawals w WHERE w.message_id = p.message_id)' : ''}
      LIMIT 1
    `).get();
    if (invalidPin) throw new Error('バックアップの固定記録と投稿の整合性を確認できませんでした。');
  }
}

function validateSnapshotMessageActivity(db, tables) {
  if (!tables.has('message_activity') && !tables.has('message_reactions')) return;
  if (!['message_activity', 'message_reactions', 'message_withdrawals'].every(table => tables.has(table))) {
    throw new Error('バックアップに投稿の変更やリアクションを保存するテーブルがありません。');
  }
  const invalidActivity = db.prepare(`
    SELECT 1 FROM message_activity a
    LEFT JOIN messages m ON m.id = a.message_id AND m.channel_id = a.channel_id
    WHERE m.id IS NULL OR a.id < 1 OR typeof(a.edit_version) <> 'integer' OR a.edit_version < 0
      OR (a.edit_version > 0 AND m.text IS NULL)
      OR EXISTS (SELECT 1 FROM message_withdrawals w WHERE w.message_id = a.message_id)
    LIMIT 1
  `).get();
  if (invalidActivity) throw new Error('バックアップの投稿と変更状態が一致しません。');

  const invalidReaction = db.prepare(`
    SELECT 1 FROM message_reactions r
    WHERE NOT EXISTS (SELECT 1 FROM message_activity a WHERE a.message_id = r.message_id)
      OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = r.user_id AND u.status = 'approved')
      OR r.kind IS NULL OR r.kind NOT IN (SELECT value FROM json_each(?))
    LIMIT 1
  `).get(JSON.stringify(Object.keys(reactions)));
  if (invalidReaction) throw new Error('バックアップのリアクションが投稿または職員と一致しません。');
}

function validateSnapshotReadPositions(db) {
  const invalid = db.prepare(`
    SELECT 1 FROM channel_reads r
    WHERE typeof(r.read_through) <> 'integer' OR r.read_through < 0
      OR (r.read_through > 0 AND NOT EXISTS (
        SELECT 1 FROM messages m WHERE m.id = r.read_through AND m.channel_id = r.channel_id
      ))
    LIMIT 1
  `).get();
  if (invalid) throw new Error('バックアップの既読位置とチャンネル内の投稿が一致しません。');
}

function validateSnapshotReceipts(db, tables) {
  for (const table of Object.keys(receiptColumns)) {
    if (!tables.has(table)) continue;
    const malformed = db.prepare(`
      SELECT 1 FROM ${table}
      WHERE typeof(request_id) <> 'text' OR length(request_id) <> 32
        OR instr(request_id, char(0)) > 0 OR length(unhex(request_id)) IS NOT 16
        OR request_id COLLATE BINARY <> lower(request_id)
        OR typeof(fingerprint) <> 'blob' OR length(fingerprint) <> 32
      LIMIT 1
    `).get();
    if (malformed) throw new Error('バックアップの再試行記録の形式が一致しません。');
  }

  if (tables.has('submission_receipts')) {
    const invalid = db.prepare(`
      SELECT 1 FROM submission_receipts r
      WHERE NOT EXISTS (SELECT 1 FROM messages m
        WHERE m.id = r.message_id AND m.channel_id = r.channel_id AND m.author_id = r.author_id)
      LIMIT 1
    `).get();
    if (invalid) throw new Error('バックアップの送信記録と投稿が一致しません。');
  }
  if (tables.has('channel_creation_receipts')) {
    const invalid = db.prepare(`
      SELECT 1 FROM channel_creation_receipts r
      WHERE NOT EXISTS (SELECT 1 FROM channels c WHERE c.id = r.channel_id AND c.created_by = r.creator_id)
      LIMIT 1
    `).get();
    if (invalid) throw new Error('バックアップの作成記録とチャンネルが一致しません。');
  }
}

function validateSnapshotAccounts(db, tables) {
  const hasSuspensions = tables.has('user_suspensions');
  const hasEvents = tables.has('account_events');
  if (hasSuspensions) {
    const invalid = db.prepare(`
      SELECT 1 FROM user_suspensions s
      WHERE NOT EXISTS (SELECT 1 FROM users u
        WHERE u.id = s.user_id AND u.role = 'member' AND u.status = 'approved')
      LIMIT 1
    `).get();
    if (invalid) throw new Error('バックアップの利用停止記録が承認済みの職員と一致しません。');
  }
  if (!hasEvents) return;
  if (!hasSuspensions) throw new Error('バックアップに利用停止状態を保存するテーブルがありません。');

  const reviewMismatch = db.prepare(`
    WITH latest AS (
      SELECT max(id) AS id FROM account_events WHERE action IN ('approve', 'reject') GROUP BY target_id
    )
    SELECT 1 FROM latest JOIN account_events e USING (id)
    WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = e.target_id
      AND u.status = CASE e.action WHEN 'approve' THEN 'approved' ELSE 'rejected' END)
    LIMIT 1
  `).get();
  if (reviewMismatch) throw new Error('バックアップの承認状態と操作履歴が一致しません。');

  // Accounts already suspended before the audit log was added may have no suspension event.
  const suspensionMismatch = db.prepare(`
    WITH latest AS (
      SELECT max(id) AS id FROM account_events WHERE action IN ('suspend', 'resume') GROUP BY target_id
    )
    SELECT 1 FROM latest JOIN account_events e USING (id)
    WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = e.target_id AND u.role = 'member' AND u.status = 'approved')
      OR (e.action = 'suspend') <> EXISTS (SELECT 1 FROM user_suspensions s WHERE s.user_id = e.target_id)
    LIMIT 1
  `).get();
  if (suspensionMismatch) throw new Error('バックアップの利用停止状態と操作履歴が一致しません。');
}

function validateSnapshotChannelAccess(db, tables) {
  const hasManagers = tables.has('channel_managers');
  const hasAccessEvents = tables.has('channel_access_events');
  const invalidMember = db.prepare(`
    SELECT 1 FROM memberships m
    WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = m.user_id AND u.status = 'approved')
    LIMIT 1
  `).get();
  if (invalidMember) throw new Error('バックアップのチャンネル参加者に承認済みの職員と一致しない記録があります。');

  if (hasAccessEvents && !hasManagers) throw new Error('バックアップにチャンネル管理者の記録がありません。');
  // Before management transfers were introduced, the creator was assigned on first startup.
  const missingManager = db.prepare(`
    SELECT 1 FROM channels c
    ${hasManagers ? 'LEFT JOIN channel_managers cm ON cm.channel_id = c.id' : ''}
    LEFT JOIN memberships m ON m.channel_id = c.id AND m.user_id = ${hasManagers ? 'cm.user_id' : 'c.created_by'}
    GROUP BY c.id HAVING count(m.user_id) <> 1
    LIMIT 1
  `).get();
  if (missingManager) throw new Error('バックアップでチャンネルの管理者を確認できませんでした。');
  if (!hasAccessEvents) return;

  const managerMismatch = db.prepare(`
    SELECT 1 FROM channel_managers cm
    WHERE cm.user_id <> (
      SELECT e.target_id FROM channel_access_events e
      WHERE e.channel_id = cm.channel_id AND e.action IN ('create', 'transfer')
      ORDER BY e.sequence DESC LIMIT 1
    )
    LIMIT 1
  `).get();
  if (managerMismatch) throw new Error('バックアップのチャンネル管理者と引き継ぎの記録が一致しません。');

  const memberMismatch = db.prepare(`
    WITH latest AS (
      SELECT channel_id, target_id, max(sequence) AS sequence FROM channel_access_events
      WHERE action IN ('create', 'invite', 'leave', 'remove')
      GROUP BY channel_id, target_id
    )
    SELECT 1 FROM latest JOIN channel_access_events e USING (channel_id, sequence)
    WHERE (e.action IN ('create', 'invite')) <> EXISTS (
      SELECT 1 FROM memberships m WHERE m.channel_id = e.channel_id AND m.user_id = e.target_id
    )
    LIMIT 1
  `).get();
  if (memberMismatch) throw new Error('バックアップのチャンネル参加状態と操作履歴が一致しません。');
}

function validateSnapshot(db, fileSize) {
  db.exec('PRAGMA trusted_schema = OFF');
  const { page_count: pages } = db.prepare('PRAGMA page_count').get();
  const { page_size: pageSize } = db.prepare('PRAGMA page_size').get();
  if (fileSize !== pages * pageSize) {
    throw new Error(snapshotSizeMismatch);
  }
  const integrity = db.prepare('PRAGMA integrity_check(1)').get();
  if (integrity?.integrity_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get()) {
    throw new Error('SQLite の整合性を確認できませんでした。');
  }
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(table => table.name));
  const columnsFor = db.prepare('SELECT name FROM pragma_table_xinfo(?) WHERE hidden = 0');
  const columns = { ...requiredColumns };
  if (tables.has('user_application_names')) columns.user_application_names = ['user_id', 'full_name'];
  if (tables.has('user_suspensions')) columns.user_suspensions = ['user_id'];
  if (tables.has('account_events')) columns.account_events = ['id', 'actor_id', 'target_id', 'action', 'created_at'];
  if (tables.has('password_resets')) columns.password_resets = ['user_id', 'token_hash', 'expires_at'];
  if (tables.has('admin_totp_credentials')) columns.admin_totp_credentials = ['user_id', 'secret', 'last_step'];
  if (tables.has('message_withdrawals')) columns.message_withdrawals = ['id', 'channel_id', 'message_id'];
  if (tables.has('message_activity')) columns.message_activity = ['id', 'channel_id', 'message_id', 'edit_version'];
  if (tables.has('message_reactions')) columns.message_reactions = ['message_id', 'user_id', 'kind'];
  if (tables.has('message_replies')) columns.message_replies = ['message_id', 'parent_id'];
  if (tables.has('channel_pins')) columns.channel_pins = ['channel_id', 'message_id'];
  if (tables.has('channel_reads')) columns.channel_reads = ['channel_id', 'user_id', 'read_through'];
  if (tables.has('channel_managers')) columns.channel_managers = ['channel_id', 'user_id'];
  if (tables.has('channel_join_reception')) columns.channel_join_reception = ['channel_id'];
  if (tables.has('channel_join_requests')) columns.channel_join_requests = ['id', 'channel_id', 'user_id'];
  if (tables.has('channel_access_events')) {
    columns.channel_access_events = ['channel_id', 'sequence', 'actor_id', 'target_id', 'action', 'created_at'];
  }
  for (const [table, required] of Object.entries(receiptColumns)) {
    if (tables.has(table)) columns[table] = required;
  }
  for (const [table, required] of Object.entries(columns)) {
    const actual = new Set(columnsFor.all(table).map(column => column.name));
    if (!tables.has(table) || !required.every(column => actual.has(column))) {
      throw new Error('院内チャットのバックアップ形式と一致しません。');
    }
  }
  if (!db.prepare("SELECT 1 FROM users WHERE role = 'admin' AND status = 'approved' LIMIT 1").get()) {
    throw new Error('バックアップに承認済みの管理者が見つかりません。');
  }
  validateSnapshotAccounts(db, tables);
  const hasWithdrawals = tables.has('message_withdrawals');
  if (hasWithdrawals) validateSnapshotWithdrawals(db);
  validateSnapshotAttachments(db, hasWithdrawals);
  validateSnapshotMessageLinks(db, tables);
  validateSnapshotMessageActivity(db, tables);
  if (tables.has('channel_reads')) validateSnapshotReadPositions(db);
  validateSnapshotReceipts(db, tables);
  validateSnapshotChannelAccess(db, tables);
  return tables;
}

function snapshotSizeFromHeader(header) {
  // SQLite uses this page count only when it is nonzero and the change counters match.
  const pages = header.readUInt32BE(28);
  if (pages === 0 || header.readUInt32BE(24) !== header.readUInt32BE(92)) return null;
  const encodedPageSize = header.readUInt16BE(16);
  const pageSize = encodedPageSize === 1 ? 65536 : encodedPageSize;
  if (pageSize < 512 || (pageSize & (pageSize - 1)) !== 0) return null;
  return pages * pageSize;
}

async function* checkSnapshotHeader(input, hash, reportedSize) {
  const header = Buffer.alloc(sqliteHeaderBytes);
  const sizeMismatch = reportedSize === undefined ? snapshotSizeMismatch : reportSizeMismatch;
  let received = 0;
  let expectedSize = reportedSize ?? null;
  for await (const chunk of input) {
    const next = received + chunk.length;
    if (received < sqliteSignature.length) {
      const end = Math.min(next, sqliteSignature.length);
      if (!chunk.subarray(0, end - received).equals(sqliteSignature.subarray(received, end))) {
        throw new Error('SQLite バックアップのファイル形式と一致しません。');
      }
    }
    if (received < header.length) {
      chunk.copy(header, received, 0, Math.min(chunk.length, header.length - received));
      if (next >= header.length) {
        const headerSize = snapshotSizeFromHeader(header);
        if (headerSize !== null && reportedSize !== undefined && headerSize !== reportedSize) {
          throw new Error(reportSizeMismatch);
        }
        expectedSize ??= headerSize;
      }
    }
    if (expectedSize !== null && next > expectedSize) throw new Error(sizeMismatch);
    received = next;
    hash?.update(chunk);
    yield chunk;
  }
  if (received < header.length) {
    throw new Error('SQLite バックアップの先頭が途中で切れています。');
  }
  if (expectedSize !== null && received !== expectedSize) {
    throw new Error(sizeMismatch);
  }
}

async function withInputSnapshot(input, prefix, { captureSha256, expectedSha256, reportedSize, signal }, action) {
  signal.throwIfAborted();
  const temporary = await mkdtemp(prefix);
  try {
    const snapshot = join(temporary, filename);
    const hash = captureSha256 || expectedSha256 ? createHash('sha256') : null;
    await pipeline(input, chunks => checkSnapshotHeader(chunks, hash, reportedSize),
      createWriteStream(snapshot, { flags: 'wx', mode: 0o600 }), { signal });
    const sha256 = hash?.digest('hex');
    if (expectedSha256 && sha256 !== expectedSha256) {
      throw new Error('SQLite バックアップの SHA-256 が指定した値と一致しません。');
    }
    const { size } = await stat(snapshot);
    signal.throwIfAborted();
    return await action(snapshot, size, sha256);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

function snapshotCounts(db, tables) {
  const count = table => db.prepare(`SELECT count(*) AS count FROM ${table}`).get().count;
  return {
    users: count('users'),
    channels: count('channels'),
    messages: count('messages'),
    attachments: count('attachments'),
    sessions: count('sessions'),
    passwordResets: tables.has('password_resets') ? count('password_resets') : 0,
  };
}

async function verifyDatabase(input, expected, captureSha256) {
  const report = await withInputSnapshot(input, join(tmpdir(), 'chat-verify-'), { ...expected, captureSha256 }, (snapshot, size, sha256) => {
    const db = new DatabaseSync(snapshot, { readOnly: true });
    try {
      const tables = validateSnapshot(db, size);
      return { valid: true, ...snapshotCounts(db, tables), ...(sha256 && { sha256, bytes: size }) };
    } finally {
      db.close();
    }
  });
  expected.signal.throwIfAborted();
  console.log(JSON.stringify(report));
}

async function syncPath(path) {
  const file = await open(path, 'r');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

function parseBackupReport(json) {
  let report;
  try {
    report = JSON.parse(json);
  } catch (error) {
    throw new Error('バックアップの検証レポートを読み込めません。', { cause: error });
  }
  if (report?.valid !== true || typeof report.sha256 !== 'string' || !sha256Pattern.test(report.sha256)) {
    throw new Error('バックアップの検証レポートに有効な SHA-256 がありません。');
  }
  const reportedSize = report.bytes;
  if (reportedSize !== undefined && (!Number.isSafeInteger(reportedSize) || reportedSize < sqliteHeaderBytes)) {
    throw new Error('バックアップの検証レポートに有効なバイト数がありません。');
  }
  return { expectedSha256: report.sha256.toLowerCase(), reportedSize };
}

async function readBackupReport(file, signal) {
  const json = await readFile(file, { encoding: 'utf8', signal }).catch(error => {
    signal.throwIfAborted();
    throw new Error('バックアップの検証レポートを読み込めません。', { cause: error });
  });
  return parseBackupReport(json);
}

async function withExpectedBackupReport(file, signal, action) {
  if (file !== '-') {
    const expected = file === undefined ? {} : await readBackupReport(file, signal);
    signal.throwIfAborted();
    return action(process.stdin, { ...expected, signal });
  }

  const input = addAbortSignal(signal, process.stdin)[Symbol.asyncIterator]();
  const header = Buffer.alloc(maxPipedReportBytes);
  let length = 0;
  try {
    while (true) {
      const { done, value: chunk } = await input.next();
      if (done) throw new Error('バックアップの検証レポートの行が途中で切れています。');
      const newline = chunk.indexOf(10);
      const end = newline < 0 ? chunk.length : newline;
      if (length + end > header.length) {
        throw new Error(`標準入力の検証レポートは ${header.length} バイト以内の1行で指定してください。`);
      }
      chunk.copy(header, length, 0, end);
      length += end;
      if (newline < 0) continue;
      const expected = parseBackupReport(header.toString('utf8', 0, length));
      async function* snapshotInput() {
        // The chunk containing the newline can also contain the first SQLite bytes.
        if (newline + 1 < chunk.length) yield chunk.subarray(newline + 1);
        yield* input;
      }
      return await action(snapshotInput(), { ...expected, signal });
    }
  } finally {
    await input.return();
  }
}

async function restoreDatabase(input, expected, reportCounts) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const entries = await readdir(directory);
  if (databaseFiles.some(file => entries.includes(file))) {
    throw new Error('保存先に SQLite データがあります。空のボリュームを指定してください。');
  }

  const counts = await withInputSnapshot(input, join(directory, '.chat-restore-'), expected, async (snapshot, size) => {
    const db = new DatabaseSync(snapshot);
    let restoredCounts;
    try {
      const tables = validateSnapshot(db, size);
      clearSnapshotAuthentication(db);
      if (reportCounts) restoredCounts = snapshotCounts(db, tables);
    } finally {
      db.close();
    }
    await syncPath(snapshot);
    expected.signal.throwIfAborted();
    // Install the complete snapshot atomically, with no replacement of an existing database.
    try {
      await link(snapshot, target);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      throw new Error('保存先に SQLite データがあります。空のボリュームを指定してください。');
    }
    return restoredCounts;
  });
  try {
    await syncPath(directory);
  } catch (error) {
    throw new Error(`復元したデータを配置しましたが、保存先の更新を確定できませんでした。${error.message}`, { cause: error });
  }
  const { expectedSha256 } = expected;
  if (reportCounts) console.log(JSON.stringify({ restored: true, ...counts, ...(expectedSha256 && { sha256: expectedSha256 }) }));
}

async function recoverAdmin(id) {
  const userId = normalizeId(id);
  if (!userId) throw new Error('既存の管理者 ID を指定してください。');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 256) throw new Error('パスワードは UTF-8 で256バイト以内です。');
    chunks.push(chunk);
  }
  // Preserve a leading U+FEFF as part of the password.
  const password = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
  if (!validPassword(password)) throw new Error('パスワードは12文字以上です。');

  await access(target);
  const store = await openStore(directory);
  try {
    const result = await store.recoverAdminPassword(userId, password);
    if (result === 'target') throw new Error('承認済みの管理者が見つかりません。');
    if (result === 'same') throw new Error('現在とは異なるパスワードを指定してください。');
    if (result === 'conflict') throw new Error('パスワードは別の操作で更新されました。');
    console.log('管理者のパスワードを復旧し、既存のログインを無効にしました。');
  } finally {
    store.close();
  }
}

async function setupAdminTotp(args) {
  const { values, positionals } = parseArgs({ args, options: { replace: { type: 'boolean' } }, allowPositionals: true });
  const id = normalizeId(positionals[0]);
  if (positionals.length !== 1 || !id) throw new Error(`使用方法: ${setupTotpUsage}`);

  await access(target);
  const store = await openStore(directory);
  try {
    const result = store.setupAdminTotp(id, values.replace ?? false);
    if (result.error === 'target') throw new Error('承認済みの管理者が見つかりません。');
    if (result.error === 'exists') throw new Error('登録済みです。認証器を交換する場合は --replace を指定してください。');
    console.log(result.secret);
  } finally {
    store.close();
  }
}

const command = process.argv[2];
const controller = new AbortController();
const cancelable = command === 'backup' || command === 'verify' || command === 'restore';
let interruption;
const requestInterrupt = signal => {
  interruption ??= signal;
  controller.abort();
};
if (cancelable) {
  process.on('SIGINT', requestInterrupt);
  process.on('SIGTERM', requestInterrupt);
}
try {
  switch (command) {
    case 'storage': {
      let options;
      try {
        ({ values: options } = parseArgs({
          args: process.argv.slice(3),
          options: { 'snapshot-bytes': { type: 'string' } },
        }));
      } catch {
        throw new Error(`使用方法: ${storageUsage}`);
      }
      const input = options['snapshot-bytes']?.trim();
      const snapshotBytes = input === undefined ? undefined : Number(input);
      if (input !== undefined && (!/^\d+$/.test(input) || !Number.isSafeInteger(snapshotBytes) || snapshotBytes < 1)) {
        throw new Error('バックアップのバイト数は正の整数で指定してください。');
      }
      await storageReport(snapshotBytes);
      break;
    }
    case 'backup':
      await exportDatabase(controller.signal);
      break;
    case 'verify': {
      let options;
      try {
        ({ values: options } = parseArgs({
          args: process.argv.slice(3),
          options: { sha256: { type: 'boolean' }, 'expect-report': { type: 'string' } },
        }));
      } catch {
        throw new Error(`使用方法: ${verifyUsage}`);
      }
      await withExpectedBackupReport(options['expect-report'], controller.signal,
        (input, expected) => verifyDatabase(input, expected, options.sha256));
      break;
    }
    case 'restore': {
      let options;
      try {
        ({ values: options } = parseArgs({
          args: process.argv.slice(3),
          options: {
            report: { type: 'boolean' },
            'expect-sha256': { type: 'string' },
            'expect-report': { type: 'string' },
          },
        }));
      } catch {
        throw new Error(`使用方法: ${restoreUsage}`);
      }
      const sha256 = options['expect-sha256'];
      const reportFile = options['expect-report'];
      if (sha256 !== undefined && reportFile !== undefined) {
        throw new Error('--expect-sha256 と --expect-report はどちらか一方を指定してください。');
      }
      if (sha256 !== undefined && !sha256Pattern.test(sha256)) {
        throw new Error('SHA-256 は64桁の16進数で指定してください。');
      }
      const expectedSha256 = sha256?.toLowerCase();
      await withExpectedBackupReport(reportFile, controller.signal,
        (input, expected) => restoreDatabase(input, { expectedSha256, ...expected }, options.report));
      break;
    }
    case 'recover-admin':
      await recoverAdmin(process.argv[3]);
      break;
    case 'setup-admin-totp':
      await setupAdminTotp(process.argv.slice(3));
      break;
    default:
      throw new Error(`${storageUsage} | backup | ${verifyUsage} | ${restoreUsage} | recover-admin <id> | ${setupTotpUsage}`);
  }
} catch (error) {
  if (controller.signal.aborted && error.name === 'AbortError') {
    const message = 'バックアップの処理を中断しました。';
    process.exitCode = interruption === 'SIGINT' ? 130 : 143;
    if (command === 'backup') {
      // Cleanup has finished. A pending stdout write may still be waiting for the reader.
      await new Promise(resolve => process.stderr.write(message + '\n', resolve));
      process.exit();
    }
    console.error(message);
  } else {
    const capacityExceeded = error.code === 'ENOSPC' || error.code === 'EDQUOT' || isStorageFull(error);
    console.error((capacityExceeded && capacityMessages[command]) || error.message);
    process.exitCode = 1;
  }
} finally {
  if (cancelable) {
    process.off('SIGINT', requestInterrupt);
    process.off('SIGTERM', requestInterrupt);
  }
}
