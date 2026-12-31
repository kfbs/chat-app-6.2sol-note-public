import { expect, test as base } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nextAdminTotp, password, start } from '../test-support/app.js';

const mobile = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const staffA = { id: 'staff-a', fullName: 'テスト 花子' };
const staffB = { id: 'staff-b', fullName: 'テスト 太郎' };

function silentWav() {
  const sampleRate = 8000;
  const frameSize = 2; // One channel of 16-bit PCM.
  const sampleBytes = (sampleRate / 100) * frameSize;
  const wav = Buffer.alloc(44 + sampleBytes);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * frameSize, 28);
  wav.writeUInt16LE(frameSize, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(sampleBytes, 40);
  return wav;
}

const attachments = [
  {
    name: 'uat-sample.png', mimeType: 'image/png', displaySize: '69 B',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQbPgPAAI2AZEYmD8xAAAAAElFTkSuQmCC', 'base64'),
  },
  { name: 'uat-sample.wav', mimeType: 'audio/wav', displaySize: '204 B', buffer: silentWav() },
  {
    name: 'uat-sample.bin', mimeType: 'application/octet-stream', displaySize: '256.0 KiB',
    buffer: Buffer.alloc(256 * 1024, Buffer.from([0, 17, 128, 255])),
  },
];

const test = base.extend({
  appUrl: async ({ context }, use) => {
    const directory = await mkdtemp(join(tmpdir(), 'intranet-chat-e2e-'));
    try {
      const app = await start(directory, true);
      try {
        await use(app.url);
      } finally {
        // Chromium can keep HTTP connections open while the app waits to shut down.
        try {
          await context.close();
        } finally {
          await app.stop();
        }
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
});

test.use(mobile);

async function register(page, url, staff) {
  await page.goto(url);
  await page.getByRole('button', { name: '利用申請', exact: true }).click();
  await page.getByLabel('ユーザー ID').fill(staff.id);
  await page.getByLabel('パスワード', { exact: true }).fill(password);
  const fullName = page.getByLabel('氏名', { exact: true });
  const submit = page.getByRole('button', { name: '利用を申請する' });
  await submit.click();
  await expect(fullName).toBeFocused();
  expect(await fullName.evaluate(input => input.validity.valueMissing)).toBe(true);
  await fullName.fill(staff.fullName);
  await submit.click();
  await expect(page.getByText('申請を受け付けました。', { exact: false })).toBeVisible();
}

async function login(page, id, totp, passphrase = password) {
  await page.getByLabel('ユーザー ID').fill(id);
  await page.getByLabel('パスワード', { exact: true }).fill(passphrase);
  if (totp) {
    const code = page.getByLabel('認証アプリの6桁のコード');
    if (!await code.isVisible()) await page.locator('#login-totp-field > summary').click();
    await code.fill(totp);
  }
  await page.locator('#auth-form').getByRole('button', { name: 'ログイン', exact: true }).click();
}

async function approveTestStaff(admin, appUrl, ids) {
  const headers = { 'X-Chat-Request': '1' };
  for (const id of ids) {
    const registration = await admin.request.post(`${appUrl}/api/register`, {
      headers, data: { id, password, fullName: '検証用職員' },
    });
    expect(registration.status()).toBe(202);
    const approval = await admin.request.post(`${appUrl}/api/admin/users/${id}`, {
      headers, data: { decision: 'approved' },
    });
    expect(approval.ok()).toBe(true);
  }
}

test('staff apply with a name, get approved, exchange PNG, WAV and binary attachments and log out', async ({ page, browser, appUrl }) => {
  const admin = await browser.newPage();
  const receiver = await browser.newPage(mobile);
  const attachmentUrls = [];
  const httpOrigins = new Set();
  for (const client of [page, admin, receiver]) {
    client.context().on('request', request => {
      const { protocol, origin } = new URL(request.url());
      if (protocol === 'http:' || protocol === 'https:') httpOrigins.add(origin);
    });
  }
  try {
    await test.step('申請と承認', async () => {
      await register(page, appUrl, staffA);
      await register(receiver, appUrl, staffB);
      await expect(page).toHaveTitle('sol chat');
      const brand = page.getByRole('banner').getByText('sol chat', { exact: true });
      await expect(brand).toBeVisible();
      await login(page, staffA.id);
      await expect(page.getByText('このアカウントは管理者の承認待ちです。')).toBeVisible();

      await admin.goto(appUrl);
      await login(admin, 'admin');
      await expect(admin.getByText('パスワードと、認証アプリに表示されている新しい6桁のコードを入力してください。')).toBeVisible();
      await expect(admin.getByLabel('認証アプリの6桁のコード')).toBeVisible();
      await expect(admin.getByLabel('パスワード', { exact: true })).toHaveValue('');
      await login(admin, 'admin', nextAdminTotp(appUrl));
      await admin.getByRole('button', { name: 'ユーザー管理' }).click();
      for (const staff of [staffA, staffB]) {
        const pending = admin.getByRole('region', { name: '承認待ち', exact: true });
        await expect(pending.getByText(staff.fullName, { exact: true })).toBeVisible();
        await pending.getByRole('button', { name: `${staff.id}の承認` }).click();
        const confirmation = admin.getByRole('alertdialog', { name: '申請を承認しますか？' });
        await expect(confirmation).toContainText(`${staff.id}（${staff.fullName}）`);
        await confirmation.getByRole('button', { name: '承認', exact: true }).click();
        await expect(pending.getByText(staff.fullName, { exact: true })).toBeHidden();
      }

      await login(page, staffA.id);
      await login(receiver, staffB.id);
      await expect(page.getByRole('button', { name: 'ログアウト' })).toBeVisible();
      await expect(brand).toBeVisible();
      await expect(receiver.getByRole('button', { name: 'ログアウト' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'ユーザー管理' })).toBeHidden();
    });

    await test.step('チャンネル作成前のキャンセル', async () => {
      const create = page.getByRole('button', { name: '新規' });
      const dialog = page.getByRole('dialog', { name: 'チャンネルを作成' });
      const name = dialog.getByLabel('チャンネル名', { exact: true });
      const cancel = dialog.getByRole('button', { name: 'キャンセル', exact: true });
      await create.click();
      await name.fill('入力中に取り消す');
      await cancel.click();
      await expect(dialog).toBeHidden();

      await create.click();
      await expect(name).toHaveValue('');
      await name.fill('確定前に取り消す');
      await dialog.getByRole('checkbox', { name: staffB.id, exact: true }).check();
      await dialog.getByRole('button', { name: '選択を確認' }).click();
      await expect(dialog.getByRole('button', { name: 'この内容で作成' })).toBeVisible();
      await cancel.click();
      await expect(dialog).toBeHidden();
      const channels = await page.request.get(`${appUrl}/api/channels`);
      expect(channels.ok()).toBe(true);
      expect((await channels.json()).items).toEqual([]);
    });

    await test.step('チャンネル作成と本文・添付の送受信', async () => {
      const title = '受入テストの連絡';
      await page.getByRole('button', { name: '新規' }).click();
      const dialog = page.getByRole('dialog', { name: 'チャンネルを作成' });
      await dialog.getByLabel('チャンネル名', { exact: true }).fill(title);
      await dialog.getByRole('checkbox', { name: staffB.id, exact: true }).check();
      await dialog.getByRole('button', { name: '選択を確認' }).click();
      await expect(dialog.getByRole('list', { name: '選んだ職員' })).toContainText(staffB.id);
      await dialog.getByRole('button', { name: 'この内容で作成', exact: true }).click();
      await expect(page.getByRole('heading', { name: title })).toBeVisible();
      await receiver.getByRole('button', { name: title, exact: true }).click();

      const original = '受入テストの合成メッセージ';
      const message = '編集した受入テストメッセージ';
      const messageInput = page.getByRole('textbox', { name: 'メッセージ', exact: true });
      const send = page.getByRole('button', { name: '送信', exact: true });
      await messageInput.fill(original);
      await send.click();
      await expect(messageInput).toHaveValue('');
      await expect(receiver.getByText(original, { exact: true })).toBeVisible();
      const post = page.locator('.message-row').filter({ hasText: original });
      await post.getByRole('button', { name: 'この投稿を編集' }).click();
      const editor = page.getByRole('dialog', { name: '投稿を編集' });
      await expect(editor.getByRole('textbox', { name: '本文' })).toHaveValue(original);
      await editor.getByRole('textbox', { name: '本文' }).fill(message);
      await editor.getByRole('button', { name: '保存', exact: true }).click();
      await expect(editor).toBeHidden();
      const received = receiver.locator('.message-row').filter({ hasText: message });
      await expect(received.getByText('編集済み', { exact: true })).toBeVisible();
      await expect(received.getByRole('button', { name: 'この投稿を編集' })).toHaveCount(0);
      const reactionTrigger = received.locator('.message-reactions');
      const picker = receiver.getByRole('dialog', { name: 'リアクションを選択' });
      const height = (await received.boundingBox()).height;
      await reactionTrigger.click();
      await expect(picker).toBeVisible();
      await expect(reactionTrigger).toHaveAttribute('aria-expanded', 'true');
      await expect(received.getByRole('button', { name: 'いいね', exact: true })).toHaveCount(0);
      expect((await received.boundingBox()).height).toBe(height);
      const bounds = await picker.boundingBox();
      const anchor = await reactionTrigger.boundingBox();
      const viewport = receiver.viewportSize();
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
      expect(bounds.y).toBeGreaterThanOrEqual(0);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);
      expect(bounds.y + bounds.height <= anchor.y || bounds.y >= anchor.y + anchor.height).toBe(true);
      await receiver.keyboard.press('Escape');
      await expect(picker).toBeHidden();
      await expect(reactionTrigger).toBeFocused();

      await reactionTrigger.click();
      await receiver.touchscreen.tap(3, 3);
      await expect(picker).toBeHidden();

      await reactionTrigger.click();
      const react = picker.getByRole('button', { name: 'いいね', exact: true });
      await react.click();
      await expect(picker).toBeHidden();
      await expect(page.locator('.message-row').filter({ hasText: message }).locator('.message-reactions')).toContainText('👍 1');
      await reactionTrigger.click();
      await expect(react).toHaveAttribute('aria-pressed', 'true');
      await react.click();
      await expect(picker).toBeHidden();
      await expect(reactionTrigger).toHaveText('リアクション');
      for (const { name, mimeType, displaySize, buffer } of attachments) {
        if (mimeType === 'image/png') {
          const dataTransfer = await page.evaluateHandle(({ filename, type, bytes }) => {
            const transfer = new DataTransfer();
            transfer.items.add(new File([new Uint8Array(bytes)], filename, { type }));
            return transfer;
          }, { filename: name, type: mimeType, bytes: Array.from(buffer) });
          await messageInput.dispatchEvent('dragover', { dataTransfer });
          await expect(page.locator('#composer')).toHaveClass(/file-drop-target/);
          await messageInput.dispatchEvent('drop', { dataTransfer });
          await dataTransfer.dispose();
          await expect(page.locator('#composer')).not.toHaveClass(/file-drop-target/);
        } else {
          const chooser = page.waitForEvent('filechooser');
          await page.getByRole('button', { name: 'ファイルを添付' }).click();
          await (await chooser).setFiles({ name, mimeType, buffer });
        }
        await expect(page.locator('#upload-name')).toHaveText(`${name} · ${displaySize}`);
        await expect(page.locator('#upload-target')).toContainText(title);
        await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0);
        await expect(messageInput).toHaveValue('');
        await send.click();
        await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
      }

      await receiver.reload();
      await receiver.getByRole('button', { name: title, exact: true }).click();
      const imageLink = receiver.getByRole('link', { name: 'uat-sample.png', exact: true });
      const olderHistory = receiver.getByRole('button', { name: '以前の履歴を読む', exact: true });
      await expect(imageLink.or(olderHistory).first()).toBeVisible();
      // The reopened channel can start at the first unread attachment after the PNG.
      if (!await imageLink.isVisible()) await olderHistory.click();
      await imageLink.scrollIntoViewIfNeeded();
      const inlineImage = receiver.getByRole('img', { name: 'uat-sample.png', exact: true });
      await expect.poll(() => inlineImage.evaluate(node => node.naturalWidth)).toBe(1);
      await receiver.getByLabel('uat-sample.wavのプレビュー', { exact: true }).click();
      const audio = receiver.locator('audio[aria-label="uat-sample.wav"]');
      await expect.poll(() => audio.evaluate(node => node.readyState)).toBeGreaterThanOrEqual(1);
      await expect(audio).toHaveJSProperty('controls', true);
      await expect(receiver.getByLabel('uat-sample.binのプレビュー', { exact: true })).toHaveCount(0);

      for (const { name, buffer } of attachments) {
        const link = receiver.getByRole('link', { name, exact: true });
        await expect(link).toBeVisible();
        const url = new URL(await link.getAttribute('href'), appUrl);
        url.search = '';
        attachmentUrls.push(url.href);
        const downloading = receiver.waitForEvent('download');
        await link.click();
        const download = await downloading;
        expect(download.suggestedFilename()).toBe(name);
        expect(await readFile(await download.path())).toEqual(buffer);
      }
    });

    await test.step('ログアウト', async () => {
      await receiver.getByRole('button', { name: 'ログアウト' }).click();
      await expect(receiver.getByRole('heading', { name: 'ログイン' })).toBeVisible();
      await receiver.reload();
      await expect(receiver.getByRole('heading', { name: 'ログイン' })).toBeVisible();
      for (const url of attachmentUrls) {
        await expect.poll(async () => (await receiver.request.get(url)).status()).toBe(401);
      }
    });
    expect([...httpOrigins]).toEqual([new URL(appUrl).origin]);
  } finally {
    await Promise.all([admin.close(), receiver.close()]);
  }
});

test('site admin must sign in with the correct password and an unused TOTP', async ({ page, appUrl }) => {
  await page.goto(appUrl);
  const usedCode = nextAdminTotp(appUrl, { allowPreviousWindow: false });
  const adminMenu = page.getByRole('button', { name: 'ユーザー管理' });

  await login(page, 'admin', usedCode, 'wrong-password-for-test');
  await expect(page.getByText('ユーザー ID またはパスワードが正しくありません。', { exact: true })).toBeVisible();
  await expect(adminMenu).toBeHidden();

  await login(page, 'admin', usedCode);
  await expect(adminMenu).toBeVisible();

  await page.getByRole('button', { name: 'ログアウト', exact: true }).click();
  await expect(page.getByText('ログアウトしました。', { exact: true })).toBeVisible();

  await login(page, 'admin', usedCode);
  await expect(page.getByText('パスワードと、認証アプリに表示されている新しい6桁のコードを入力してください。')).toBeVisible();
  await expect(adminMenu).toBeHidden();
  await expect(page.getByLabel('認証アプリの6桁のコード')).toHaveValue('');

  await login(page, 'admin', nextAdminTotp(appUrl));
  await expect(adminMenu).toBeVisible();
});

test('chat recovers when the browser reports offline but the server responds', async ({ page, appUrl }) => {
  await page.goto(appUrl);
  await login(page, 'admin', nextAdminTotp(appUrl));
  const adminMenu = page.getByRole('button', { name: 'ユーザー管理' });
  await expect(adminMenu).toBeVisible();

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    window.dispatchEvent(new Event('offline'));
  });
  const check = page.getByRole('dialog', { name: '表示を確認しています' });
  await expect(check).toBeVisible();
  const response = await page.waitForResponse(response => response.url() === `${appUrl}/api/me`, { timeout: 7000 });
  expect(response.status()).toBe(200);
  await expect(check).toBeHidden();
  await expect(adminMenu).toBeVisible();
  expect(await page.evaluate(() => navigator.onLine)).toBe(false);
});

