import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { TOTP } from 'otpauth';
import { generateAdminTotpSecret } from '../admin-totp.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const password = 'test-only-passphrase-91';
const databases = new Map();

export function nextAdminTotp(url, { allowPreviousWindow = true } = {}) {
  const db = new DatabaseSync(databases.get(url), { readOnly: true });
  try {
    const credential = db.prepare("SELECT secret, last_step FROM admin_totp_credentials WHERE user_id = 'admin'").get();
    const now = Date.now();
    const stepDuration = 30_000;
    const current = Math.floor(now / stepDuration);
    // Use the preceding window only if it has time left for the local request.
    const previousWindowIsUsable = allowPreviousWindow && now % stepDuration < stepDuration - 3000;
    const first = previousWindowIsUsable ? current - 1 : current;
    const step = Math.max(first, credential.last_step + 1);
    if (step > current + 1) throw new Error('No unused TOTP window remains for this test');
    return TOTP.generate({ secret: credential.secret, timestamp: step * stepDuration });
  } finally {
    db.close();
  }
}

export async function start(directory, bootstrap, { enrollAdmin = true } = {}) {
  const env = { ...process.env, HOST: '127.0.0.1', PORT: '0', CHAT_DATA_DIR: directory,
    CHAT_ADMIN_ID: 'admin', CHAT_ADMIN_PASSWORD: bootstrap ? password : '' };
  const server = spawn(process.execPath, ['server.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = once(server, 'close');
  let stdout = '';
  let stderr = '';
  server.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const ready = new Promise(resolve => {
    server.stdout.setEncoding('utf8').on('data', chunk => {
      stdout += chunk;
      const match = /Listening on 127\.0\.0\.1:(\d+)/.exec(stdout);
      if (match) resolve(`http://127.0.0.1:${match[1]}`);
    });
  });
  let startupTimer;
  const expired = new Promise((_, reject) => {
    startupTimer = setTimeout(() => reject(new Error(`Server did not become ready: ${stderr}`)), 10_000);
  });
  let appUrl;
  const stop = async () => {
    databases.delete(appUrl);
    server.kill('SIGTERM');
    await closed;
  };
  try {
    appUrl = await Promise.race([ready, expired, closed.then(([code]) => {
      throw new Error(`Server stopped before readiness (${code}): ${stderr}`);
    })]);
    const path = resolve(directory, 'chat.sqlite');
    if (enrollAdmin) {
      const db = new DatabaseSync(path);
      try {
        db.prepare("INSERT OR IGNORE INTO admin_totp_credentials (user_id, secret) VALUES ('admin', ?)")
          .run(generateAdminTotpSecret());
      } finally {
        db.close();
      }
    }
    databases.set(appUrl, path);
    return { url: appUrl, stop };
  } catch (error) {
    await stop().catch(() => {});
    throw error;
  } finally {
    clearTimeout(startupTimer);
  }
}
