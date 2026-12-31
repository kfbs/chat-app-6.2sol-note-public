import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { generateAdminTotpSecret, matchAdminTotpStep } from './admin-totp.js';
import { reactions } from './public/reactions.js';

const derivePassword = promisify(scrypt);
const hour = 60 * 60 * 1000;
const sessionLifetime = 12 * hour;
const passwordResetLifetime = 30 * 60 * 1000;
const searchPageSize = 25;
const searchWindowSize = 4000;
const surroundingMessages = 15;
const sqliteFull = 13;
const reactionKinds = Object.keys(reactions).map(kind => `'${kind}'`).join(', ');

function digest(value) {
  return createHash('sha256').update(value).digest();
}

async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await derivePassword(password, salt, 64);
  return { salt, hash };
}

export function validPassword(password) {
  return typeof password === 'string' && [...password].length >= 12 && Buffer.byteLength(password) <= 256;
}

export function normalizeId(value) {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return /^[a-z0-9][a-z0-9._-]{2,31}$/.test(id) ? id : null;
}

export function isStorageFull(error) {
  return error?.code === 'ERR_SQLITE_ERROR' && error.errcode === sqliteFull;
}

export async function openStore(directory, adminId, adminPassword) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, 'chat.sqlite'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      salt BLOB NOT NULL,
      password_hash BLOB NOT NULL,
      role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS users_pending_order ON users(created_at, id) WHERE status = 'pending';

    CREATE TABLE IF NOT EXISTS user_application_names (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      full_name TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS user_suspensions (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE
    ) STRICT;

    CREATE VIEW IF NOT EXISTS active_users AS
      SELECT id, role FROM users u
      WHERE u.status = 'approved'
        AND NOT EXISTS (SELECT 1 FROM user_suspensions WHERE user_id = u.id);

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash BLOB PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

    CREATE TABLE IF NOT EXISTS admin_totp_credentials (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      secret TEXT NOT NULL,
      last_step INTEGER NOT NULL DEFAULT -1 CHECK (last_step >= -1)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS password_resets (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      token_hash BLOB NOT NULL,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS password_resets_expiry ON password_resets(expires_at);

    CREATE TABLE IF NOT EXISTS account_events (
      id INTEGER PRIMARY KEY,
      actor_id TEXT REFERENCES users(id),
      target_id TEXT NOT NULL REFERENCES users(id),
      action TEXT NOT NULL CHECK (action IN ('approve', 'reject', 'suspend', 'resume', 'issue_reset', 'reset_password', 'change_password', 'recover_admin')),
      created_at INTEGER NOT NULL,
      CHECK ((action = 'recover_admin') = (actor_id IS NULL))
    ) STRICT;

    CREATE TABLE IF NOT EXISTS channels (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS channel_creation_receipts (
      creator_id TEXT NOT NULL REFERENCES users(id),
      request_id TEXT NOT NULL,
      fingerprint BLOB NOT NULL,
      channel_id INTEGER NOT NULL UNIQUE REFERENCES channels(id) ON DELETE CASCADE,
      PRIMARY KEY (creator_id, request_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS channel_invitation_receipts (
      channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL REFERENCES users(id),
      request_id TEXT NOT NULL,
      fingerprint BLOB NOT NULL,
      PRIMARY KEY (channel_id, actor_id, request_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS memberships (
      channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id),
      PRIMARY KEY (channel_id, user_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS memberships_user ON memberships(user_id, channel_id);

    CREATE TABLE IF NOT EXISTS channel_join_reception (
      channel_id INTEGER PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE
    ) STRICT;

    CREATE TABLE IF NOT EXISTS channel_join_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE (channel_id, user_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS channel_join_request_order ON channel_join_requests(channel_id, id);

    CREATE TRIGGER IF NOT EXISTS clear_join_request_on_membership
      AFTER INSERT ON memberships
      BEGIN
        DELETE FROM channel_join_requests WHERE channel_id = NEW.channel_id AND user_id = NEW.user_id;
      END;

    CREATE TABLE IF NOT EXISTS channel_managers (
      channel_id INTEGER PRIMARY KEY,
      user_id TEXT NOT NULL,
      FOREIGN KEY (channel_id, user_id) REFERENCES memberships(channel_id, user_id) ON DELETE CASCADE
    ) STRICT;

    INSERT OR IGNORE INTO channel_managers (channel_id, user_id)
      SELECT c.id, c.created_by FROM channels c
      JOIN memberships m ON m.channel_id = c.id AND m.user_id = c.created_by
      WHERE NOT EXISTS (SELECT 1 FROM channel_managers cm WHERE cm.channel_id = c.id);

    CREATE TABLE IF NOT EXISTS channel_access_events (
      channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      sequence INTEGER NOT NULL,
      actor_id TEXT NOT NULL REFERENCES users(id),
      target_id TEXT NOT NULL REFERENCES users(id),
      action TEXT NOT NULL CHECK (action IN ('create', 'invite', 'leave', 'remove', 'transfer')),
      created_at INTEGER NOT NULL,
      PRIMARY KEY (channel_id, sequence)
    ) STRICT, WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY,
      channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id),
      text TEXT,
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS messages_last_activity ON messages(channel_id, created_at);
    CREATE INDEX IF NOT EXISTS messages_author_activity ON messages(channel_id, author_id, created_at);
    CREATE INDEX IF NOT EXISTS messages_with_attachments ON messages(channel_id, id) WHERE text IS NULL;
    CREATE INDEX IF NOT EXISTS messages_with_attachments_by_date ON messages(channel_id, created_at) WHERE text IS NULL;
    CREATE INDEX IF NOT EXISTS messages_with_attachments_by_author ON messages(channel_id, author_id, created_at) WHERE text IS NULL;

    CREATE TABLE IF NOT EXISTS message_withdrawals (
      id INTEGER PRIMARY KEY,
      channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      message_id INTEGER NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX IF NOT EXISTS message_withdrawals_channel ON message_withdrawals(channel_id, id);

    CREATE TABLE IF NOT EXISTS message_activity (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      message_id INTEGER NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
      edit_version INTEGER NOT NULL CHECK (edit_version >= 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS message_activity_channel ON message_activity(channel_id, id);

    CREATE TABLE IF NOT EXISTS message_reactions (
      message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id),
      kind TEXT NOT NULL CHECK (kind IN (${reactionKinds})),
      PRIMARY KEY (message_id, kind, user_id)
    ) STRICT, WITHOUT ROWID;

    CREATE TRIGGER IF NOT EXISTS clear_withdrawn_message_activity AFTER INSERT ON message_withdrawals
    BEGIN
      DELETE FROM message_reactions WHERE message_id = new.message_id;
      DELETE FROM message_activity WHERE message_id = new.message_id;
    END;

    CREATE TABLE IF NOT EXISTS message_replies (
      message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      parent_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      CHECK (parent_id < message_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS channel_pins (
      channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      PRIMARY KEY (channel_id, message_id)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS channel_reads (
      channel_id INTEGER NOT NULL,
      user_id TEXT NOT NULL,
      read_through INTEGER NOT NULL CHECK (read_through >= 0),
      PRIMARY KEY (channel_id, user_id),
      FOREIGN KEY (channel_id, user_id) REFERENCES memberships(channel_id, user_id) ON DELETE CASCADE
    ) STRICT;

    INSERT OR IGNORE INTO channel_reads (channel_id, user_id, read_through)
      SELECT m.channel_id, m.user_id, coalesce((SELECT max(id) FROM messages WHERE channel_id = m.channel_id), 0)
      FROM memberships m WHERE NOT EXISTS (
        SELECT 1 FROM channel_reads r WHERE r.channel_id = m.channel_id AND r.user_id = m.user_id
      );

    CREATE TABLE IF NOT EXISTS attachments (
      message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      size INTEGER NOT NULL,
      content BLOB NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS submission_receipts (
      channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id),
      request_id TEXT NOT NULL,
      fingerprint BLOB NOT NULL,
      message_id INTEGER NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
      PRIMARY KEY (channel_id, author_id, request_id)
    ) STRICT;
  `);

  transaction(() => {
    const hasTotpFlag = db.prepare("SELECT 1 FROM pragma_table_info('sessions') WHERE name = 'admin_totp_verified'");
    if (hasTotpFlag.get()) return;
    db.exec(`
      ALTER TABLE sessions ADD COLUMN admin_totp_verified INTEGER NOT NULL DEFAULT 0 CHECK (admin_totp_verified IN (0, 1));
      DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE role = 'admin');
    `);
  });

  try {
    transaction(() => db.exec(`
      DROP INDEX IF EXISTS messages_history;
      CREATE INDEX IF NOT EXISTS messages_history_with_author ON messages(channel_id, id, author_id);
    `));
  } catch (error) {
    if (!isStorageFull(error)
      || !db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'index' AND name = 'messages_history'").get()) {
      db.close();
      throw error;
    }
    try {
      // Reclaim the space written to the WAL by the rolled-back index build.
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch (checkpointError) {
      if (!isStorageFull(checkpointError)) {
        db.close();
        throw checkpointError;
      }
    }
    console.warn('保存容量が不足したため、既存の履歴用索引で起動します。次回起動時に更新を再試行します。');
  }

  const approvedAdmin = db.prepare("SELECT 1 FROM users WHERE role = 'admin' AND status = 'approved' LIMIT 1");
  if (!approvedAdmin.get()) {
    if (!normalizeId(adminId) || !validPassword(adminPassword)) {
      db.close();
      throw new Error('初回起動には、有効な CHAT_ADMIN_ID と12文字以上の CHAT_ADMIN_PASSWORD が必要です。');
    }
    const { hash, salt } = await hashPassword(adminPassword);
    db.prepare(`
      INSERT INTO users (id, salt, password_hash, created_at, role, status)
      SELECT ?, ?, ?, ?, 'admin', 'approved'
      WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin' AND status = 'approved')
    `).run(normalizeId(adminId), salt, hash, Date.now());
  }

  const dummySalt = randomBytes(16);
  const dummyHash = randomBytes(64);
  const getCredentials = db.prepare('SELECT salt, password_hash FROM users WHERE id = ?');
  const credentialsStillCurrent = db.prepare('SELECT 1 FROM users WHERE id = ? AND salt = ?');
  const updateCredentials = db.prepare('UPDATE users SET salt = ?, password_hash = ? WHERE id = ?');
  const getLoginState = db.prepare(`
    SELECT u.id, u.role,
      CASE WHEN u.status = 'approved' AND a.id IS NULL THEN 'suspended' ELSE u.status END AS status
    FROM users u LEFT JOIN active_users a ON a.id = u.id
    WHERE u.id = ?
  `);
  const insertSession = db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, admin_totp_verified) VALUES (?, ?, ?, ?)');
  const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  const getSession = db.prepare(`
    SELECT u.id, u.role, s.expires_at AS expiresAt FROM sessions s JOIN active_users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND (u.role <> 'admin' OR s.admin_totp_verified = 1)
  `);
  const sessionOverview = db.prepare(`
    SELECT current.expires_at AS expiresAt, (
      SELECT count(*) FROM sessions other
      WHERE other.user_id = current.user_id AND other.expires_at > ? AND other.token_hash <> current.token_hash
    ) AS otherCount
    FROM sessions current WHERE current.token_hash = ? AND current.expires_at > ?
  `);
  const removeOtherSessions = db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ? AND expires_at > ?');
  const removeUserSessions = db.prepare('DELETE FROM sessions WHERE user_id = ?');
  const getAdminTotp = db.prepare('SELECT secret, last_step FROM admin_totp_credentials WHERE user_id = ?');
  const useAdminTotpStep = db.prepare('UPDATE admin_totp_credentials SET last_step = ? WHERE user_id = ?');
  const saveAdminTotp = db.prepare(`
    INSERT INTO admin_totp_credentials (user_id, secret) VALUES (?, ?)
    ON CONFLICT (user_id) DO UPDATE SET secret = excluded.secret, last_step = excluded.last_step
    WHERE ? = 1
  `);
  const removePasswordReset = db.prepare('DELETE FROM password_resets WHERE user_id = ?');
  const getResettableUser = db.prepare("SELECT 1 FROM active_users WHERE id = ? AND role = 'member'");
  const savePasswordReset = db.prepare(`
    INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, ?)
    ON CONFLICT (user_id) DO UPDATE SET token_hash = excluded.token_hash, expires_at = excluded.expires_at
  `);
  const getPasswordReset = db.prepare(`
    SELECT 1 FROM password_resets r JOIN active_users u ON u.id = r.user_id
    WHERE r.user_id = ? AND r.token_hash = ? AND r.expires_at > ? AND u.role = 'member'
  `);
  const insertAccountEvent = db.prepare('INSERT INTO account_events (actor_id, target_id, action, created_at) VALUES (?, ?, ?, ?)');
  const accountHistory = db.prepare(`
    SELECT id, actor_id AS actor, target_id AS target, action, created_at AS createdAt
    FROM account_events WHERE id < ? ORDER BY id DESC LIMIT 51
  `);
  const getMember = db.prepare('SELECT 1 FROM memberships WHERE channel_id = ? AND user_id = ?');
  const createChannel = db.prepare('INSERT INTO channels (title, created_by, created_at) VALUES (?, ?, ?)');
  const getChannelTitle = db.prepare('SELECT title FROM channels WHERE id = ?');
  const openJoinReception = db.prepare('INSERT OR IGNORE INTO channel_join_reception (channel_id) VALUES (?)');
  const closeJoinReception = db.prepare('DELETE FROM channel_join_reception WHERE channel_id = ?');
  const getJoinReception = db.prepare('SELECT 1 FROM channel_join_reception WHERE channel_id = ?');
  const discoverChannels = db.prepare(`
    SELECT c.id, c.title, r.id IS NOT NULL AS requested
    FROM channel_join_reception o JOIN channels c ON c.id = o.channel_id
    LEFT JOIN memberships m ON m.channel_id = c.id AND m.user_id = :actor
    LEFT JOIN channel_join_requests r ON r.channel_id = c.id AND r.user_id = :actor
    WHERE c.id > :after AND m.user_id IS NULL
    ORDER BY c.id LIMIT 51
  `);
  const saveJoinRequest = db.prepare(`
    INSERT INTO channel_join_requests (channel_id, user_id) VALUES (?, ?)
    ON CONFLICT (channel_id, user_id) DO NOTHING
  `);
  const listJoinRequests = db.prepare(`
    SELECT r.id, r.user_id AS userId, a.id IS NOT NULL AS available
    FROM channel_join_requests r LEFT JOIN active_users a ON a.id = r.user_id
    WHERE r.channel_id = ? AND r.id > ?
    ORDER BY r.id LIMIT 51
  `);
  const getJoinRequest = db.prepare('SELECT user_id AS userId FROM channel_join_requests WHERE channel_id = ? AND id = ?');
  const discardJoinRequest = db.prepare('DELETE FROM channel_join_requests WHERE channel_id = ? AND id = ?');
  const adminChannelPage = db.prepare(`
    SELECT id, title FROM channels WHERE id > ? AND instr(title, ?) > 0 ORDER BY id LIMIT 51
  `);
  const changeChannelTitle = db.prepare('UPDATE channels SET title = ? WHERE id = ?');
  const findChannelReceipt = db.prepare(`
    SELECT channel_id AS channelId, fingerprint FROM channel_creation_receipts WHERE creator_id = ? AND request_id = ?
  `);
  const saveChannelReceipt = db.prepare(`
    INSERT INTO channel_creation_receipts (creator_id, request_id, fingerprint, channel_id) VALUES (?, ?, ?, ?)
  `);
  const findInvitationReceipt = db.prepare(`
    SELECT fingerprint FROM channel_invitation_receipts WHERE channel_id = ? AND actor_id = ? AND request_id = ?
  `);
  const saveInvitationReceipt = db.prepare(`
    INSERT INTO channel_invitation_receipts (channel_id, actor_id, request_id, fingerprint) VALUES (?, ?, ?, ?)
  `);
  const countChannelMembers = db.prepare('SELECT count(*) AS count FROM memberships WHERE channel_id = ?');
  const listChannels = db.prepare(`
    SELECT c.id, c.title, c.created_at AS createdAt,
      (SELECT count(*) FROM memberships WHERE channel_id = c.id) AS memberCount,
      EXISTS (SELECT 1 FROM channel_managers cm WHERE cm.channel_id = c.id AND cm.user_id = m.user_id) AS canManage,
      EXISTS (SELECT 1 FROM messages WHERE channel_id = c.id AND id > coalesce(r.read_through, 0)
        AND author_id <> m.user_id
        AND NOT EXISTS (SELECT 1 FROM message_withdrawals w WHERE w.message_id = messages.id)) AS unread
    FROM memberships m JOIN channels c ON c.id = m.channel_id
    LEFT JOIN channel_reads r ON r.channel_id = m.channel_id AND r.user_id = m.user_id
    WHERE m.user_id = ?
    ORDER BY coalesce((SELECT max(created_at) FROM messages WHERE channel_id = c.id), c.created_at) DESC, c.id DESC
  `);
  const addMember = db.prepare('INSERT OR IGNORE INTO memberships (channel_id, user_id) VALUES (?, ?)');
  const deleteMember = db.prepare('DELETE FROM memberships WHERE channel_id = ? AND user_id = ?');
  const getManager = db.prepare('SELECT user_id AS id FROM channel_managers WHERE channel_id = ?');
  const addManager = db.prepare('INSERT INTO channel_managers (channel_id, user_id) VALUES (?, ?)');
  const changeManager = db.prepare('UPDATE channel_managers SET user_id = ? WHERE channel_id = ?');
  const insertChannelAccessEvent = db.prepare(`
    INSERT INTO channel_access_events (channel_id, sequence, actor_id, target_id, action, created_at)
    VALUES (?, (SELECT coalesce(max(sequence), 0) + 1 FROM channel_access_events WHERE channel_id = ?), ?, ?, ?, ?)
  `);
  const channelAccessHistory = db.prepare(`
    SELECT sequence AS id, actor_id AS actor, target_id AS target, action, created_at AS createdAt
    FROM channel_access_events WHERE channel_id = ? AND sequence < ? ORDER BY sequence DESC LIMIT 51
  `);
  const memberFields = `
    SELECT m.user_id AS id, a.id IS NOT NULL AS available
    FROM memberships m LEFT JOIN active_users a ON a.id = m.user_id
    WHERE m.channel_id = ?`;
  const channelMembers = db.prepare(`${memberFields} ORDER BY m.user_id`);
  const channelMemberPage = db.prepare(`
    ${memberFields} AND m.user_id > ? AND instr(m.user_id, ?) > 0 ORDER BY m.user_id LIMIT 51
  `);
  const initReadPosition = db.prepare(`
    INSERT INTO channel_reads (channel_id, user_id, read_through)
    VALUES (?, ?, coalesce((SELECT max(id) FROM messages WHERE channel_id = ?), 0))
  `);
  const markRead = db.prepare(`
    UPDATE channel_reads SET read_through = max(read_through, ?)
    WHERE channel_id = ? AND user_id = ? AND EXISTS (SELECT 1 FROM messages WHERE id = ? AND channel_id = ?)
  `);
  const getActiveUser = db.prepare('SELECT 1 FROM active_users WHERE id = ?');
  const getActiveAdmin = db.prepare("SELECT 1 FROM active_users WHERE id = ? AND role = 'admin'");
  const inviteCandidates = db.prepare(`
    SELECT u.id FROM active_users u
    WHERE u.id > ? AND u.id <> ? AND instr(u.id, ?) > 0
      AND NOT EXISTS (SELECT 1 FROM memberships WHERE channel_id = ? AND user_id = u.id)
    ORDER BY u.id LIMIT 51
  `);
  const getSuspendableUser = db.prepare("SELECT 1 FROM users WHERE id = ? AND status = 'approved' AND role = 'member'");
  const suspendUser = db.prepare('INSERT OR IGNORE INTO user_suspensions (user_id) VALUES (?)');
  const resumeUser = db.prepare('DELETE FROM user_suspensions WHERE user_id = ?');
  const insertMessage = db.prepare('INSERT INTO messages (channel_id, author_id, text, created_at) VALUES (?, ?, ?, ?)');
  const insertFile = db.prepare('INSERT INTO attachments (message_id, name, size, content) VALUES (?, ?, ?, ?)');
  const getAttachment = db.prepare(`
    SELECT a.name, a.size FROM attachments a JOIN messages m ON m.id = a.message_id
    WHERE m.channel_id = ? AND m.id = ?
  `);
  const getAttachmentContent = db.prepare(`
    SELECT CASE WHEN :start IS NULL THEN a.content ELSE substr(a.content, :start, :length) END AS content
    FROM attachments a JOIN messages m ON m.id = a.message_id
    WHERE m.channel_id = ? AND m.id = ?
  `);
  const hideMessageText = db.prepare('UPDATE messages SET text = NULL WHERE id = ?');
  const deleteFile = db.prepare('DELETE FROM attachments WHERE message_id = ?');
  const deleteReply = db.prepare('DELETE FROM message_replies WHERE message_id = ?');
  const withdrawnMessage = db.prepare('SELECT 1 FROM message_withdrawals WHERE message_id = ?');
  const addWithdrawal = db.prepare('INSERT INTO message_withdrawals (channel_id, message_id) VALUES (?, ?)');
  const latestWithdrawal = db.prepare('SELECT coalesce(max(id), 0) AS through FROM message_withdrawals WHERE channel_id = ?');
  const listWithdrawals = db.prepare(`
    SELECT id, message_id AS messageId FROM message_withdrawals
    WHERE channel_id = ? AND id > ? ORDER BY id LIMIT 101
  `);
  const messageExists = db.prepare('SELECT 1 FROM messages WHERE id = ? AND channel_id = ?');
  const updateMessageText = db.prepare('UPDATE messages SET text = ? WHERE id = ?');
  const addReaction = db.prepare('INSERT OR IGNORE INTO message_reactions (message_id, user_id, kind) VALUES (?, ?, ?)');
  const deleteReaction = db.prepare('DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND kind = ?');
  // Keep one current revision per message. AUTOINCREMENT keeps later changes ahead of poll cursors.
  const recordActivity = db.prepare(`
    INSERT INTO message_activity (channel_id, message_id, edit_version) VALUES (?, ?, ?)
    ON CONFLICT(message_id) DO UPDATE SET id = excluded.id, edit_version = message_activity.edit_version + excluded.edit_version
  `);
  const activityCursor = db.prepare('SELECT coalesce(max(id), 0) AS through FROM message_activity WHERE channel_id = ?');
  const activityFields = `SELECT a.id AS revision, a.message_id AS messageId, a.edit_version AS editVersion, m.text
    FROM message_activity a JOIN messages m ON m.id = a.message_id AND m.channel_id = a.channel_id
    WHERE a.channel_id = ? AND NOT EXISTS (SELECT 1 FROM message_withdrawals w WHERE w.message_id = a.message_id)`;
  const activityForMessages = db.prepare(`${activityFields} AND a.message_id IN (SELECT value FROM json_each(?))`);
  const listActivity = db.prepare(`${activityFields} AND a.id > ? ORDER BY a.id LIMIT 51`);
  const reactionCounts = db.prepare(`
    SELECT message_id AS messageId, kind, count(*) AS count, max(user_id = ?) AS mine
    FROM message_reactions WHERE message_id IN (SELECT value FROM json_each(?))
    GROUP BY message_id, kind
  `);
  const addPin = db.prepare('INSERT OR IGNORE INTO channel_pins (channel_id, message_id) VALUES (?, ?)');
  const deletePin = db.prepare('DELETE FROM channel_pins WHERE channel_id = ? AND message_id = ?');
  const hasPin = db.prepare('SELECT 1 FROM channel_pins WHERE channel_id = ? AND message_id = ?');
  const listPins = db.prepare(`
    SELECT m.id, m.author_id AS author, m.created_at AS createdAt,
      CASE WHEN length(m.text) > 150 THEN substr(m.text, 1, 150) || '…' ELSE m.text END AS text,
      a.name AS filename, a.size AS filesize, e.edit_version AS editVersion
    FROM channel_pins p JOIN messages m ON m.id = p.message_id AND m.channel_id = p.channel_id
    LEFT JOIN attachments a ON a.message_id = m.id
    LEFT JOIN message_activity e ON e.message_id = m.id
    WHERE p.channel_id = ? AND p.message_id < ? ORDER BY p.message_id DESC LIMIT 26
  `);
  const insertReply = db.prepare('INSERT INTO message_replies (message_id, parent_id) VALUES (?, ?)');
  const replyPreviews = db.prepare(`
    SELECT r.message_id AS messageId, p.id, p.author_id AS author,
      CASE WHEN length(p.text) > 120 THEN substr(p.text, 1, 120) || '…' ELSE p.text END AS text,
      a.name AS filename, e.edit_version AS editVersion
    FROM message_replies r JOIN messages p ON p.id = r.parent_id
    LEFT JOIN attachments a ON a.message_id = p.id
    LEFT JOIN message_activity e ON e.message_id = p.id
    WHERE p.channel_id = ? AND r.message_id IN (SELECT value FROM json_each(?))
  `);
  const findReceipt = db.prepare(`
    SELECT fingerprint, message_id FROM submission_receipts WHERE channel_id = ? AND author_id = ? AND request_id = ?
  `);
  const insertReceipt = db.prepare(`
    INSERT INTO submission_receipts (channel_id, author_id, request_id, fingerprint, message_id) VALUES (?, ?, ?, ?, ?)
  `);
  const messageColumns = `m.id, m.author_id AS author, m.text, m.created_at AS createdAt,
      a.name AS filename, a.size AS filesize`;
  const messageFields = `SELECT ${messageColumns}
    FROM messages m LEFT JOIN attachments a ON a.message_id = m.id`;
  const singleMessage = db.prepare(`${messageFields} WHERE m.id = ?`);
  const history = db.prepare(`${messageFields} WHERE m.channel_id = ? AND m.id < ? ORDER BY m.id DESC LIMIT ?`);
  const following = db.prepare(`${messageFields} WHERE m.channel_id = ? AND m.id > ? ORDER BY m.id LIMIT ?`);
  const unreadPosition = db.prepare(`
    SELECT r.read_through AS readThrough, (
      SELECT id FROM messages
      WHERE channel_id = r.channel_id AND id > r.read_through AND author_id <> r.user_id
        AND NOT EXISTS (SELECT 1 FROM message_withdrawals w WHERE w.message_id = messages.id)
      ORDER BY id LIMIT 1
    ) AS firstUnread
    FROM channel_reads r WHERE r.channel_id = ? AND r.user_id = ?
  `);
  const hasEarlier = db.prepare('SELECT 1 FROM messages WHERE channel_id = ? AND id < ? LIMIT 1');
  const messageInChannel = db.prepare(`${messageFields} WHERE m.channel_id = ? AND m.id = ?`);
  const findSearchBoundary = db.prepare(`
    SELECT id FROM messages WHERE channel_id = ? AND id < ? ORDER BY id DESC LIMIT 1 OFFSET ?
  `);
  const searchMatches = db.prepare(`
    ${messageFields}
    WHERE m.channel_id = ? AND m.id < ? AND m.id >= ?
      AND (instr(lower(m.text), lower(?)) > 0 OR instr(lower(a.name), lower(?)) > 0)
    ORDER BY m.id DESC LIMIT ?
  `);
  const findFileSearchBoundary = db.prepare(`
    SELECT id FROM messages WHERE channel_id = ? AND text IS NULL AND id < ? ORDER BY id DESC LIMIT 1 OFFSET ?
  `);
  const fileSearchMatches = db.prepare(`
    ${messageFields}
    WHERE m.channel_id = ? AND m.text IS NULL AND m.id < ? AND m.id >= ?
      AND instr(lower(a.name), lower(?)) > 0
    ORDER BY m.id DESC LIMIT ?
  `);
  function prepareTimeOrderedSearch(index, filesOnly, byAuthor = false) {
    const source = `messages m INDEXED BY ${index}`;
    const filesFilter = filesOnly ? 'AND m.text IS NULL' : '';
    const authorFilter = byAuthor ? 'AND m.author_id = :author' : '';
    const condition = `m.channel_id = :channel AND m.created_at >= :from AND m.created_at < :until
      AND (m.created_at, m.id) < (:beforeAt, :beforeId) ${authorFilter} ${filesFilter}`;
    const order = 'ORDER BY m.created_at DESC, m.id DESC';
    const match = filesOnly ? 'instr(lower(a.name), lower(:query)) > 0'
      : '(instr(lower(m.text), lower(:query)) > 0 OR instr(lower(a.name), lower(:query)) > 0)';
    return {
      boundary: db.prepare(`SELECT m.id, m.created_at AS createdAt FROM ${source} WHERE ${condition}
        ${order} LIMIT 1 OFFSET ${searchWindowSize - 1}`),
      matches: db.prepare(`SELECT ${messageColumns} FROM ${source} LEFT JOIN attachments a ON a.message_id = m.id
        WHERE ${condition} AND (m.created_at, m.id) >= (:boundaryAt, :boundaryId) AND ${match}
        ${order} LIMIT ${searchPageSize + 1}`),
    };
  }
  const datedSearch = {
    messages: prepareTimeOrderedSearch('messages_last_activity', false),
    files: prepareTimeOrderedSearch('messages_with_attachments_by_date', true),
  };
  const authorSearch = {
    messages: prepareTimeOrderedSearch('messages_author_activity', false, true),
    files: prepareTimeOrderedSearch('messages_with_attachments_by_author', true, true),
  };
  const pendingUserFields = `
    SELECT u.id, u.role, u.status, u.created_at AS createdAt, n.full_name AS fullName
    FROM users u LEFT JOIN user_application_names n ON n.user_id = u.id
    WHERE u.status = 'pending'`;
  const registeredUserFields = `
    SELECT u.id, u.role, u.status, u.created_at AS createdAt, s.user_id IS NOT NULL AS suspended
    FROM users u LEFT JOIN user_suspensions s ON s.user_id = u.id
    WHERE u.status <> 'pending'`;
  const pendingUsers = db.prepare(`${pendingUserFields} ORDER BY u.created_at, u.id`);
  const registeredUsers = db.prepare(`${registeredUserFields} ORDER BY u.id`);
  const pendingUserPage = db.prepare(`
    ${pendingUserFields} AND (u.created_at, u.id) > (?, ?) AND instr(u.id, ?) > 0 ORDER BY u.created_at, u.id LIMIT 51
  `);
  const registeredUserPage = db.prepare(`
    ${registeredUserFields} AND u.id > ? AND instr(u.id, ?) > 0 ORDER BY u.id LIMIT 51
  `);
  const cleanupSessions = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');
  const cleanupResets = db.prepare('DELETE FROM password_resets WHERE expires_at <= ?');

  function cleanExpiredAuth() {
    const now = Date.now();
    cleanupSessions.run(now);
    cleanupResets.run(now);
  }

  cleanExpiredAuth();

  function transaction(operation, begin = 'BEGIN IMMEDIATE') {
    db.exec(begin);
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      // SQLite can roll back automatically if a write runs out of space.
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  async function passwordMatches(password, credentials) {
    const expected = credentials?.password_hash ?? dummyHash;
    const supplied = await derivePassword(password, credentials?.salt ?? dummySalt, expected.length);
    return timingSafeEqual(supplied, expected) && Boolean(credentials);
  }

  function replacePassword(id, credentials) {
    updateCredentials.run(credentials.salt, credentials.hash, id);
    removeUserSessions.run(id);
    removePasswordReset.run(id);
  }

  function addChannelMember(channel, id) {
    if (!addMember.run(channel, id).changes) return false;
    initReadPosition.run(channel, id, channel);
    return true;
  }

  function recordChannelAccess(channel, actor, target, action, createdAt) {
    insertChannelAccessEvent.run(channel, channel, actor, target, action, createdAt);
  }

  function canManageChannelJoin(channel, actor) {
    return getManager.get(channel)?.id === actor && Boolean(getActiveUser.get(actor));
  }

  function readMembers(channel, page = null) {
    const rows = page ? channelMemberPage.all(channel, page.after, page.query) : channelMembers.all(channel);
    const items = (page ? rows.slice(0, 50) : rows).map(member => ({ ...member, available: Boolean(member.available) }));
    const result = { managerId: getManager.get(channel)?.id ?? null, items };
    if (!page) return result;
    return { ...result, memberCount: countChannelMembers.get(channel).count,
      after: rows.length > 50 ? items.at(-1).id : null };
  }

  function membershipAccessError(channel, actor, siteAdmin) {
    if (!siteAdmin) return getMember.get(channel, actor) ? null : 'channel';
    if (!getActiveAdmin.get(actor)) return 'forbidden';
    return getChannelTitle.get(channel) ? null : 'channel';
  }

  function withReplies(channel, items) {
    if (!items.length) return items;
    const replies = new Map(replyPreviews.all(channel, JSON.stringify(items.map(item => item.id)))
      .map(({ messageId, editVersion, ...preview }) => [messageId, editVersion ? { ...preview, editVersion } : preview]));
    if (!replies.size) return items;
    return items.map(item => replies.has(item.id) ? { ...item, reply: replies.get(item.id) } : item);
  }

  function activityStates(rows, viewer) {
    if (!rows.length) return rows;
    const byMessage = new Map(rows.map(row => [row.messageId, { ...row, reactions: [] }]));
    for (const { messageId, kind, count, mine } of reactionCounts.all(viewer, JSON.stringify([...byMessage.keys()]))) {
      byMessage.get(messageId).reactions.push({ kind, count, mine: Boolean(mine) });
    }
    return [...byMessage.values()];
  }

  function messageActivity(channel, viewer, ids) {
    return activityStates(activityForMessages.all(channel, JSON.stringify(ids)), viewer);
  }

  function withMessageDetails(channel, items, viewer) {
    const detailed = withReplies(channel, items);
    if (!detailed.length) return detailed;
    const states = new Map(messageActivity(channel, viewer, detailed.map(item => item.id))
      .map(({ messageId, text, ...activity }) => [messageId, activity]));
    return states.size ? detailed.map(item => states.has(item.id) ? { ...item, activity: states.get(item.id) } : item) : detailed;
  }

  function listMessages(channel, before, after, viewer) {
    const rows = after === null ? history.all(channel, before, 51) : following.all(channel, after, 51);
    const items = rows.slice(0, 50);
    if (after === null) items.reverse();
    return { items: withMessageDetails(channel, items, viewer), more: rows.length > 50 };
  }

  function registeredUser(row) {
    return { ...row, suspended: Boolean(row.suspended) };
  }

  function withdrawalPage(channel, after) {
    const rows = listWithdrawals.all(channel, after);
    return { items: rows.slice(0, 100), more: rows.length > 100 };
  }

  function canReferenceMessage(channel, message) {
    return Boolean(messageExists.get(message, channel) && !withdrawnMessage.get(message));
  }

  function submissionItem(channel, id, replyTo) {
    const item = singleMessage.get(id);
    return replyTo === null ? item : withReplies(channel, [item])[0];
  }

  function channelDetails(channel, user) {
    return {
      title: getChannelTitle.get(channel).title,
      memberCount: countChannelMembers.get(channel).count,
      canManage: getManager.get(channel)?.id === user,
    };
  }

  function channelReadPosition(channel, user) {
    return unreadPosition.get(channel, user) ?? { readThrough: 0, firstUnread: null };
  }

  return {
    close: () => db.close(),
    ready: () => Boolean(approvedAdmin.get()),
    cleanExpiredAuth,
    async register(id, password, fullName) {
      const { hash, salt } = await hashPassword(password);
      transaction(() => {
        const inserted = db.prepare('INSERT OR IGNORE INTO users (id, salt, password_hash, created_at) VALUES (?, ?, ?, ?)')
          .run(id, salt, hash, Date.now());
        if (inserted.changes) {
          db.prepare('INSERT INTO user_application_names (user_id, full_name) VALUES (?, ?)').run(id, fullName);
        }
      });
    },
    async login(id, password, totp, previousToken) {
      const credentials = getCredentials.get(id);
      if (!await passwordMatches(password, credentials)) return { status: 'invalid' };
      return transaction(() => {
        if (!credentialsStillCurrent.get(id, credentials.salt)) return { status: 'invalid' };
        const user = getLoginState.get(id);
        if (!user || user.status !== 'approved') return { status: user?.status ?? 'invalid' };
        const now = Date.now();
        const isAdmin = user.role === 'admin';
        if (isAdmin) {
          const credential = getAdminTotp.get(id);
          if (!credential) return { status: 'totp_setup' };
          const step = matchAdminTotpStep(credential.secret, totp, { timestamp: now, lastStep: credential.last_step });
          if (step === null) return { status: 'totp_required' };
          useAdminTotpStep.run(step, id);
        }
        const token = randomBytes(32).toString('base64url');
        insertSession.run(digest(token), id, now + sessionLifetime, Number(isAdmin));
        if (previousToken) deleteSession.run(digest(previousToken));
        return { status: 'approved', token, user: { id: user.id, role: user.role } };
      });
    },
    session(token) {
      return getSession.get(digest(token), Date.now());
    },
    sessionOverview(token) {
      const now = Date.now();
      return sessionOverview.get(now, digest(token), now);
    },
    logout(token) {
      deleteSession.run(digest(token));
    },
    async revokeOtherSessions(id, token, currentPassword) {
      const credentials = getCredentials.get(id);
      if (!await passwordMatches(currentPassword, credentials)) return { error: 'password_current' };
      const tokenHash = digest(token);
      return transaction(() => {
        const now = Date.now();
        if (getSession.get(tokenHash, now)?.id !== id) return { error: 'login' };
        if (!credentialsStillCurrent.get(id, credentials.salt)) return { error: 'password_current' };
        return { revoked: removeOtherSessions.run(id, tokenHash, now).changes };
      });
    },
    async changePassword(id, token, currentPassword, password) {
      const credentials = getCredentials.get(id);
      if (!await passwordMatches(currentPassword, credentials)) return 'password_current';
      const replacement = await hashPassword(password);
      return transaction(() => {
        if (getSession.get(digest(token), Date.now())?.id !== id) return 'login';
        if (!credentialsStillCurrent.get(id, credentials.salt)) return 'password_current';
        replacePassword(id, replacement);
        insertAccountEvent.run(id, id, 'change_password', Date.now());
        return 'ok';
      });
    },
    issuePasswordReset(actor, id) {
      return transaction(() => {
        if (!getResettableUser.get(id)) return null;
        const code = randomBytes(32).toString('base64url');
        const now = Date.now();
        const expiresAt = now + passwordResetLifetime;
        savePasswordReset.run(id, digest(code), expiresAt);
        insertAccountEvent.run(actor, id, 'issue_reset', now);
        return { code, expiresAt };
      });
    },
    async resetPassword(id, code, password) {
      const tokenHash = digest(code);
      if (!getPasswordReset.get(id, tokenHash, Date.now())) return 'reset_code';
      if (await passwordMatches(password, getCredentials.get(id))) return 'password_new';
      const replacement = await hashPassword(password);
      return transaction(() => {
        if (!getPasswordReset.get(id, tokenHash, Date.now())) return 'reset_code';
        replacePassword(id, replacement);
        insertAccountEvent.run(id, id, 'reset_password', Date.now());
        return 'ok';
      });
    },
    setupAdminTotp(id, replace) {
      return transaction(() => {
        const user = getLoginState.get(id);
        if (user?.role !== 'admin' || user.status !== 'approved') return { error: 'target' };
        const secret = generateAdminTotpSecret();
        if (!saveAdminTotp.run(id, secret, Number(replace)).changes) return { error: 'exists' };
        removeUserSessions.run(id);
        return { secret };
      });
    },
    async recoverAdminPassword(id, password) {
      const user = getLoginState.get(id);
      if (user?.role !== 'admin' || user.status !== 'approved') return 'target';
      const credentials = getCredentials.get(id);
      if (await passwordMatches(password, credentials)) return 'same';
      const replacement = await hashPassword(password);
      return transaction(() => {
        const latest = getLoginState.get(id);
        if (latest?.role !== 'admin' || latest.status !== 'approved') return 'target';
        if (!credentialsStillCurrent.get(id, credentials.salt)) return 'conflict';
        replacePassword(id, replacement);
        insertAccountEvent.run(null, id, 'recover_admin', Date.now());
        return 'ok';
      });
    },
    adminUsers: () => ({
      pending: pendingUsers.all(),
      registered: registeredUsers.all().map(registeredUser),
    }),
    adminUserStatus: id => getLoginState.get(id)?.status,
    adminUserPages(query, pendingAfter, registeredAfter) {
      return transaction(() => {
        const pendingRows = pendingUserPage.all(pendingAfter.createdAt, pendingAfter.id, query);
        const registeredRows = registeredUserPage.all(registeredAfter, query);
        const pending = pendingRows.slice(0, 50);
        const registered = registeredRows.slice(0, 50).map(registeredUser);
        const lastPending = pending.at(-1);
        return {
          pending, registered,
          pendingAfter: pendingRows.length > 50 ? `${lastPending.createdAt}:${lastPending.id}` : null,
          registeredAfter: registeredRows.length > 50 ? registered.at(-1).id : null,
        };
      }, 'BEGIN DEFERRED');
    },
    accountEvents(before) {
      const rows = accountHistory.all(before);
      return { items: rows.slice(0, 50), more: rows.length > 50 };
    },
    reviewUser(actor, id, decision) {
      return transaction(() => {
        const result = db.prepare("UPDATE users SET status = ? WHERE id = ? AND status = 'pending'").run(decision, id);
        if (!result.changes) return false;
        insertAccountEvent.run(actor, id, decision === 'approved' ? 'approve' : 'reject', Date.now());
        return true;
      });
    },
    setUserSuspension(actor, id, suspended) {
      return transaction(() => {
        if (!getSuspendableUser.get(id)) return false;
        if (suspended) {
          const { changes } = suspendUser.run(id);
          removeUserSessions.run(id);
          removePasswordReset.run(id);
          if (changes) insertAccountEvent.run(actor, id, 'suspend', Date.now());
        } else {
          if (resumeUser.run(id).changes) insertAccountEvent.run(actor, id, 'resume', Date.now());
        }
        return true;
      });
    },
    availableUsers(id) {
      return db.prepare('SELECT id FROM active_users WHERE id <> ? ORDER BY id').all(id);
    },
    inviteCandidates(actor, channel, query, after, selected) {
      const rows = inviteCandidates.all(after, actor, query, channel);
      const items = rows.slice(0, 50);
      const result = { items, after: rows.length > 50 ? items.at(-1).id : null };
      if (selected !== undefined) {
        result.selected = selected.filter(id => getActiveUser.get(id) && (channel === null || !getMember.get(channel, id)));
      }
      return result;
    },
    isMember: (channel, id) => Boolean(getMember.get(channel, id)),
    channels(id) {
      return listChannels.all(id).map(channel => ({ ...channel, unread: Boolean(channel.unread), canManage: Boolean(channel.canManage) }));
    },
    discoverChannels(actor, after) {
      const rows = discoverChannels.all({ actor, after });
      const items = rows.slice(0, 50).map(item => ({ ...item, requested: Boolean(item.requested) }));
      return { items, after: rows.length > 50 ? items.at(-1).id : null };
    },
    requestChannelJoin(channel, actor) {
      return transaction(() => {
        if (!getActiveUser.get(actor) || !getJoinReception.get(channel) || getMember.get(channel, actor)) return 'join_unavailable';
        saveJoinRequest.run(channel, actor);
        return 'ok';
      });
    },
    channelJoinRequests(channel, actor, after) {
      return transaction(() => {
        if (!canManageChannelJoin(channel, actor)) return { error: 'forbidden' };
        const rows = listJoinRequests.all(channel, after);
        const items = rows.slice(0, 50).map(item => ({ ...item, available: Boolean(item.available) }));
        return { open: Boolean(getJoinReception.get(channel)), items, after: rows.length > 50 ? items.at(-1).id : null };
      }, 'BEGIN DEFERRED');
    },
    setChannelJoinReception(channel, actor, open) {
      return transaction(() => {
        if (!canManageChannelJoin(channel, actor)) return 'forbidden';
        (open ? openJoinReception : closeJoinReception).run(channel);
        return 'ok';
      });
    },
    reviewChannelJoin(channel, actor, request, approved) {
      return transaction(() => {
        if (!canManageChannelJoin(channel, actor)) return 'forbidden';
        const applicant = getJoinRequest.get(channel, request);
        if (!applicant) return 'reviewed';
        if (approved) {
          if (!getActiveUser.get(applicant.userId)) return 'join_target';
          if (addChannelMember(channel, applicant.userId)) {
            recordChannelAccess(channel, actor, applicant.userId, 'invite', Date.now());
          }
        }
        discardJoinRequest.run(channel, request);
        return 'ok';
      });
    },
    createChannel(creator, title, invitees, requestId) {
      const fingerprint = requestId && digest(JSON.stringify([title, [...invitees].sort()]));
      return transaction(() => {
        if (requestId) {
          const receipt = findChannelReceipt.get(creator, requestId);
          if (receipt) {
            const id = receipt.channelId;
            if (!getMember.get(id, creator)) return { error: 'channel' };
            if (!fingerprint.equals(receipt.fingerprint)) return { error: 'submission' };
            return { created: false, channel: { id, ...channelDetails(id, creator) } };
          }
        }
        if (!invitees.every(id => getActiveUser.get(id))) return { error: 'invitees' };
        const now = Date.now();
        const { lastInsertRowid: id } = createChannel.run(title, creator, now);
        addChannelMember(id, creator);
        addManager.run(id, creator);
        recordChannelAccess(id, creator, creator, 'create', now);
        for (const invitee of invitees) {
          if (addChannelMember(id, invitee)) recordChannelAccess(id, creator, invitee, 'invite', now);
        }
        if (requestId) saveChannelReceipt.run(creator, requestId, fingerprint, id);
        return { created: true, channel: { id, title, memberCount: invitees.length + 1, canManage: true } };
      });
    },
    channelCreationStatus(creator, requestId) {
      return transaction(() => {
        const receipt = findChannelReceipt.get(creator, requestId);
        if (!receipt) return { saved: false };
        const id = receipt.channelId;
        if (!getMember.get(id, creator)) return { error: 'channel' };
        return { saved: true, channel: { id, ...channelDetails(id, creator) } };
      }, 'BEGIN DEFERRED');
    },
    renameChannel(channel, actor, previousTitle, title) {
      return transaction(() => {
        if (!getMember.get(channel, actor)) return { error: 'channel' };
        if (getManager.get(channel)?.id !== actor) return { error: 'forbidden' };
        const current = getChannelTitle.get(channel).title;
        if (title === current) return { title };
        if (previousTitle !== current) return { error: 'channel_title_changed', title: current };
        changeChannelTitle.run(title, channel);
        return { title };
      });
    },
    adminChannels(query, after) {
      const rows = adminChannelPage.all(after, query);
      const items = rows.slice(0, 50);
      return { items, after: rows.length > 50 ? items.at(-1).id : null };
    },
    adminChannelMembers(channel, page) {
      const details = getChannelTitle.get(channel);
      return details ? { ...details, ...readMembers(channel, page) } : null;
    },
    members: readMembers,
    invite(channel, actor, invitees, requestId, { siteAdmin = false } = {}) {
      const fingerprint = requestId && digest(JSON.stringify([...invitees].sort()));
      return transaction(() => {
        const error = membershipAccessError(channel, actor, siteAdmin);
        if (error) return error;
        if (siteAdmin && invitees.includes(actor)) return 'invitees';
        if (requestId) {
          const receipt = findInvitationReceipt.get(channel, actor, requestId);
          if (receipt) return fingerprint.equals(receipt.fingerprint) ? 'ok' : 'submission';
        }
        if (!invitees.every(id => getActiveUser.get(id))) return 'invitees';
        const now = Date.now();
        for (const id of invitees) {
          if (addChannelMember(channel, id)) recordChannelAccess(channel, actor, id, 'invite', now);
        }
        if (requestId) saveInvitationReceipt.run(channel, actor, requestId, fingerprint);
        return 'ok';
      });
    },
    hasInvitation(channel, actor, requestId) {
      return Boolean(findInvitationReceipt.get(channel, actor, requestId));
    },
    removeMember(channel, actor, target, { siteAdmin = false } = {}) {
      return transaction(() => {
        const error = membershipAccessError(channel, actor, siteAdmin);
        if (error) return error;
        const manager = getManager.get(channel)?.id;
        if (siteAdmin ? actor === target : actor !== target && actor !== manager) return 'forbidden';
        if (target === manager) return 'channel_manager';
        if (!deleteMember.run(channel, target).changes) return 'missing';
        recordChannelAccess(channel, actor, target, actor === target ? 'leave' : 'remove', Date.now());
        return 'ok';
      });
    },
    transferManagement(channel, actor, target) {
      return transaction(() => {
        if (!getMember.get(channel, actor)) return 'channel';
        if (getManager.get(channel)?.id !== actor) return 'forbidden';
        if (actor === target || !getMember.get(channel, target) || !getActiveUser.get(target)) return 'manager_target';
        changeManager.run(target, channel);
        recordChannelAccess(channel, actor, target, 'transfer', Date.now());
        return 'ok';
      });
    },
    channelAccessEvents(channel, actor, before) {
      if (!getMember.get(channel, actor)) return { error: 'channel' };
      if (getManager.get(channel)?.id !== actor) return { error: 'forbidden' };
      const rows = channelAccessHistory.all(channel, before);
      return { items: rows.slice(0, 50), more: rows.length > 50 };
    },
    pins(channel, before) {
      const rows = listPins.all(channel, before);
      const items = rows.slice(0, 25).map(({ editVersion, ...item }) => editVersion ? { ...item, editVersion } : item);
      return { items, before: rows.length > 25 ? items.at(-1).id : null };
    },
    setPin(channel, actor, message, pinned) {
      return transaction(() => {
        if (!getMember.get(channel, actor)) return 'channel';
        if (getManager.get(channel)?.id !== actor) return 'forbidden';
        if (!canReferenceMessage(channel, message)) return 'missing';
        (pinned ? addPin : deletePin).run(channel, message);
        return 'ok';
      });
    },
    withdrawMessage(channel, author, id) {
      return transaction(() => {
        if (!getMember.get(channel, author)) return 'channel';
        const message = messageInChannel.get(channel, id);
        if (!message) return 'missing';
        if (message.author !== author) return 'forbidden';
        if (!withdrawnMessage.get(id)) {
          addWithdrawal.run(channel, id);
          hideMessageText.run(id);
          deleteFile.run(id);
          deleteReply.run(id);
          deletePin.run(channel, id);
        }
        return 'ok';
      });
    },
    editMessage(channel, actor, id, text, version) {
      return transaction(() => {
        if (!getMember.get(channel, actor)) return { error: 'channel' };
        const message = messageInChannel.get(channel, id);
        if (!message || withdrawnMessage.get(id)) return { error: 'missing' };
        if (message.author !== actor) return { error: 'forbidden' };
        if (message.text === null) return { error: 'message' };
        const [current] = messageActivity(channel, actor, [id]);
        if (message.text === text) return { activity: current ?? null };
        if ((current?.editVersion ?? 0) !== version) return { error: 'edit_conflict' };
        updateMessageText.run(text, id);
        recordActivity.run(channel, id, 1);
        return { activity: messageActivity(channel, actor, [id])[0] };
      });
    },
    setReaction(channel, actor, id, kind, selected) {
      return transaction(() => {
        if (!getMember.get(channel, actor)) return { error: 'channel' };
        if (!canReferenceMessage(channel, id)) return { error: 'missing' };
        const operation = selected ? addReaction : deleteReaction;
        if (operation.run(id, actor, kind).changes) recordActivity.run(channel, id, 0);
        return { activity: messageActivity(channel, actor, [id])[0] ?? null };
      });
    },
    withdrawals: withdrawalPage,
    channelUpdates(channel, user, after, withdrawalsAfter, changesAfter) {
      return transaction(() => {
        if (!getMember.get(channel, user)) return null;
        const changes = changesAfter === null ? null : listActivity.all(channel, changesAfter);
        return {
          history: after === null ? null : listMessages(channel, null, after, user),
          withdrawals: withdrawalPage(channel, withdrawalsAfter),
          ...(changes && { changes: { items: activityStates(changes.slice(0, 50), user), more: changes.length > 50 } }),
          ...channelReadPosition(channel, user),
        };
      }, 'BEGIN DEFERRED');
    },
    sessionChannelView(channel, user, withdrawalsAfter) {
      return transaction(() => {
        if (!getMember.get(channel, user)) return null;
        return {
          ...channelDetails(channel, user),
          withdrawals: withdrawalPage(channel, withdrawalsAfter),
          ...channelReadPosition(channel, user),
        };
      }, 'BEGIN DEFERRED');
    },
    markRead: (channel, user, through) => markRead.run(through, channel, user, through, channel).changes === 1,
    messages: listMessages,
    openHistory(channel, user, replyTo, latest = false) {
      return transaction(() => {
        const withdrawalsThrough = latestWithdrawal.get(channel).through;
        const changesThrough = activityCursor.get(channel).through;
        const view = { withdrawalsThrough, changesThrough, replyAvailable: replyTo === null || canReferenceMessage(channel, replyTo) };
        const { readThrough, firstUnread } = channelReadPosition(channel, user);
        if (latest || firstUnread === null) {
          const { items, more } = listMessages(channel, Number.MAX_SAFE_INTEGER, null, user);
          return { ...view, items, readThrough, firstUnread, moreOlder: more, moreNewer: false };
        }
        const { items, more } = listMessages(channel, null, firstUnread - 1, user);
        return { ...view, items, readThrough, firstUnread, moreOlder: Boolean(hasEarlier.get(channel, firstUnread)), moreNewer: more };
      }, 'BEGIN DEFERRED');
    },
    searchMessages(channel, query, before, filesOnly, viewer) {
      const findBoundary = filesOnly ? findFileSearchBoundary : findSearchBoundary;
      const boundary = findBoundary.get(channel, before, searchWindowSize - 1)?.id ?? 0;
      const matches = filesOnly
        ? fileSearchMatches.all(channel, before, boundary, query, searchPageSize + 1)
        : searchMatches.all(channel, before, boundary, query, query, searchPageSize + 1);
      const items = matches.slice(0, searchPageSize);
      return { items: filesOnly ? items : withMessageDetails(channel, items, viewer),
        before: matches.length > searchPageSize ? items.at(-1).id : boundary || null };
    },
    searchMessagesByTime(channel, { query, before, filesOnly, from, until, author }, viewer) {
      const statements = (author ? authorSearch : datedSearch)[filesOnly ? 'files' : 'messages'];
      const scope = {
        channel, from: from ?? Number.MIN_SAFE_INTEGER,
        until: Math.min(until ?? Number.MAX_SAFE_INTEGER, before ? before.createdAt + 1 : Number.MAX_SAFE_INTEGER),
        beforeAt: before?.createdAt ?? Number.MAX_SAFE_INTEGER, beforeId: before?.id ?? Number.MAX_SAFE_INTEGER,
      };
      if (author) scope.author = author;
      const boundary = statements.boundary.get(scope);
      const matches = statements.matches.all({
        ...scope, query, boundaryAt: boundary?.createdAt ?? scope.from, boundaryId: boundary?.id ?? 0,
      });
      const items = matches.slice(0, searchPageSize);
      const next = matches.length > searchPageSize ? items.at(-1) : boundary;
      return { items: filesOnly ? items : withMessageDetails(channel, items, viewer),
        before: next ? { id: next.id, createdAt: next.createdAt } : null };
    },
    messageContext(channel, id, actor) {
      const target = messageInChannel.get(channel, id);
      if (!target) return null;
      const earlier = history.all(channel, id, surroundingMessages).reverse();
      const later = following.all(channel, id, surroundingMessages);
      return {
        items: withMessageDetails(channel, [...earlier, target, ...later], actor),
        pinned: Boolean(hasPin.get(channel, id)),
        canManage: getManager.get(channel)?.id === actor,
      };
    },
    submit(channel, author, { text = null, file = null, requestId, replyTo = null }) {
      let fingerprint;
      if (requestId) {
        const content = [text, file?.name ?? null];
        if (replyTo !== null) content.push(replyTo);
        const hash = createHash('sha256').update(JSON.stringify(content));
        if (file) hash.update(file.bytes);
        fingerprint = hash.digest();
      }
      return transaction(() => {
        if (!getMember.get(channel, author)) return { error: 'channel' };
        if (requestId) {
          const receipt = findReceipt.get(channel, author, requestId);
          if (receipt) {
            if (!fingerprint.equals(receipt.fingerprint)) return null;
            return { item: submissionItem(channel, receipt.message_id, replyTo), created: false };
          }
        }
        if (replyTo !== null && !canReferenceMessage(channel, replyTo)) return { error: 'reply_target' };
        const { lastInsertRowid } = insertMessage.run(channel, author, text, Date.now());
        if (file) insertFile.run(lastInsertRowid, file.name, file.bytes.length, file.bytes);
        if (replyTo !== null) insertReply.run(lastInsertRowid, replyTo);
        if (requestId) insertReceipt.run(channel, author, requestId, fingerprint, lastInsertRowid);
        return { item: submissionItem(channel, lastInsertRowid, replyTo), created: true };
      });
    },
    submissionMessageId(channel, author, requestId) {
      return findReceipt.get(channel, author, requestId)?.message_id ?? null;
    },
    attachment(channel, message) {
      return getAttachment.get(channel, message);
    },
    attachmentContent(channel, message, start, length) {
      return getAttachmentContent.get({ start, length }, channel, message)?.content;
    },
  };
}