test('logout retries when the browser reports offline but the server responds', async ({ page, appUrl }) => {
  await page.goto(appUrl);
  await login(page, 'admin', nextAdminTotp(appUrl));
  await expect(page.getByRole('button', { name: 'ユーザー管理' })).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
  });

  await page.route('**/api/logout/revoke', route => route.abort(), { times: 1 });
  await page.getByRole('button', { name: 'ログアウト', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'ログイン' })).toBeVisible();
  await expect(page.getByText('チャット画面を閉じました。接続が戻るとログアウトを確認します。')).toBeVisible();
  await expect(page.getByText('ログアウトしました。', { exact: true })).toBeVisible({ timeout: 7000 });
  expect(await page.evaluate(() => navigator.onLine)).toBe(false);
  const session = await page.request.get(`${appUrl}/api/me`);
  expect(session.status()).toBe(401);
});

test('site admin changes members of an unjoined channel from user management', async ({ page, browser, appUrl }) => {
  const admin = await browser.newPage(mobile);
  const formerMember = await browser.newPage(mobile);
  const headers = { 'X-Chat-Request': '1' };
  try {
    await admin.goto(appUrl);
    await login(admin, 'admin', nextAdminTotp(appUrl));
    await expect(admin.getByRole('button', { name: 'ユーザー管理' })).toBeVisible();
    await approveTestStaff(admin, appUrl, ['owner', 'staff-old']);
    await page.goto(appUrl);
    await login(page, 'owner');
    await expect(page.getByRole('button', { name: 'ログアウト' })).toBeVisible();
    const created = await page.request.post(`${appUrl}/api/channels`, {
      headers, data: { title: '当直連絡', invitees: ['staff-old'] },
    });
    expect(created.status()).toBe(201);
    const { id } = await created.json();
    const channelPath = `${appUrl}/api/channels/${id}`;
    const message = '参加解除前の合成メッセージ';
    const posted = await page.request.post(`${channelPath}/messages`, { headers, data: { text: message } });
    expect(posted.status()).toBe(201);
    await formerMember.goto(appUrl);
    await login(formerMember, 'staff-old');
    const channel = formerMember.getByRole('button', { name: '当直連絡', exact: true });
    await channel.click();
    await expect(formerMember.getByText(message, { exact: true })).toBeVisible();
    await approveTestStaff(admin, appUrl, ['staff-new']);

    await admin.getByRole('button', { name: 'ユーザー管理' }).click();
    await admin.getByRole('button', { name: 'チャンネルの参加管理', exact: true }).click();
    const dialog = admin.getByRole('dialog', { name: 'チャンネルの参加管理' });
    await dialog.getByLabel('チャンネル名で検索').fill('当直');
    await dialog.getByRole('button', { name: '検索', exact: true }).click();
    await dialog.getByRole('button', { name: `当直連絡（#${id}）`, exact: true }).click();
    await expect(dialog.getByText('チャンネル管理者', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'owner の参加を解除' })).toHaveCount(0);

    await dialog.getByLabel('追加する職員 ID').fill('staff-new');
    await dialog.getByRole('button', { name: '追加を確認' }).click();
    await expect(dialog.getByRole('heading', { name: 'メンバーを追加しますか？' })).toBeVisible();
    await expect(dialog.getByText(/過去の投稿と添付/)).toBeVisible();
    await dialog.getByRole('button', { name: '追加する', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'staff-new の参加を解除' })).toBeVisible();

    await dialog.getByRole('button', { name: 'staff-old の参加を解除' }).click();
    await dialog.getByRole('button', { name: 'やめる', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'staff-old の参加を解除' })).toBeVisible();
    const accessCheck = url => url.pathname === '/api/me' && url.searchParams.get('channel') === String(id);
    await formerMember.route(accessCheck, route => route.abort());
    await formerMember.evaluate(() => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
      window.dispatchEvent(new Event('offline'));
    });
    const check = formerMember.getByRole('dialog', { name: '表示を確認しています' });
    await expect(check).toBeVisible();
    await expect(formerMember.getByText(message, { exact: true })).toBeHidden();

    await dialog.getByRole('button', { name: 'staff-old の参加を解除' }).click();
    await dialog.getByRole('button', { name: '解除する', exact: true }).click();
    await expect(dialog.getByText('staff-old', { exact: true })).toHaveCount(0);
    await formerMember.unroute(accessCheck);
    await expect(check).toBeHidden({ timeout: 12000 });
    await expect(formerMember.getByText('このチャンネルへの参加が終了しました。', { exact: true })).toBeVisible();
    await expect(channel).toHaveCount(0);
    await expect(formerMember.getByText(message, { exact: true })).toHaveCount(0);
    const revokedHistory = await formerMember.request.get(`${channelPath}/messages`);
    expect(revokedHistory.status()).toBe(404);

    const members = await page.request.get(`${channelPath}/members`);
    expect((await members.json()).items.map(item => item.id)).toEqual(['owner', 'staff-new']);
    expect((await admin.request.get(`${channelPath}/messages`)).status()).toBe(404);
  } finally {
    await Promise.all([admin.close(), formerMember.close()]);
  }
});

test('staff create a group channel and an existing member can invite a colleague', async ({ page: owner, browser, appUrl }) => {
  const admin = await browser.newPage();
  const participant = await browser.newPage(mobile);
  const colleague = await browser.newPage(mobile);
  try {
    await admin.goto(appUrl);
    await login(admin, 'admin', nextAdminTotp(appUrl));
    await expect(admin.getByRole('button', { name: 'ユーザー管理' })).toBeVisible();
    await approveTestStaff(admin, appUrl, ['owner', 'participant', 'group-member']);
    await owner.goto(appUrl);
    await login(owner, 'owner');

    const group = '3人の業務連絡';
    const direct = '2人の業務連絡';
    const create = owner.getByRole('dialog', { name: 'チャンネルを作成' });
    for (const { title, invitees } of [{ title: group, invitees: ['participant', 'group-member'] }, { title: direct, invitees: ['participant'] }]) {
      await owner.getByRole('button', { name: '新規' }).click();
      await create.getByLabel('チャンネル名', { exact: true }).fill(title);
      for (const id of invitees) await create.getByRole('checkbox', { name: id, exact: true }).check();
      await create.getByRole('button', { name: '選択を確認' }).click();
      const selected = create.getByRole('list', { name: '選んだ職員' }).getByRole('listitem');
      await expect(selected).toHaveCount(invitees.length);
      for (const id of invitees) await expect(selected.filter({ hasText: id })).toHaveCount(1);
      await create.getByRole('button', { name: 'この内容で作成', exact: true }).click();
      await expect(owner.getByRole('heading', { name: title, exact: true })).toBeVisible();
      if (title === group) await owner.getByRole('button', { name: '← 一覧', exact: true }).click();
    }

    const message = '招待前に送信した合成メッセージ';
    await owner.getByRole('textbox', { name: 'メッセージ', exact: true }).fill(message);
    await owner.getByRole('button', { name: '送信', exact: true }).click();
    await expect(owner.getByText(message, { exact: true })).toBeVisible();
    const channels = await owner.request.get(`${appUrl}/api/channels`);
    expect(channels.ok()).toBe(true);
    const { id: directId } = (await channels.json()).items.find(channel => channel.title === direct);

    await participant.goto(appUrl);
    await login(participant, 'participant');
    await expect(participant.getByRole('button', { name: group, exact: true })).toBeVisible();
    await participant.getByRole('button', { name: direct, exact: true }).click();
    await expect(participant.getByText(message, { exact: true })).toBeVisible();

    await register(colleague, appUrl, { id: 'colleague', fullName: '後から申請した合成職員' });
    const members = participant.getByRole('dialog', { name: 'メンバー管理' });
    const addMember = members.getByRole('button', { name: 'メンバーを追加', exact: true });
    const invite = participant.getByRole('dialog', { name: 'メンバーを招待' });
    await participant.getByRole('button', { name: 'メンバー管理', exact: true }).tap();
    await expect(members.getByRole('button', { name: 'ownerの投稿を検索' })).toBeVisible();
    await expect(members.getByRole('button', { name: 'participantの投稿を検索' })).toBeVisible();
    await expect(members.getByRole('button', { name: /の参加を解除/ })).toHaveCount(0);
    await addMember.tap();
    await invite.getByRole('button', { name: '← メンバー管理', exact: true }).tap();
    await expect(addMember).toBeFocused();
    await addMember.tap();
    const search = invite.getByRole('searchbox', { name: '職員 ID を検索', exact: true });
    await search.fill('colleague');
    await expect(invite.getByText('一致する職員はいません。', { exact: true })).toBeVisible();

    const approval = await admin.request.post(`${appUrl}/api/admin/users/colleague`, {
      headers: { 'X-Chat-Request': '1' }, data: { decision: 'approved' },
    });
    expect(approval.ok()).toBe(true);
    await colleague.goto(appUrl);
    await login(colleague, 'colleague');
    await expect(colleague.getByRole('button', { name: 'ログアウト', exact: true })).toBeVisible();
    await expect(colleague.getByRole('button', { name: direct, exact: true })).toHaveCount(0);
    const history = `${appUrl}/api/channels/${directId}/messages`;
    expect((await colleague.request.get(history)).status()).toBe(404);

    const refresh = invite.getByRole('button', { name: '候補を更新', exact: true });
    const candidate = invite.getByRole('checkbox', { name: 'colleague', exact: true });
    await refresh.tap();
    await expect(search).toHaveValue('colleague');
    await candidate.check();
    await refresh.tap();
    await expect(candidate).toBeChecked();
    await invite.getByRole('button', { name: '選択を確認', exact: true }).click();
    await expect(invite.getByRole('list', { name: '選んだ職員' })).toContainText('colleague');
    await invite.getByRole('button', { name: 'この相手を招待', exact: true }).click();
    await expect(invite).toBeHidden();
    await expect(members.getByRole('button', { name: 'colleagueの投稿を検索' })).toBeVisible();
    await expect(members.getByRole('button', { name: /の参加を解除/ })).toHaveCount(0);

    await colleague.reload();
    await colleague.getByRole('button', { name: direct, exact: true }).click();
    await expect(colleague.getByText(message, { exact: true })).toBeVisible();

    await test.step('狭い画面でもリアクションを選べる', async () => {
      const reaction = colleague.locator('.message-row').filter({ hasText: message })
        .getByRole('button', { name: /^リアクション/ });
      const picker = colleague.getByRole('dialog', { name: 'リアクションを選択' });
      await reaction.tap();
      await expect(picker).toBeVisible();
      await colleague.setViewportSize({ width: 320, height: 568 });
      await expect(picker).toBeInViewport({ ratio: 1 });
      const buttons = picker.getByRole('button');
      await expect(buttons).toHaveCount(6);
      for (const button of await buttons.all()) {
        await expect(button).toBeInViewport({ ratio: 1 });
      }
      await picker.getByRole('button', { name: 'いいね', exact: true }).tap();
      await expect(picker).toBeHidden();
      await expect(reaction).toHaveText('リアクション 👍 1');
    });

    await test.step('投稿ごとのリアクションをキーボードで選べる', async () => {
      const followUp = '別の合成メッセージ';
      await colleague.getByRole('textbox', { name: 'メッセージ', exact: true }).fill(followUp);
      await colleague.getByRole('button', { name: '送信', exact: true }).click();
      const first = colleague.locator('.message-row').filter({ hasText: message })
        .getByRole('button', { name: /^リアクション/ });
      const second = colleague.locator('.message-row').filter({ hasText: followUp })
        .getByRole('button', { name: /^リアクション/ });
      const picker = colleague.getByRole('dialog', { name: 'リアクションを選択' });
      const like = picker.getByRole('button', { name: 'いいね', exact: true });
      const heart = picker.getByRole('button', { name: 'ハート', exact: true });

      await second.press('Enter');
      await expect(like).toBeFocused();
      await expect(like).toHaveAttribute('aria-pressed', 'false');
      await colleague.keyboard.press('Tab');
      await expect(heart).toBeFocused();
      await colleague.keyboard.press('Enter');
      await expect(picker).toBeHidden();
      await expect(second).toBeFocused();
      await expect(second).toHaveText('リアクション ❤️ 1');

      await first.press('Enter');
      await expect(like).toHaveAttribute('aria-pressed', 'true');
      await expect(heart).toHaveAttribute('aria-pressed', 'false');
      await colleague.keyboard.press('Escape');
      await expect(picker).toBeHidden();
      await expect(first).toBeFocused();
      await expect(first).toHaveText('リアクション 👍 1');
    });

    await test.step('チャンネル管理者がメンバー管理から参加を解除できる', async () => {
      await owner.getByRole('button', { name: 'メンバー管理', exact: true }).tap();
      const management = owner.getByRole('dialog', { name: 'メンバー管理' });
      const remove = management.getByRole('button', { name: 'colleagueの参加を解除', exact: true });
      await remove.tap();
      const confirmation = owner.getByRole('alertdialog', { name: '参加操作の確認' });
      await confirmation.getByRole('button', { name: 'やめる', exact: true }).tap();
      await expect(remove).toBeVisible();
      await remove.tap();
      await confirmation.getByRole('button', { name: '参加を解除', exact: true }).tap();
      await expect(management.getByRole('button', { name: 'colleagueの投稿を検索' })).toHaveCount(0);
      await expect(management.getByText('2人が参加しています。', { exact: true })).toBeVisible();
      expect((await colleague.request.get(history)).status()).toBe(404);
    });
  } finally {
    await colleague.close();
    await participant.close();
    await admin.close();
  }
});

test('staff discover and request an open channel before its manager grants access', async ({ page: owner, browser, appUrl }) => {
  const admin = await browser.newPage();
  const applicant = await browser.newPage(mobile);
  const headers = { 'X-Chat-Request': '1' };
  try {
    await admin.goto(appUrl);
    await login(admin, 'admin', nextAdminTotp(appUrl));
    await expect(admin.getByRole('button', { name: 'ユーザー管理' })).toBeVisible();
    await approveTestStaff(admin, appUrl, ['owner', 'peer', 'applicant']);
    await owner.goto(appUrl);
    await login(owner, 'owner');
    await expect(owner.getByRole('button', { name: 'ログアウト' })).toBeVisible();

    const open = '申請を受け付ける連絡';
    const closed = '申請を受け付けない連絡';
    const message = '承認後に読める合成の引き継ぎ';
    for (const title of [open, closed]) {
      const created = await owner.request.post(`${appUrl}/api/channels`, {
        headers, data: { title, invitees: ['peer'] },
      });
      expect(created.status()).toBe(201);
      if (title === open) {
        const { id } = await created.json();
        const posted = await owner.request.post(`${appUrl}/api/channels/${id}/messages`, { headers, data: { text: message } });
        expect(posted.status()).toBe(201);
      }
    }
    await owner.reload();
    await owner.getByRole('button', { name: open, exact: true }).tap();
    await owner.getByRole('button', { name: 'メンバー管理', exact: true }).tap();
    await owner.getByRole('button', { name: '参加申請の管理', exact: true }).tap();
    const review = owner.getByRole('dialog', { name: '参加申請の管理' });
    await review.getByRole('button', { name: '参加申請の受付を開始', exact: true }).tap();
    await expect(review.getByRole('button', { name: '参加申請の受付を停止' })).toBeVisible();

    await applicant.goto(appUrl);
    await login(applicant, 'applicant');
    await applicant.getByRole('button', { name: '参加申請', exact: true }).tap();
    const discovery = applicant.getByRole('dialog', { name: 'チャンネルへの参加申請' });
    await expect(discovery.getByText(open, { exact: true })).toBeVisible();
    await expect(discovery.getByText(closed, { exact: true })).toHaveCount(0);
    await discovery.getByRole('button', { name: `「${open}」に申請する`, exact: true }).tap();
    await expect(discovery.getByText('申請中', { exact: true })).toBeVisible();
    await discovery.getByRole('button', { name: '閉じる', exact: true }).tap();
    await expect(applicant.getByRole('button', { name: open, exact: true })).toHaveCount(0);

    await review.getByRole('button', { name: '更新', exact: true }).tap();
    owner.once('dialog', confirmation => confirmation.accept());
    await review.getByRole('button', { name: 'applicantの参加申請を承認', exact: true }).tap();
    await expect(review.getByText('参加申請を承認しました。', { exact: true })).toBeVisible();
    await applicant.reload();
    await applicant.getByRole('button', { name: open, exact: true }).tap();
    await expect(applicant.getByText(message, { exact: true })).toBeVisible();
  } finally {
    await Promise.all([admin.close(), applicant.close()]);
  }
});
