import { attachmentPreviewType, normalizeAttachmentName } from './attachment-name.js';
import { bindAdminChannelMembers } from './admin-channel-members.js';
import { bindChannelJoin } from './channel-join.js';
import { reactions } from './reactions.js';

const byId = id => document.getElementById(id);
const textErrors = {
  login: 'ログインが無効になりました。もう一度ログインしてください。',
  session_changed: 'このブラウザのログインが変わりました。もう一度ログインしてください。',
  credentials: 'ユーザー ID またはパスワードが正しくありません。',
  totp_required: 'パスワードと、認証アプリに表示されている新しい6桁のコードを入力してください。',
  totp_setup: '管理者の認証アプリが未登録です。Docker ホストの運用担当者に登録を依頼してください。',
  registration: 'ユーザー ID とパスワードの入力条件を確認してください。',
  registration_name: '氏名を80文字以内で、改行せずに入力してください。',
  pending: 'このアカウントは管理者の承認待ちです。',
  rejected: 'このアカウントの利用申請は却下されました。',
  suspended: 'このアカウントは利用停止中です。管理者にお問い合わせください。',
  forbidden: 'この操作を行う権限がありません。',
  invitees: '招待できるユーザーを1〜50人選択してください。',
  invite_query: '職員 ID の検索には半角の英数字、ピリオド、ハイフン、アンダースコアを使えます。',
  search_query: '検索語を100文字以内で入力してください。',
  search_dates: '開始日と終了日を確認してください。',
  search_author: '投稿者 ID は半角英数字で始まる3〜32文字です。ピリオド、ハイフン、アンダースコアも使えます。',
  reply_target: '返信先の投稿を開けません。返信先を選び直してください。',
  channel: 'このチャンネルを開けません。',
  channel_left: 'このチャンネルへの参加が終了しました。',
  channel_manager: '管理を引き継いでから退室してください。',
  manager_target: '現在チャンネルを利用できる参加者を指定してください。',
  join_unavailable: 'このチャンネルには現在申請できません。',
  join_target: 'この職員は現在利用できないため承認できません。',
  reviewed: 'この申請はすでに処理されています。',
  access_target: '利用停止・再開の対象は承認済みの一般職員です。',
  password_current: '現在のパスワードが正しくありません。',
  password_new: '現在とは異なる、12文字以上・UTF-8で256バイト以内のパスワードを入力してください。',
  password_confirmation: '新しいパスワードが確認欄と一致しません。',
  reset_code: '再設定コードを利用できません。ユーザー ID、コード、有効期限を確認してください。',
  reset_target: 'コードの発行対象は利用中の一般職員です。',
  size: '送信できるサイズを超えています。ファイルは16 MiBまでです。',
  storage_full: 'サーバーの保存容量が不足しています。管理者に連絡し、空き容量が確保されてからもう一度お試しください。',
  filename: 'このファイル名は使用できません。',
  title: 'チャンネル名を1〜80文字で入力してください。',
  channel_title_changed: '別の端末で名前が変更されました。現在の名前を確認してから保存してください。',
  message: 'メッセージを1〜4,000文字で入力してください。',
  edit_conflict: '別の画面で投稿が編集されました。閉じて、最新の本文から編集し直してください。',
  submission: '前回と送信内容が一致しません。履歴を確認してください。',
  file_receipt_unknown: '添付の保存結果を確認できませんでした。時間をおいて再送するか、「送信結果を確認」を押してください。',
  rate: '操作が集中しています。数分待ってからお試しください。',
  busy: '処理が集中しています。少し待ってからお試しください。',
  network: '通信に失敗しました。接続を確認してもう一度お試しください。',
};

const authForm = byId('auth-form');
const authStatus = byId('auth-status');
const authSubmit = byId('auth-submit');
const applicationName = byId('application-name');
const authInputs = authForm.querySelectorAll('input');
const loginTotpField = byId('login-totp-field');
const loginTotp = byId('login-totp');
const authSecrets = [...authForm.querySelectorAll('input[type="password"]'), loginTotp];
const authCredentialInputs = [...authSecrets, byId('recovery-code')];
const channelList = byId('channels');
const channelSidebar = channelList.parentElement;
const channelSearch = byId('channel-search');
const channelUnreadFilter = byId('channel-unread-filter');
const channelPages = byId('channel-pages');
const channelPrevious = byId('channel-prev');
const channelNext = byId('channel-next');
const channelHeader = byId('channel-title').closest('header');
const history = byId('history');
const messages = byId('messages');
const older = byId('older');
const newer = byId('newer');
const historyJump = byId('history-jump');
const historySearchDialog = byId('history-search-dialog');
const withdrawalDialog = byId('withdrawal-dialog');
const reactionPicker = byId('reaction-picker');
const reactionChoices = byId('reaction-choices');
const reactionFeedback = byId('reaction-picker-status');
const messageEditDialog = byId('edit-message-dialog');
const messageEditInput = byId('edit-message-text');
const historySearchForm = byId('history-search-form');
const historySearchInput = byId('history-search-query');
const historySearchFrom = byId('history-search-from');
const historySearchThrough = byId('history-search-through');
const historySearchAuthor = byId('history-search-author');
const historySearchFields = [historySearchInput, historySearchFrom, historySearchThrough, historySearchAuthor];
const composer = byId('composer');
const checkSubmissions = byId('check-submissions');
const messageInput = byId('message');
const uploadSelection = byId('upload-selection');
const peopleDialog = byId('people-dialog');
const memberActionDialog = byId('member-action-dialog');
const accountSettings = byId('account-settings');
const privacyScreen = byId('privacy-screen');
const idleHide = byId('idle-hide');
const passwordForm = byId('password-form');
const passwordInputs = passwordForm.querySelectorAll('input');
const revokeForm = byId('session-revoke-form');
const issueDialog = byId('issue-dialog');
const adminConfirmationDialog = byId('admin-confirmation-dialog');
const peopleForm = byId('people-form');
const peopleOptions = byId('people-options');
const memberSearch = byId('member-search');
const memberPrevious = byId('member-prev');
const memberNext = byId('member-next');
const memberRetry = byId('member-retry');
const memberInvite = byId('open-people-invite');
const peopleSearch = byId('people-search');
const peopleCandidates = byId('people-candidates');
const adminSearch = byId('admin-search');
const adminSections = ['pending', 'registered'];
const adminRefresh = byId('admin-refresh');
const adminPageButtons = [adminRefresh, ...adminSections.flatMap(section => [byId(`${section}-prev`), byId(`${section}-next`)])];
const adminActions = new Map();
const resetCodeIssueNotices = new Map();
const resetCodeIssued = '前回の発行は完了しました。再発行すると、以前のコードは使えなくなります。';
const resetCodeIssueUnknown = '発行結果を確認できませんでした。再発行すると、以前のコードは使えなくなります。';
const adminUserStatuses = { pending: '承認待ち', approved: '承認済み', rejected: '却下済み', suspended: '利用停止中' };
const channelsPerPage = 50;
const inviteeLimit = 50;
const viewTimeout = 8000;
const privacyRetryDelay = 3000;
const maxPrivacyRetryDelay = 30_000;
const submissionTimeout = 15_000;
const fileSendTimeout = 120_000;
const dates = new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const auditDates = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'short', timeStyle: 'short' });
const retryTimes = new Intl.DateTimeFormat('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const withdrawnText = 'この投稿は取り消されました。';
const passwordChangeProgress = 'パスワードを変更しています…';
const logoutStorageKey = 'chat-pending-logout';
const sessionChangeKey = 'chat-session-change';
const manualPrivacyKey = 'chat-hidden-session';
const idleHideKey = 'chat-idle-hide';
const idleHideDelay = 5 * 60_000;
const drafts = new Map();
const pendingPeopleSubmissions = new Map();
const membershipOperations = new Map();
const historyViews = {
  text: { title: '履歴を検索', label: '本文・ファイル名', more: 'さらに以前を検索', retry: '検索結果を再取得' },
  files: { title: '共有ファイル', label: 'ファイル名で絞り込む', more: '以前のファイルを表示', retry: '共有ファイルを再取得' },
  pins: { title: '固定した投稿', label: '', more: '以前の固定した投稿を表示', retry: '固定した投稿を再取得' },
};
const authModes = {
  login: {
    title: 'ログイン', description: '職員アカウントで院内の連絡を確認できます。', submit: 'ログイン',
    uncertain: 'ログイン結果を確認できませんでした。接続を確認し、パスワードを入力し直してください。サイト管理者は新しい認証コードも入力してください。',
  },
  register: {
    title: '利用申請', description: '管理者の承認後にチャットを利用できます。', submit: '利用を申請する',
    uncertain: '申請結果を確認できませんでした。接続を確認して、同じ ID・氏名・パスワードで申請し直してください。',
  },
  reset: {
    title: 'パスワード再設定', description: '管理者から受け取った再設定コードを使います。', submit: '再設定する',
    uncertain: '再設定の結果を確認できませんでした。接続が戻ったら、新しいパスワードでログインをお試しください。',
  },
};
const accountEventLabels = {
  approve: '利用申請の承認', reject: '利用申請の却下', suspend: '利用停止', resume: '利用再開',
  issue_reset: '再設定コード発行', reset_password: 'パスワード再設定', change_password: 'パスワード変更',
  recover_admin: '管理者パスワード復旧',
};
const channelEventLabels = {
  create: 'チャンネルを作成', invite: '招待', leave: '退室', remove: '参加解除', transfer: '管理の引き継ぎ',
};

let account = null;
let currentLogoutTarget = null;
let pendingLogout = null;
let logoutRequest = null;
let closedLogoutTarget = null;
let privacyView = null;
let pageAway = false;
let hiddenSession = readHiddenSession();
let idleHideAt = 0;
let idleHideTimer = null;
let authMode = 'login';
let authBusy = false;
let restoreRequest = null;
let active = null;
let attachmentPreview = null;
let messageEdit = null;
let openReaction = null;
const reactionCountsByTrigger = new WeakMap();
let channelListSnapshot = { etag: null, items: [] };
let channelPage = 0;
let renderedChannels = '';
let visiblePage = 'chat';
let dialogState = null;
let memberConfirmation = null;
let syncing = false;
let adminDirectory = null;
let adminRequest = null;
let adminSearchTimer = null;
let latestAdminAction = null;
let accountEventsRequest = null;
let eventsBefore = null;
let issueTarget = null;
let adminConfirmation = null;
let historySearch = null;
let filePicker = null;
let sessionView = null;
let sessionRevocation = null;
let pendingSessionNotice = null;
let passwordChange = null;
let passwordChangeNotice = '';

class ApiError extends Error {
  constructor(code, { title, retryAfter } = {}) {
    const seconds = Number(retryAfter);
    let message = textErrors[code] ?? '操作を完了できませんでした。';
    if (Number.isInteger(seconds) && seconds > 0 && seconds <= 300) {
      if (code === 'rate') {
        const retryAt = retryTimes.format(Date.now() + seconds * 1000);
        message = `試行回数の上限に達しました。${retryAt}以降にもう一度お試しください。`;
      } else if (code === 'busy') {
        message = `処理が集中しています。${seconds}秒ほど待ってからお試しください。`;
      }
    }
    super(message);
    this.code = code;
    if (code === 'channel_title_changed' && typeof title === 'string') this.currentTitle = title;
  }
}

function uploadResponse(path, { method, headers, file, signal, onProgress }) {
  const request = new XMLHttpRequest();
  const abort = () => request.abort();
  let responseTimeout;
  return new Promise((resolve, reject) => {
    const fail = () => reject(new ApiError('network'));
    if (signal?.aborted) {
      fail();
      return;
    }
    request.upload.addEventListener('progress', event => onProgress?.(event.loaded, false));
    request.upload.addEventListener('load', () => {
      responseTimeout = setTimeout(abort, submissionTimeout);
      onProgress?.(file.size, true);
    });
    request.addEventListener('load', () => {
      if (!request.status) {
        fail();
        return;
      }
      const retryAfter = request.getResponseHeader('Retry-After');
      const responseHeaders = retryAfter === null ? undefined : { 'Retry-After': retryAfter };
      resolve(new Response(request.responseText || null, { status: request.status, headers: responseHeaders }));
    });
    for (const event of ['error', 'abort', 'timeout']) request.addEventListener(event, fail);
    request.open(method, path);
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
    signal?.addEventListener('abort', abort, { once: true });
    request.send(file);
  }).finally(() => {
    clearTimeout(responseTimeout);
    signal?.removeEventListener('abort', abort);
  });
}

async function api(path, { method = 'GET', payload, file, fileName, requestId, restore = false, signal, etag, onProgress,
  includeServerTime = false } = {}) {
  const accountAtRequest = account;
  const headers = {};
  if (method !== 'GET') headers['X-Chat-Request'] = '1';
  if (currentLogoutTarget) headers['X-Chat-Session'] = currentLogoutTarget;
  if (requestId) headers['Idempotency-Key'] = requestId;
  if (etag) headers['If-None-Match'] = etag;
  let body;
  if (file) {
    headers['Content-Type'] = 'application/octet-stream';
    headers['X-Chat-Filename'] = encodeURIComponent(fileName);
  } else if (payload !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(payload);
  }
  let response;
  try {
    response = file
      ? await uploadResponse(path, { method, headers, file, signal, onProgress })
      : await fetch(path, { method, headers, body, cache: 'no-store', signal });
  } catch {
    throw new ApiError('network');
  }
  if (etag && response.status === 304) return { data: null, etag };
  const result = await response.json().catch(() => null);
  if (signal?.aborted) throw new ApiError('network');
  if (!response.ok) {
    if ((result?.error === 'login' || result?.error === 'session_changed')
      && accountAtRequest && account === accountAtRequest && !restore) {
      closeChangedSession(result.error);
    }
    if (result?.error === 'channel' && accountAtRequest && account === accountAtRequest) {
      const id = Number(/^\/api\/channels\/(\d+)(?:\/|$)/.exec(path)?.[1]);
      if (Number.isSafeInteger(id)) forgetChannel(id, true);
    }
    throw new ApiError(result?.error ?? (response.status >= 500 ? 'server' : undefined), {
      title: result?.title,
      retryAfter: response.status === 429 ? response.headers.get('Retry-After') : undefined,
    });
  }
  if (!result) throw new ApiError('network');
  if (includeServerTime) return { data: result, serverTime: Date.parse(response.headers.get('Date')) };
  if (etag !== undefined) return { data: result, etag: response.headers.get('ETag') };
  return result;
}

async function apiWithTimeout(path, { signal, ...options } = {}, duration = viewTimeout) {
  const request = new AbortController();
  const abort = () => request.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, duration);
  try {
    return await api(path, { ...options, signal: request.signal });
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function status(node, message = '', success = false) {
  node.textContent = message;
  node.hidden = !message;
  node.classList.toggle('success', success);
}

function showBanner(message = '', confirmed = false) {
  status(byId('banner'), message, confirmed);
}

function closeChangedSession(code) {
  if (code === 'login' && passwordChange?.operator === account) {
    showPasswordSignIn(account.id, '変更結果を確認できませんでした。新しいパスワードでログインをお試しください。');
    return;
  }
  updateAccount(null);
  showBanner(textErrors[code]);
}

function showPasswordSignIn(id, message, confirmed = false) {
  updateAccount(null);
  showBanner();
  byId('user-id').value = id;
  status(authStatus, message, confirmed);
  if (!pageIsHidden()) byId('password').focus({ preventScroll: true });
}

function signalSessionChange(target) {
  if (!target) return;
  try {
    localStorage.setItem(sessionChangeKey, target);
    localStorage.removeItem(sessionChangeKey);
  } catch {
    // Authenticated requests still check which session the page is using.
  }
}

function readLogoutMarker() {
  try {
    const target = localStorage.getItem(logoutStorageKey);
    return /^[a-f0-9]{32}$/.test(target ?? '') ? target : null;
  } catch {
    return null;
  }
}

function storeLogoutMarker(target) {
  try {
    localStorage.setItem(logoutStorageKey, target);
  } catch {
    // The current page can still retry if browser storage is disabled.
  }
}

function removeLogoutMarker(target) {
  try {
    if (localStorage.getItem(logoutStorageKey) === target) localStorage.removeItem(logoutStorageKey);
  } catch {
    // The server has already confirmed this request.
  }
}

function readHiddenSession() {
  try {
    const target = sessionStorage.getItem(manualPrivacyKey);
    return /^[a-f0-9]{32}$/.test(target ?? '') ? target : null;
  } catch {
    return null;
  }
}

function setHiddenSession(target) {
  hiddenSession = target;
  try {
    if (target) sessionStorage.setItem(manualPrivacyKey, target);
    else sessionStorage.removeItem(manualPrivacyKey);
  } catch {
    // The current page can keep the screen hidden if storage is disabled.
  }
}

function readIdleHide(target) {
  if (!target) return 0;
  try {
    const setting = JSON.parse(sessionStorage.getItem(idleHideKey) ?? 'null');
    return setting?.target === target && Number.isFinite(setting.deadline) ? setting.deadline : 0;
  } catch {
    return 0;
  }
}

function saveIdleHide() {
  try {
    if (idleHideAt) sessionStorage.setItem(idleHideKey, JSON.stringify({ target: currentLogoutTarget, deadline: idleHideAt }));
    else sessionStorage.removeItem(idleHideKey);
  } catch {
    // The current page can still track inactivity if storage is disabled.
  }
}

function scheduleIdleHide() {
  clearTimeout(idleHideTimer);
  if (!idleHideAt || !currentLogoutTarget || hiddenSession) return;
  idleHideTimer = setTimeout(() => {
    if (!hideWhenIdle()) scheduleIdleHide();
  }, Math.max(0, idleHideAt - Date.now()));
}

function restartIdleHide() {
  idleHideAt = idleHide.checked && currentLogoutTarget ? Date.now() + idleHideDelay : 0;
  saveIdleHide();
  scheduleIdleHide();
}

function hideWhenIdle() {
  if (!idleHideAt || !currentLogoutTarget || hiddenSession || Date.now() < idleHideAt) return false;
  concealChat();
  return true;
}

function noteChatActivity(event) {
  if (!idleHideAt || !event.isTrusted || pageIsHidden() || privacyView) return;
  if (hideWhenIdle()) {
    event.stopImmediatePropagation();
    if (event.type !== 'wheel') event.preventDefault();
    return;
  }
  restartIdleHide();
}

function refreshAuthButtons() {
  const disabled = authBusy || pendingLogout !== null;
  for (const input of authInputs) input.readOnly = authBusy;
  authSubmit.disabled = pendingLogout !== null;
  authSubmit.setAttribute('aria-disabled', String(disabled));
  for (const mode of Object.keys(authModes)) byId(`${mode}-tab`).disabled = disabled;
  renderLogoutRetry();
}

function renderLogoutRetry() {
  const retry = byId('logout-retry');
  retry.hidden = pendingLogout === null;
  retry.setAttribute('aria-disabled', String(Boolean(logoutRequest)));
  retry.textContent = logoutRequest ? 'ログアウト確認中…' : 'ログアウトを再試行';
}

function cancelLogoutConfirmation() {
  logoutRequest?.abort();
  logoutRequest = null;
}

function enterPendingLogout(target) {
  if (pendingLogout === target) return;
  cancelLogoutConfirmation();
  restoreRequest?.abort();
  pendingLogout = target;
  closedLogoutTarget = target;
  if (account || hiddenSession) updateAccount(null);
  else clearCredentialDraft(authCredentialInputs);
  refreshAuthButtons();
  showBanner('チャット画面を閉じました。ログアウトを確認しています。');
}

function finishPendingLogout(target) {
  if (pendingLogout !== target) return;
  cancelLogoutConfirmation();
  const hadRetryFocus = document.activeElement === byId('logout-retry');
  pendingLogout = null;
  refreshAuthButtons();
  showBanner('ログアウトしました。', true);
  if (hadRetryFocus && !pageIsHidden()) byId('user-id').focus({ preventScroll: true });
}

function applySession(result, renewIdleHide = false) {
  const saved = readLogoutMarker();
  if (saved) enterPendingLogout(saved);
  if (pendingLogout) void confirmPendingLogout();
  else if (result.logoutTarget !== closedLogoutTarget) updateAccount(result.user, result.logoutTarget, renewIdleHide);
}

function requireSessionReply({ user, logoutTarget }) {
  if (typeof user?.id !== 'string' || !user.id || !['member', 'admin'].includes(user.role)
    || typeof logoutTarget !== 'string' || !/^[a-f0-9]{32}$/.test(logoutTarget)) throw new ApiError('network');
}

function validChannelDetails(channel) {
  return typeof channel?.title === 'string' && Boolean(channel.title.trim()) && typeof channel.canManage === 'boolean'
    && Number.isSafeInteger(channel.memberCount) && channel.memberCount >= 1;
}

function requireSessionChannel(channel) {
  if (channel !== null && !validChannelDetails(channel)) throw new ApiError('network');
}

async function confirmPendingLogout() {
  if (!pendingLogout || logoutRequest) return;
  const target = pendingLogout;
  const request = new AbortController();
  logoutRequest = request;
  renderLogoutRetry();
  showBanner('チャット画面を閉じました。ログアウトを確認しています。');
  const timeout = setTimeout(() => request.abort(), 5000);
  try {
    const result = await api('/api/logout/revoke', { method: 'POST', payload: { target }, signal: request.signal });
    if (logoutRequest !== request) return;
    if (result.ok !== true) throw new ApiError('network');
    removeLogoutMarker(target);
    const next = readLogoutMarker();
    if (next && next !== target) {
      enterPendingLogout(next);
      void confirmPendingLogout();
    } else finishPendingLogout(target);
  } catch (error) {
    if (logoutRequest === request) {
      showBanner(error.code === 'storage_full'
        ? 'チャット画面を閉じました。サーバーの空き容量が確保されるとログアウトを確認します。'
        : 'チャット画面を閉じました。接続が戻るとログアウトを確認します。');
    }
  } finally {
    clearTimeout(timeout);
    if (logoutRequest === request) {
      logoutRequest = null;
      renderLogoutRetry();
    }
  }
}

function clearCredentialDraft(inputs) {
  let cleared = false;
  for (const input of inputs) {
    if (!input.value) continue;
    input.value = '';
    cleared = true;
  }
  return cleared;
}

function authTab(mode) {
  authMode = mode;
  const registering = mode === 'register';
  const resetting = mode === 'reset';
  const settings = authModes[mode];
  for (const key of Object.keys(authModes)) byId(`${key}-tab`).setAttribute('aria-pressed', String(key === mode));
  byId('auth-title').textContent = settings.title;
  authSubmit.textContent = settings.submit;
  byId('auth-description').textContent = settings.description;
  byId('id-hint').hidden = !registering;
  byId('application-name-field').hidden = !registering;
  applicationName.disabled = !registering;
  applicationName.required = registering;
  if (!registering) applicationName.value = '';
  byId('password-hint').hidden = mode === 'login';
  byId('password-label').textContent = resetting ? '新しいパスワード' : 'パスワード';
  const password = byId('password');
  password.autocomplete = mode === 'login' ? 'current-password' : 'new-password';
  password.minLength = mode === 'login' ? 1 : 12;
  loginTotpField.hidden = mode !== 'login';
  loginTotpField.open = false;
  loginTotp.disabled = mode !== 'login';
  for (const [field, inputId] of [['reset-code-field', 'recovery-code'], ['reset-confirm-field', 'reset-confirm']]) {
    byId(field).hidden = !resetting;
    const input = byId(inputId);
    input.disabled = !resetting;
    input.required = resetting;
  }
  clearCredentialDraft(authCredentialInputs);
  status(authStatus);
}

function updateAccount(user, logoutTarget = null, renewIdleHide = false) {
  passwordChange = null;
  passwordChangeNotice = '';
  sessionRevocation = null;
  pendingSessionNotice = null;
  setPasswordChangeBusy(false);
  account = user;
  currentLogoutTarget = logoutTarget;
  idleHideAt = readIdleHide(logoutTarget);
  idleHide.checked = Boolean(idleHideAt);
  if (!idleHideAt || renewIdleHide) restartIdleHide();
  else scheduleIdleHide();
  closeFilePicker();
  for (const id of drafts.keys()) discardChannelDraft(id);
  pendingPeopleSubmissions.clear();
  membershipOperations.clear();
  closeChannel();
  if (accountSettings.open) accountSettings.close();
  resetAccountSettings();
  if (issueDialog.open) issueDialog.close();
  clearIssuedCode();
  visiblePage = 'chat';
  channelPage = 0;
  channelSearch.value = '';
  channelUnreadFilter.setAttribute('aria-pressed', 'false');
  updateChannelList([], null);
  clearAdminDirectory();
  adminActions.clear();
  resetCodeIssueNotices.clear();
  latestAdminAction = null;
  status(byId('admin-action-status'));
  invalidateAccountEvents();
  byId('account').hidden = !user;
  byId('auth').hidden = Boolean(user);
  byId('workspace').hidden = !user;
  byId('admin').hidden = true;
  byId('admin-link').hidden = user?.role !== 'admin';
  byId('account-id').textContent = user?.id ?? '';
  if (!user && hiddenSession) setHiddenSession(null);
  closePrivacyView();
  if (user) {
    showBanner();
    authForm.reset();
    byId('channel-list-status').hidden = false;
    byId('channel-list-status').textContent = '読み込み中…';
    if (pageIsHidden()) holdPrivateView();
    if (!hideWhenIdle() && !privacyView) void loadChannels();
  } else {
    authForm.reset();
    authTab('login');
  }
}

async function loadChannels() {
  if (!account || visiblePage !== 'chat' || syncing || privacyView) return;
  const owner = account;
  const channelAtRequest = active;
  const titleAtRequest = active?.title;
  const draftsAtRequest = new Map(drafts);
  const snapshot = channelListSnapshot;
  syncing = true;
  try {
    const result = await apiWithTimeout('/api/channels', { etag: snapshot.etag });
    if (account !== owner || privacyView || channelListSnapshot !== snapshot) return;
    requireChannelList(result.data);
    const items = result.data?.items ?? snapshot.items;
    const latest = active && active === channelAtRequest ? items.find(item => item.id === active.id) : null;
    if (result.data && latest && active.title !== titleAtRequest && active.title !== latest.title) {
      latest.title = active.title;
      result.etag = null;
    }
    applyChannelList(result, draftsAtRequest);
    if (active && active === channelAtRequest) {
      if (latest) {
        setMemberCount(latest.memberCount);
        setChannelManagement(active, latest.canManage);
        setChannelTitle(active, latest.title);
      } else forgetChannel(active.id, true);
    }
  } catch (error) {
    if (account !== owner || privacyView || channelListSnapshot !== snapshot) return;
    if (connectionFailed(error)) {
      showConnectionCheck();
      return;
    }
    const listStatus = byId('channel-list-status');
    listStatus.hidden = false;
    listStatus.textContent = error.message;
  } finally {
    syncing = false;
  }
}

function requireChannelList(data) {
  if (data === null) return;
  if (!Array.isArray(data.items)) throw new ApiError('network');
  const ids = new Set();
  for (const item of data.items) {
    if (!validChannelDetails(item) || !Number.isSafeInteger(item.id) || item.id < 1
      || typeof item.unread !== 'boolean' || ids.has(item.id)) throw new ApiError('network');
    ids.add(item.id);
  }
}

function applyChannelList({ data, etag }, draftsAtRequest) {
  const items = data?.items ?? channelListSnapshot.items;
  const listStatus = byId('channel-list-status');
  listStatus.hidden = items.length > 0;
  listStatus.textContent = '参加中のチャンネルはありません。';
  if (!data) return;
  const availableIds = new Set(items.map(item => item.id));
  for (const [id, draft] of draftsAtRequest) {
    if (!availableIds.has(id) && drafts.get(id) === draft) discardChannelDraft(id);
  }
  updateChannelList(items, etag);
}

function updateChannelList(items, etag) {
  channelListSnapshot = { etag, items };
  renderChannelList();
}

function channelButton(item) {
  const button = element('button', undefined, 'channel-item');
  button.type = 'button';
  button.dataset.id = item.id;
  button.setAttribute('aria-label', item.title);
  const hash = element('span', '#', 'channel-hash');
  hash.setAttribute('aria-hidden', 'true');
  button.append(hash, element('span', item.title, 'channel-name'));
  if (item.unread) {
    button.setAttribute('data-unread', '');
    button.setAttribute('aria-description', '未読のメッセージがあります');
    const badge = element('span', '未読', 'channel-unread');
    badge.setAttribute('aria-hidden', 'true');
    button.append(badge);
  }
  button.addEventListener('click', () => void openChannel(item));
  return button;
}

function channelEntryInView(entry) {
  const row = entry.getBoundingClientRect();
  const sidebar = channelSidebar.getBoundingClientRect();
  return row.bottom > sidebar.top && row.top < sidebar.bottom;
}

function focusAvailableChannelPage() {
  if (channelPages.hidden) channelUnreadFilter.focus();
  else (channelPrevious.disabled ? channelNext : channelPrevious).focus();
}

function renderChannelList(revealId, savedFocus) {
  const { items } = channelListSnapshot;
  const search = channelSearch.value.trim().toLocaleLowerCase('ja');
  const onlyUnread = channelUnreadFilter.getAttribute('aria-pressed') === 'true';
  const matches = search || onlyUnread
    ? items.filter(item => (!onlyUnread || item.unread) && (!search || item.title.toLocaleLowerCase('ja').includes(search)))
    : items;
  const focused = document.activeElement;
  const focusedId = savedFocus?.id ?? (channelList.contains(focused) ? Number(focused.dataset.id) : null);
  const targetId = revealId ?? focusedId;
  const index = targetId ? matches.findIndex(item => item.id === targetId) : -1;
  const lastPage = Math.max(0, Math.ceil(matches.length / channelsPerPage) - 1);
  const previousPage = channelPage;
  channelPage = index < 0 ? Math.min(channelPage, lastPage) : Math.floor(index / channelsPerPage);
  const start = channelPage * channelsPerPage;
  const visible = matches.slice(start, start + channelsPerPage);
  const key = JSON.stringify(visible.map(item => [item.id, item.title, item.memberCount, item.unread, item.canManage]));
  const changed = key !== renderedChannels;
  const focusedPosition = savedFocus?.position
    ?? (changed && focusedId && !revealId ? [...channelList.children].indexOf(focused) : -1);
  const keepFocusInView = savedFocus?.inView ?? (focusedPosition >= 0 && channelEntryInView(focused));
  if (changed) {
    renderedChannels = key;
    channelList.replaceChildren(...visible.map(channelButton));
    markActiveChannel();
  }
  channelPages.hidden = lastPage === 0;
  channelPrevious.disabled = channelPage === 0;
  channelNext.disabled = channelPage === lastPage;
  const range = byId('channel-page-range');
  const rangeText = lastPage === 0 ? '' : `${start + 1}–${start + visible.length} / ${matches.length}件`;
  if (range.textContent !== rangeText) range.textContent = rangeText;
  const feedback = byId('channel-search-status');
  feedback.hidden = (!search && !onlyUnread) || matches.length > 0 || items.length === 0;
  if (!feedback.hidden) {
    const message = onlyUnread
      ? (search ? '条件に一致する未読チャンネルはありません。' : '未読のチャンネルはありません。')
      : '一致するチャンネルはありません。';
    if (feedback.textContent !== message) feedback.textContent = message;
  }
  if (revealId || (focusedId && (changed || savedFocus))) {
    const entry = targetId && channelList.querySelector(`[data-id="${targetId}"]`);
    const neighbor = focusedPosition >= 0 && visible.length ? channelList.children[Math.min(focusedPosition, visible.length - 1)] : null;
    const target = entry || neighbor || channelUnreadFilter;
    const preserveScroll = target !== channelUnreadFilter && !revealId && channelPage === previousPage;
    target.focus({ preventScroll: preserveScroll });
    if (preserveScroll && keepFocusInView) target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  } else if (channelPages.contains(focused) && (channelPages.hidden || focused.disabled)) {
    focusAvailableChannelPage();
  }
}

function markActiveChannel() {
  for (const button of channelList.children) {
    button.setAttribute('aria-current', String(Number(button.dataset.id) === active?.id));
  }
}

function setMemberCount(number) {
  byId('channel-member-count').textContent = `メンバー ${number}人`;
}

function setChannelManagement(channel, canManage, { fromMemberPage = false } = {}) {
  if (active !== channel) return;
  const changed = channel.canManage !== canManage;
  channel.canManage = canManage;
  if (!canManage) channelJoin.closeManager(channel);
  byId('channel').dataset.canManage = String(canManage);
  const view = dialogState;
  if (!canManage && view?.channel === channel && (view.mode === 'events' || view.mode === 'rename')) {
    void openPeople('view', view.mode === 'events' ? '参加操作の履歴は現在のチャンネル管理者が閲覧できます。' : textErrors.forbidden);
  } else if (changed && !fromMemberPage && peopleDialog.open && view?.mode === 'view' && view.channel === channel) {
    invalidateMemberPage(view);
    void loadMemberPage(view);
  }
  const detail = historySearch;
  if (changed && historySearchDialog.open && detail?.channel === channel.id && detail.contextTarget) {
    if (canManage && !privacyView) void openHistoryContext(detail.contextTarget, detail.source);
    else renderPostActions(detail.context);
  }
}

function setChannelTitle(channel, title) {
  if (active !== channel || channel.title === title) return;
  channel.title = title;
  byId('channel-title').textContent = title;
  if (channel.ready && channel.draft.upload) byId('upload-target').textContent = `送信先 ${title}`;
  const { items } = channelListSnapshot;
  const entry = items.find(item => item.id === channel.id);
  if (entry && entry.title !== title) {
    updateChannelList(items.map(item => item === entry ? { ...item, title } : item), null);
  }
  const view = dialogState;
  if (view?.channel !== channel) return;
  closeMemberConfirmation();
  const help = byId('people-help');
  if (view.mode === 'events') help.textContent = title;
  if (view.mode === 'rename') help.textContent = `現在の名前 「${title}」`;
  if (view.mode === 'invite') {
    if (view.review) {
      view.review.title = title;
      help.textContent = `「${title}」 · ${view.review.invitees.length}人`;
    } else help.textContent = `「${title}」に招待する職員を選んでください。`;
  }
}

function closeChannel() {
  closeMessageEditor();
  closeReactionPicker();
  closeAttachmentPreview();
  composer.classList.remove('file-drop-target');
  active?.pollRequest?.abort();
  active?.olderRequest?.abort();
  interruptPreviousSubmissionCheck(active?.draft);
  active = null;
  if (peopleDialog.open) peopleDialog.close();
  clearPeople();
  if (historySearchDialog.open) historySearchDialog.close();
  clearHistorySearch();
  delete document.body.dataset.view;
  byId('channel').hidden = true;
  delete byId('channel').dataset.canManage;
  byId('empty-channel').hidden = false;
  byId('channel-title').textContent = '';
  byId('history-status').textContent = '';
  older.hidden = true;
  newer.hidden = true;
  historyJump.hidden = true;
  setHistoryNavigationBusy(false);
  olderFeedback();
  messages.replaceChildren();
  composer.hidden = true;
  messageInput.value = '';
  status(byId('channel-status'));
  byId('cancel-text-receipt').hidden = true;
  byId('view-sent-text').hidden = true;
  status(byId('previous-submission-status'));
  byId('cancel-previous-submission-check').hidden = true;
  renderPreviousReceiptPosts();
  byId('reply-draft').hidden = true;
  byId('reply-draft-author').textContent = '';
  byId('reply-draft-text').textContent = '';
  renderUploadProgress();
  byId('upload-name').textContent = '';
  byId('upload-target').textContent = '';
  byId('upload-selection').hidden = true;
  markActiveChannel();
}

function discardChannelDraft(id) {
  const draft = drafts.get(id);
  drafts.delete(id);
  draft?.attempt?.request?.abort();
  draft?.upload?.request?.abort();
  interruptPreviousSubmissionCheck(draft);
  for (const [key, attempt] of pendingPeopleSubmissions) {
    if (attempt.channelId === id) pendingPeopleSubmissions.delete(key);
  }
}

function focusChannelList() {
  (channelList.querySelector('button') ?? byId('create-channel')).focus();
}

function forgetChannel(id, notify) {
  discardChannelDraft(id);
  const { items } = channelListSnapshot;
  const remaining = items.filter(item => item.id !== id);
  if (remaining.length !== items.length) {
    updateChannelList(remaining, null);
    byId('channel-list-status').hidden = remaining.length > 0;
    byId('channel-list-status').textContent = '参加中のチャンネルはありません。';
  }
  if (active?.id !== id) return;
  closeChannel();
  if (notify) showBanner(textErrors.channel_left);
  focusChannelList();
}

async function openChannel(item) {
  if (active?.id === item.id) return;
  if (byId('banner').textContent === textErrors.channel_left) showBanner();
  closeChannel();
  if (!drafts.has(item.id)) drafts.set(item.id, { text: '', previousSubmissions: [] });
  const channel = {
    id: item.id, title: item.title, draft: drafts.get(item.id), first: 0, last: 0, readThrough: 0,
    ready: false, pollRequest: null, olderRequest: null, markingRead: false, moreNewer: false, previewLatest: false,
    withdrawn: new Set(), withdrawalsThrough: 0, changesThrough: 0, messageChanges: new Map(),
  };
  active = channel;
  markActiveChannel();
  document.body.dataset.view = 'channel';
  byId('empty-channel').hidden = true;
  byId('channel').hidden = false;
  setChannelManagement(channel, Boolean(item.canManage));
  byId('channel-title').textContent = item.title;
  setMemberCount(item.memberCount);
  byId('history-status').textContent = '履歴を読み込み中…';
  await refreshMessages(channel);
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
}

function attachmentUrl(item, channelId, preview = false) {
  const query = new URLSearchParams();
  if (currentLogoutTarget) query.set('session', currentLogoutTarget);
  if (preview) query.set('preview', '1');
  return `/api/channels/${channelId}/files/${item.id}${query.size ? `?${query}` : ''}`;
}

function attachmentLink(item, channelId, label = item.filename) {
  const link = element('a', label);
  link.href = attachmentUrl(item, channelId);
  link.download = item.filename;
  return link;
}

function closeAttachmentPreview(container) {
  if (!attachmentPreview || (container && !container.contains(attachmentPreview.details))) return;
  const { details, media, panel } = attachmentPreview;
  attachmentPreview = null;
  media.removeAttribute('src');
  if (media instanceof HTMLMediaElement) media.load();
  panel.replaceChildren();
  details.open = false;
}

function attachmentImage(item, channelId) {
  const image = element('img', undefined, 'attachment-preview-media');
  image.alt = item.filename;
  image.loading = 'lazy';
  image.decoding = 'async';
  image.addEventListener('error', () => image.replaceWith(
    element('p', '画像を表示できません。ファイル名のリンクから保存できます。', 'form-status'),
  ), { once: true });
  image.src = attachmentUrl(item, channelId, true);
  return image;
}

function attachmentPreviewNode(item, channelId, type) {
  const kind = type.split('/')[0];
  if (kind === 'image') return attachmentImage(item, channelId);
  const details = element('details', undefined, 'attachment-preview');
  const summary = element('summary', 'プレビュー');
  summary.setAttribute('aria-label', `${item.filename}のプレビュー`);
  const panel = element('div');
  details.append(summary, panel);
  details.addEventListener('toggle', () => {
    if (!details.open) {
      closeAttachmentPreview(details);
      return;
    }
    if (!details.isConnected || active?.id !== channelId || privacyView || pageIsHidden()) {
      details.open = false;
      return;
    }
    if (attachmentPreview?.details === details) return;
    closeAttachmentPreview();
    const media = element(kind, undefined, 'attachment-preview-media');
    media.controls = true;
    media.preload = 'metadata';
    media.setAttribute('aria-label', item.filename);
    if (kind === 'video') media.playsInline = true;
    attachmentPreview = { details, media, panel };
    media.addEventListener('error', () => {
      if (attachmentPreview?.media !== media) return;
      const feedback = element('p', 'プレビューできません。ファイル名のリンクから保存できます。', 'form-status');
      feedback.setAttribute('role', 'status');
      panel.replaceChildren(feedback);
    }, { once: true });
    panel.append(media);
    media.src = attachmentUrl(item, channelId, true);
  });
  return details;
}

function isWithdrawn(item) {
  return (item.text === null && item.filename === null) || active?.withdrawn.has(item.id);
}

function replyText(item) {
  if (isWithdrawn(item)) return withdrawnText;
  if (item.filename) return `添付 ${item.filename}`;
  const text = item.text ?? '';
  return text.length > 120 ? `${text.slice(0, 120)}…` : text;
}

function chooseReply(item, channelId, row) {
  if (!active?.ready || active.id !== channelId || isWithdrawn(item)) return;
  if (historySearchDialog.open) historySearchDialog.close();
  if (peopleDialog.open) peopleDialog.close();
  const text = row.querySelector('.message-text')?.textContent ?? item.text;
  active.draft.reply = { id: item.id, author: item.author, excerpt: replyText({ ...item, text }), editVersion: Number(row.dataset.editVersion) || 0 };
  renderComposer(active);
  messageInput.focus();
}

function authorSearchButton(id, channelId, memberView) {
  const button = element('button', id, 'author-search');
  button.type = 'button';
  const label = `${id}の投稿を検索`;
  button.setAttribute('aria-label', label);
  button.addEventListener('click', () => {
    if (active?.id !== channelId || privacyView || pageIsHidden()) return;
    openHistoryMode('text', id, memberView ? { state: memberView, id, label } : null);
  });
  return button;
}

function positionReactionPicker() {
  if (!openReaction || !reactionPicker.open) return;
  const viewport = window.visualViewport;
  const left = viewport?.offsetLeft ?? 0;
  const top = viewport?.offsetTop ?? 0;
  const width = viewport?.width ?? document.documentElement.clientWidth;
  const height = viewport?.height ?? document.documentElement.clientHeight;
  const gap = 8;
  const right = left + width;
  const bottom = top + height;
  reactionPicker.style.maxWidth = `${Math.max(0, width - 2 * gap)}px`;
  reactionPicker.style.maxHeight = `${Math.max(0, height - 2 * gap)}px`;
  const trigger = openReaction.trigger.getBoundingClientRect();
  const picker = reactionPicker.getBoundingClientRect();
  const above = trigger.top - gap - picker.height;
  const below = trigger.bottom + gap;
  const preferredTop = above >= top + gap ? above : below;
  reactionPicker.style.left = `${Math.max(left + gap, Math.min(trigger.left, right - gap - picker.width))}px`;
  reactionPicker.style.top = `${Math.max(top + gap, Math.min(preferredTop, bottom - gap - picker.height))}px`;
}

function closeReactionPicker(container) {
  if (!openReaction || (container && !container.contains(openReaction.trigger))) return;
  const { trigger } = openReaction;
  openReaction = null;
  trigger.setAttribute('aria-expanded', 'false');
  if (reactionPicker.open) reactionPicker.close();
}

function renderReactionPicker() {
  const state = openReaction;
  if (!state) return;
  const counts = reactionCountsByTrigger.get(state.trigger);
  for (const button of reactionChoices.children) {
    const kind = button.dataset.reaction;
    const entry = counts?.get(kind);
    button.textContent = entry ? `${reactions[kind].emoji} ${entry.count}` : reactions[kind].emoji;
    button.setAttribute('aria-pressed', String(entry?.mine ?? false));
    button.setAttribute('aria-disabled', String(Boolean(state.pending)));
  }
  positionReactionPicker();
}

async function chooseReaction(kind) {
  const state = openReaction;
  if (!state || state.pending || active !== state.channel || privacyView || pageIsHidden()) return;
  const { channel, id, trigger } = state;
  const selected = !reactionCountsByTrigger.get(trigger)?.get(kind)?.mine;
  state.pending = true;
  status(reactionFeedback);
  renderReactionPicker();
  try {
    const { activity } = await apiWithTimeout(`/api/channels/${channel.id}/reactions/${id}`, {
      method: 'PUT', payload: { kind, selected },
    }, submissionTimeout);
    if (activity !== null && !validMessageChange(activity)) throw new ApiError('network');
    if (activity && active === channel && !privacyView) applyMessageChanges(channel, [activity]);
    if (openReaction === state) closeReactionPicker();
  } catch (error) {
    if (openReaction === state) status(reactionFeedback, error.message);
  } finally {
    if (openReaction === state) {
      state.pending = false;
      renderReactionPicker();
    }
  }
}

for (const [kind, { emoji, label }] of Object.entries(reactions)) {
  const button = element('button', emoji, 'reaction-choice');
  button.type = 'button';
  button.dataset.reaction = kind;
  button.setAttribute('aria-label', label);
  button.addEventListener('click', () => void chooseReaction(kind));
  reactionChoices.append(button);
}

byId('close-reaction-picker').addEventListener('click', () => closeReactionPicker());
reactionPicker.addEventListener('cancel', event => {
  event.preventDefault();
  closeReactionPicker();
});
reactionPicker.addEventListener('click', event => {
  if (event.target !== reactionPicker) return;
  const { left, right, top, bottom } = reactionPicker.getBoundingClientRect();
  if (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom) closeReactionPicker();
});

function reactionControls(id, channelId) {
  const trigger = element('button', 'リアクション', 'message-reactions');
  trigger.type = 'button';
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', reactionPicker.id);
  trigger.addEventListener('click', () => {
    const channel = active;
    if (channel?.id !== channelId || channel.withdrawn.has(id) || privacyView || pageIsHidden()) return;
    openReaction = { channel, id, trigger };
    trigger.setAttribute('aria-expanded', 'true');
    status(reactionFeedback);
    renderReactionPicker();
    reactionPicker.showModal();
    positionReactionPicker();
  });
  return trigger;
}

function renderMessageActivity(row, activity, text) {
  if (!activity || row.querySelector('.withdrawn') || activity.revision <= (Number(row.dataset.messageRevision) || 0)) return;
  row.dataset.messageRevision = activity.revision;
  row.dataset.editVersion = activity.editVersion;
  const body = row.querySelector('.message-text');
  if (body && typeof text === 'string' && body.textContent !== text) body.textContent = text;
  row.querySelector('.edited-label').hidden = !activity.editVersion;
  const trigger = row.querySelector('.message-reactions');
  const counts = new Map(activity.reactions.map(reaction => [reaction.kind, reaction]));
  reactionCountsByTrigger.set(trigger, counts);
  trigger.textContent = ['リアクション', ...activity.reactions.map(({ kind, count }) => `${reactions[kind].emoji} ${count}`)].join(' ');
  if (openReaction?.trigger === trigger) renderReactionPicker();
}

function closeMessageEditor() {
  messageEdit?.request?.abort();
  messageEdit = null;
  if (messageEditDialog.open) messageEditDialog.close();
  messageEditInput.value = '';
}

function openMessageEditor(row, channelId) {
  const channel = active;
  const body = row.querySelector('.message-text');
  if (channel?.id !== channelId || !body || privacyView || pageIsHidden()) return;
  messageEdit = { channel, id: Number(row.dataset.messageId), version: Number(row.dataset.editVersion) || 0 };
  messageEditInput.value = body.textContent;
  messageEditInput.readOnly = false;
  byId('save-message-edit').disabled = false;
  status(byId('edit-message-status'));
  messageEditDialog.showModal();
  messageEditInput.focus();
}

byId('cancel-message-edit').addEventListener('click', closeMessageEditor);
messageEditDialog.addEventListener('close', () => {
  if (!messageEditDialog.open) closeMessageEditor();
});
byId('edit-message-form').addEventListener('submit', async event => {
  event.preventDefault();
  const edit = messageEdit;
  if (!edit || edit.request || active !== edit.channel || privacyView || pageIsHidden()) return;
  const text = messageEditInput.value.trim();
  const feedback = byId('edit-message-status');
  if (!text) {
    status(feedback, textErrors.message);
    return;
  }
  const request = new AbortController();
  edit.request = request;
  messageEditInput.readOnly = true;
  byId('save-message-edit').disabled = true;
  status(feedback, '保存中…', true);
  try {
    const { activity } = await apiWithTimeout(`/api/channels/${edit.channel.id}/messages/${edit.id}`, {
      method: 'PATCH', payload: { text, version: edit.version }, signal: request.signal,
    }, submissionTimeout);
    if (activity !== null && !validMessageChange(activity)) throw new ApiError('network');
    if (messageEdit !== edit) return;
    if (activity) applyMessageChanges(edit.channel, [activity]);
    closeMessageEditor();
  } catch (error) {
    if (messageEdit === edit && !request.signal.aborted) status(feedback, error.message);
  } finally {
    if (messageEdit === edit) {
      edit.request = null;
      messageEditInput.readOnly = false;
      byId('save-message-edit').disabled = false;
    }
  }
});

function messageNode(item, channelId, inContext = false) {
  const row = element('article', undefined, item.author === account.id ? 'message-row mine' : 'message-row');
  row.dataset.messageId = item.id;
  const meta = element('div', undefined, 'message-meta');
  const time = element('time', dates.format(item.createdAt));
  time.dateTime = new Date(item.createdAt).toISOString();
  meta.append(inContext ? element('strong', item.author) : authorSearchButton(item.author, channelId), time);
  const content = element('div', undefined, 'bubble');
  row.append(meta, content);
  if (isWithdrawn(item)) {
    showWithdrawnRow(row);
    return row;
  }
  const action = element('button', '返信', 'reply-action');
  action.type = 'button';
  action.setAttribute('aria-label', `${item.author}の投稿に返信`);
  action.addEventListener('click', () => chooseReply(item, channelId, row));
  const edited = element('span', '編集済み', 'edited-label');
  edited.hidden = true;
  meta.append(edited, action);
  if (item.text !== null && item.author === account.id) {
    const edit = element('button', '編集', 'reply-action');
    edit.type = 'button';
    edit.setAttribute('aria-label', 'この投稿を編集');
    edit.addEventListener('click', () => openMessageEditor(row, channelId));
    meta.append(edit);
  }
  if (!inContext) {
    const details = element('button', '詳細', 'reply-action post-details');
    details.type = 'button';
    details.setAttribute('aria-label', `${item.author}の投稿の詳細`);
    details.addEventListener('click', () => openPostContext(item.id, channelId, '投稿の詳細'));
    meta.append(details);
  }
  if (item.reply) {
    const parent = active?.messageChanges.get(item.reply.id);
    const reply = parent && parent.editVersion > (item.reply.editVersion ?? 0)
      ? { ...item.reply, text: parent.text, editVersion: parent.editVersion } : item.reply;
    const preview = element(inContext ? 'div' : 'button', undefined, 'reply-preview');
    preview.dataset.replyTo = reply.id;
    preview.dataset.editVersion = reply.editVersion ?? 0;
    preview.append(element('strong', `${reply.author}への返信`), element('span', replyText(reply)));
    if (!inContext) {
      preview.type = 'button';
      preview.setAttribute('aria-label', `${item.reply.author}の元の投稿を表示`);
      preview.addEventListener('click', () => openPostContext(item.reply.id, channelId, '元の投稿'));
    }
    content.append(preview);
  }
  if (item.text !== null) content.append(element('span', item.text, 'message-text'));
  if (item.filename !== null) {
    content.append(attachmentLink(item, channelId), element('span', formatSize(item.filesize), 'file-size'));
    const type = attachmentPreviewType(item.filename);
    if (type) content.append(attachmentPreviewNode(item, channelId, type));
  }
  content.append(reactionControls(item.id, channelId));
  const cached = active?.messageChanges.get(item.id);
  if (cached && cached.revision > (item.activity?.revision ?? 0)) renderMessageActivity(row, cached, cached.text);
  else renderMessageActivity(row, item.activity, item.text);
  return row;
}

function showWithdrawnRow(row) {
  closeReactionPicker(row);
  closeAttachmentPreview(row);
  if (messageEdit?.id === Number(row.dataset.messageId)) closeMessageEditor();
  const bubble = row.querySelector('.bubble');
  bubble.textContent = withdrawnText;
  bubble.classList.add('withdrawn');
  for (const action of row.querySelectorAll('.reply-action')) action.remove();
}

function configureHistoryMode(mode) {
  const view = historyViews[mode];
  byId('history-search-title').textContent = view.title;
  byId('history-search-label').textContent = view.label;
  for (const key of Object.keys(historyViews)) byId(`history-mode-${key}`).setAttribute('aria-pressed', String(key === mode));
  byId('history-search-more').textContent = view.more;
  byId('history-results-retry').textContent = view.retry;
  byId('history-search-back').textContent = mode === 'pins' ? '← 固定した投稿に戻る' : '← 検索結果に戻る';
  historySearchForm.hidden = mode === 'pins';
}

function clearHistorySearch({ keepFilters = false } = {}) {
  historySearch?.request?.abort();
  historySearch?.contextRequest?.abort();
  historySearch = null;
  if (!keepFilters) {
    historySearchForm.reset();
    byId('history-date-filter').open = false;
  }
  for (const input of historySearchFields) input.readOnly = false;
  byId('history-search-list').replaceChildren();
  closeReactionPicker(byId('history-context-messages'));
  closeAttachmentPreview(byId('history-context-messages'));
  byId('history-context-messages').replaceChildren();
  for (const id of ['history-search-submit', 'history-search-more', 'history-results-retry']) {
    byId(id).setAttribute('aria-disabled', 'false');
  }
  byId('history-search-submit').textContent = '検索';
  byId('history-search-more').hidden = true;
  byId('history-results-retry').hidden = true;
  byId('history-context-retry').hidden = true;
  byId('history-search-results').hidden = false;
  byId('history-search-context').hidden = true;
  byId('history-search-back').hidden = false;
  renderPostActions(null);
  status(byId('history-search-status'));
  status(byId('history-context-status'));
  configureHistoryMode('text');
}

function openPostContext(id, channelId, title) {
  if (active?.id !== channelId) return;
  clearHistorySearch();
  historySearch = { channel: channelId, direct: true, contextTitle: title === '元の投稿' ? title : '選択した投稿' };
  byId('history-search-title').textContent = title;
  historySearchDialog.showModal();
  void openHistoryContext(id);
}

function openHistoryMode(mode, author = '', memberOrigin = null) {
  const channel = active?.id;
  if (!channel || (!author && historySearchDialog.open && historySearch?.mode === mode)) return;
  const keepFilters = !author && historySearchDialog.open && historySearch?.channel === channel && Boolean(historySearch.mode);
  if (keepFilters) memberOrigin = historySearch.memberOrigin;
  clearHistorySearch({ keepFilters });
  historySearch = { channel, before: null, mode, memberOrigin };
  configureHistoryMode(mode);
  if (author) {
    historySearchAuthor.value = author;
    byId('history-date-filter').open = true;
  }
  if (!historySearchDialog.open) historySearchDialog.showModal();
  if (mode === 'text' && !historySearchFields.some(input => input.value.trim())) historySearchInput.focus();
  else {
    byId(`history-mode-${mode}`).focus();
    void searchHistory();
  }
}

function searchExcerpt(text, query) {
  const found = text.toLowerCase().indexOf(query.toLowerCase());
  const start = Math.max(0, found - 32);
  const end = start + 150;
  return `${start ? '…' : ''}${text.slice(start, end)}${text.length > end ? '…' : ''}`;
}

function searchHit(item, state) {
  const row = element('li');
  row.dataset.searchId = item.id;
  const version = item.activity?.editVersion ?? item.editVersion ?? 0;
  const cached = active?.messageChanges.get(item.id);
  const useCached = cached && cached.editVersion > version;
  row.dataset.editVersion = useCached ? cached.editVersion : version;
  const button = element('button', undefined, 'search-hit');
  button.type = 'button';
  const text = item.filename ?? (useCached ? cached.text : item.text) ?? '';
  const excerpt = searchExcerpt(text, state.filters.query);
  const label = item.filename === null ? excerpt : `添付 ${excerpt}`;
  const byline = `${item.author} · ${dates.format(item.createdAt)}`;
  const filesOnly = state.mode === 'files';
  button.append(element('span', filesOnly ? `${byline} · ${formatSize(item.filesize)}` : byline, 'message-meta'),
    element('span', filesOnly ? item.filename : label, 'search-excerpt'));
  button.addEventListener('click', () => void openHistoryContext(item.id, button));
  row.append(button);
  if (filesOnly) {
    row.className = 'search-file';
    const link = attachmentLink(item, state.channel, 'ダウンロード');
    link.className = 'button secondary';
    link.setAttribute('aria-label', `${item.filename}をダウンロード`);
    row.append(link);
  }
  return row;
}

function searchDateBoundary(value, nextDay = false) {
  if (!value) return null;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(0);
  date.setFullYear(year, month - 1, day + Number(nextDay));
  return date.setHours(0, 0, 0, 0);
}

function historySearchPosition(cursor, byTime) {
  if (cursor === null) return null;
  const position = byTime ? cursor : { id: cursor };
  if (!Number.isSafeInteger(position?.id) || position.id < 1
    || (byTime && (!Number.isSafeInteger(position.createdAt) || Math.abs(position.createdAt) > 8_640_000_000_000_000))) {
    throw new ApiError('network');
  }
  return position;
}

function earlierSearchPosition(item, boundary, byTime) {
  return byTime && item.createdAt !== boundary.createdAt ? item.createdAt < boundary.createdAt : item.id < boundary.id;
}

function requireSearchPage({ items, before }, cursor, { byTime, filesOnly, seen }) {
  if (!Array.isArray(items)) throw new ApiError('network');
  let upper = historySearchPosition(cursor, byTime);
  const lower = historySearchPosition(before, byTime);
  if (upper && lower && !earlierSearchPosition(lower, upper, byTime)) throw new ApiError('network');
  for (const item of items) {
    if (!validHistoryItem(item) || seen.has(item.id)
      || (filesOnly && (!item.filename || !Number.isSafeInteger(item.filesize) || item.filesize < 0))
      || (upper && !earlierSearchPosition(item, upper, byTime)) || (lower && earlierSearchPosition(item, lower, byTime))) {
      throw new ApiError('network');
    }
    seen.add(item.id);
    upper = item;
  }
}

async function searchHistory({ older = false, reuseFilters = false, retrying = false } = {}) {
  const state = historySearch;
  if (!state || state.request || privacyView || pageIsHidden() || (older && !state.before)) return;
  const fixed = state.mode === 'pins';
  const filesOnly = state.mode === 'files';
  const filters = older || reuseFilters ? state.filters : {
    query: fixed ? '' : historySearchInput.value.trim(),
    from: fixed ? null : searchDateBoundary(historySearchFrom.value),
    until: fixed ? null : searchDateBoundary(historySearchThrough.value, true),
    author: fixed ? null : historySearchAuthor.value.trim() || null,
  };
  const { query, from, until, author } = filters;
  const byDate = from !== null || until !== null;
  const feedback = byId('history-search-status');
  if (Number.isNaN(from) || Number.isNaN(until) || (from !== null && until !== null && from >= until)) {
    status(feedback, textErrors.search_dates);
    return;
  }
  if (!query && !byDate && !author && state.mode === 'text') {
    status(feedback, '検索語、日付、投稿者 ID のいずれかを指定してください。');
    return;
  }
  const list = byId('history-search-list');
  const more = byId('history-search-more');
  const submit = byId('history-search-submit');
  const retry = byId('history-results-retry');
  const modeButton = byId(`history-mode-${state.mode}`);
  submit.textContent = '検索';
  more.textContent = historyViews[state.mode].more;
  retry.hidden = !retrying;
  if (!older) {
    state.filters = filters;
    state.before = null;
    list.replaceChildren();
    more.hidden = true;
  }
  const request = new AbortController();
  state.request = request;
  for (const button of [submit, more, retry]) button.setAttribute('aria-disabled', 'true');
  for (const input of historySearchFields) input.readOnly = true;
  status(feedback, fixed ? '読み込み中…' : '検索中…', true);
  const firstNewResult = list.childElementCount;
  try {
    let found = false;
    const seen = new Set(Array.from(list.children, row => Number(row.dataset.searchId)));
    // Skip empty pages within a bounded portion of the history.
    for (let page = 0; page < 4; page++) {
      const base = `/api/channels/${state.channel}`;
      const before = state.before;
      const payload = { ...filters, before: before ?? undefined, filesOnly };
      const data = fixed
        ? await apiWithTimeout(`${base}/pins${before ? `?before=${before}` : ''}`, { signal: request.signal })
        : await apiWithTimeout(`${base}/search`, { method: 'POST', payload, signal: request.signal });
      if (historySearch !== state || !historySearchDialog.open || request.signal.aborted) return;
      requireSearchPage(data, before, { byTime: byDate || Boolean(author), filesOnly, seen });
      const items = data.items.filter(item => !isWithdrawn(item));
      found = items.length > 0;
      if (found) list.append(...items.map(item => searchHit(item, state)));
      state.before = data.before;
      if (found || state.before === null || fixed) break;
    }
    if (document.activeElement === retry || (document.activeElement === more && state.before === null)) {
      const result = state.reloadResults ? null : list.children[firstNewResult]?.querySelector('.search-hit');
      (result ?? modeButton).focus();
    }
    retry.hidden = true;
    more.hidden = state.before === null;
    let message = '';
    if (!found) {
      if (fixed) message = list.children.length ? '' : '固定した投稿はありません。';
      else if (state.before) message = filesOnly ? 'この範囲に一致するファイルはありません。' : 'この範囲に一致する投稿はありません。';
      else if (older && list.children.length) message = 'さらに以前の一致はありません。';
      else if (filesOnly) message = query || byDate || author ? '一致するファイルはありません。' : '共有されたファイルはありません。';
      else message = '一致する投稿はありません。';
    }
    status(feedback, message, true);
  } catch (error) {
    if (historySearch === state && !request.signal.aborted) {
      status(feedback, error.message);
      if (connectionFailed(error)) {
        if (state.before !== null) {
          more.textContent = '以前の結果を再取得';
          more.hidden = false;
          if (document.activeElement === retry) more.focus();
          retry.hidden = true;
        } else if (fixed || reuseFilters) retry.hidden = false;
        else submit.textContent = '検索を再試行';
      } else {
        if (document.activeElement === retry) modeButton.focus();
        retry.hidden = true;
      }
    }
  } finally {
    if (historySearch === state && state.request === request) {
      state.request = null;
      for (const button of [submit, more, retry]) button.setAttribute('aria-disabled', 'false');
      for (const input of historySearchFields) input.readOnly = false;
      if (state.reloadResults) refreshHistoryResults(state);
    }
  }
}

function canPinPost(context) {
  return Boolean(context?.canManage && active?.canManage && historySearch?.channel === active.id
    && !privacyView && !pageIsHidden());
}

function renderPostActions(context) {
  const button = byId('history-context-pin');
  button.hidden = !canPinPost(context);
  button.disabled = Boolean(context?.updating);
  button.textContent = context?.pinned ? '固定を解除' : '固定する';
  const withdraw = byId('history-context-withdraw');
  withdraw.hidden = !context?.canWithdraw;
  withdraw.disabled = Boolean(context?.updating);
  if (withdrawalDialog.open && (withdraw.hidden || withdraw.disabled)) withdrawalDialog.close();
}

async function openHistoryContext(id, source, { returnFocus, retrying = false } = {}) {
  const state = historySearch;
  if (!state || privacyView || pageIsHidden()) return;
  if (state.contextTarget !== id) {
    state.postCheck = null;
    state.returnFocus = null;
  }
  if (returnFocus?.state === state && returnFocus.id === id) state.returnFocus = returnFocus;
  const check = state.postCheck;
  const checkLabel = check === 'withdrawal' ? '取り消し結果' : '固定状態';
  state.contextRequest?.abort();
  const request = new AbortController();
  state.contextRequest = request;
  state.context = null;
  renderPostActions(null);
  state.source = source;
  state.contextTarget = id;
  const content = byId('history-context-messages');
  const feedback = byId('history-context-status');
  const retry = byId('history-context-retry');
  retry.textContent = check ? `${checkLabel}を再確認` : '前後の投稿を再取得';
  retry.hidden = !retrying;
  retry.setAttribute('aria-disabled', String(retrying));
  closeReactionPicker(content);
  closeAttachmentPreview(content);
  content.replaceChildren();
  byId('history-search-results').hidden = true;
  byId('history-search-context').hidden = false;
  byId('history-search-back').hidden = Boolean(state.direct);
  const fallback = byId(state.direct ? 'close-history-search' : 'history-search-back');
  if (!retrying) fallback.focus();
  status(feedback, check ? `${checkLabel}を確認しています…` : '前後の投稿を読み込み中…', true);
  try {
    const { items, pinned, canManage } = await apiWithTimeout(`/api/channels/${state.channel}/messages?around=${id}`, {
      signal: request.signal,
    });
    if (historySearch !== state || request.signal.aborted) return;
    if (!Array.isArray(items) || typeof pinned !== 'boolean' || typeof canManage !== 'boolean') {
      throw new ApiError('network');
    }
    const selectedItem = items.find(item => item?.id === id);
    if (!selectedItem || typeof selectedItem.author !== 'string'
      || (selectedItem.text !== null && typeof selectedItem.text !== 'string')
      || (selectedItem.filename !== null && typeof selectedItem.filename !== 'string')) {
      throw new ApiError('network');
    }
    let selected;
    for (const item of items) {
      const row = messageNode(item, state.channel, true);
      if (item === selectedItem) {
        row.classList.add('search-focus');
        row.setAttribute('aria-label', state.contextTitle ?? '検索で選択した投稿');
        selected = row;
      }
      content.append(row);
    }
    selected.scrollIntoView({ block: 'center' });
    const withdrawn = isWithdrawn(selectedItem);
    state.context = { id, pinned, canManage: !withdrawn && canManage,
      canWithdraw: !withdrawn && selectedItem.author === account.id };
    if (withdrawn && active?.id === state.channel) applyWithdrawals(active, [id]);
    renderPostActions(state.context);
    const retryHadFocus = document.activeElement === retry;
    if (retryHadFocus) fallback.focus();
    retry.hidden = true;
    if (state.returnFocus && (!retrying || retryHadFocus) && document.activeElement === fallback) {
      const saved = state.returnFocus;
      const target = saved.control ?? content.querySelector(`[data-message-id="${saved.item}"] ${saved.selector}`);
      if (target && !target.hidden && !target.matches(':disabled, [aria-disabled="true"]')) target.focus();
    }
    state.returnFocus = null;
    state.postCheck = null;
    if (withdrawn) status(feedback, withdrawnText, true);
    else if (check === 'pin') status(feedback, pinned ? 'この投稿は現在、固定されています。' : 'この投稿は現在、固定されていません。', true);
    else if (check === 'withdrawal') status(feedback, '取り消し結果を受け取れませんでした。投稿は現在も表示されています。');
    else status(feedback);
  } catch (error) {
    if (historySearch === state && !request.signal.aborted) {
      const canRetry = connectionFailed(error);
      status(feedback, check && canRetry ? `${checkLabel}を確認できませんでした。` : error.message);
      if (!canRetry && document.activeElement === retry) fallback.focus();
      retry.hidden = !canRetry;
    }
  } finally {
    if (historySearch === state && state.contextRequest === request) {
      state.contextRequest = null;
      retry.setAttribute('aria-disabled', 'false');
    }
  }
}

async function changePin() {
  const state = historySearch;
  const context = state?.context;
  if (!canPinPost(context) || context.updating) return;
  const pin = !context.pinned;
  context.updating = true;
  renderPostActions(context);
  const feedback = byId('history-context-status');
  status(feedback, pin ? '投稿を固定しています…' : '固定を解除しています…', true);
  try {
    const result = await apiWithTimeout(`/api/channels/${state.channel}/pins/${context.id}`, {
      method: pin ? 'PUT' : 'DELETE',
    }, submissionTimeout);
    if (result.ok !== true) throw new ApiError('network');
    if (historySearch !== state) return;
    if (state.mode === 'pins') refreshHistoryResults(state);
    if (state.context === context && canPinPost(context)) {
      context.pinned = pin;
      status(feedback, pin ? '投稿を固定しました。' : '固定を解除しました。', true);
    }
  } catch (error) {
    if (historySearch !== state) return;
    const check = connectionFailed(error) || error.code === 'forbidden';
    if (check && state.mode === 'pins') refreshHistoryResults(state);
    if (state.context !== context || !context.canManage) return;
    if (check) {
      state.postCheck = 'pin';
      void openHistoryContext(context.id, state.source);
    } else status(feedback, error.message);
  } finally {
    context.updating = false;
    if (historySearch === state && state.context === context) renderPostActions(context);
  }
}

function refreshHistoryResults(state) {
  state.reloadResults = Boolean(state.request || byId('history-search-results').hidden || privacyView || pageIsHidden());
  if (!state.reloadResults) return searchHistory({ reuseFilters: Boolean(state.filters) });
}

function restoreSearchResultFocus(saved, fallback) {
  if (historySearch !== saved.state || !historySearchDialog.open || historySearch.contextTarget
    || privacyView || pageIsHidden() || document.activeElement !== fallback) return;
  if (saved.control) {
    if (!saved.control.hidden && !saved.control.matches(':disabled, [aria-disabled="true"]')) saved.control.focus();
    return;
  }
  const row = byId('history-search-list').querySelector(`[data-search-id="${saved.id}"]`);
  row?.querySelector(saved.download ? 'a' : 'button')?.focus();
}

async function withdrawPost() {
  const state = historySearch;
  const context = state?.context;
  const channel = active;
  if (!context?.canWithdraw || context.updating || !historySearchDialog.open
    || channel?.id !== state.channel || privacyView || pageIsHidden()) return;
  byId(state.direct ? 'close-history-search' : 'history-search-back').focus();
  context.updating = true;
  renderPostActions(context);
  const feedback = byId('history-context-status');
  status(feedback, '投稿を取り消しています…', true);
  try {
    const result = await apiWithTimeout(`/api/channels/${state.channel}/messages/${context.id}`, {
      method: 'DELETE',
    }, submissionTimeout);
    if (result.ok !== true) throw new ApiError('network');
    if (active === channel && channel?.id === state.channel) applyWithdrawals(channel, [context.id]);
  } catch (error) {
    if (historySearch === state && state.context === context && context.canWithdraw) {
      if (connectionFailed(error)) {
        state.postCheck = 'withdrawal';
        void openHistoryContext(context.id, state.source);
      } else status(feedback, error.message);
    }
  } finally {
    context.updating = false;
    if (historySearch === state && state.context === context) renderPostActions(context);
  }
}

function captureHistoryAnchor(changedRows) {
  if (!history.scrollTop || !changedRows.some(row => messages.contains(row))) return null;
  if (historyAtEnd()) return { atEnd: true };
  const top = history.getBoundingClientRect().top + history.clientTop;
  const bottom = top + history.clientHeight;
  let fallback = null;
  for (const row of messages.children) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= top) continue;
    if (rect.top >= bottom) break;
    const offset = rect.top - top;
    if (!changedRows.includes(row)) return { row, offset };
    fallback ??= { row, offset: Math.max(0, offset) };
  }
  return fallback;
}

function restoreHistoryAnchor(anchor) {
  if (!anchor) return;
  if (anchor.atEnd) {
    history.scrollTop = history.scrollHeight;
    return;
  }
  const top = history.getBoundingClientRect().top + history.clientTop;
  history.scrollTop += anchor.row.getBoundingClientRect().top - top - anchor.offset;
}

function isUnreadHistoryRow(row, channel) {
  return Number(row?.dataset.messageId) > channel.readThrough
    && !row.classList.contains('mine') && !row.querySelector('.withdrawn');
}

function updateUnreadDivider(channel, addedRows = []) {
  if (active !== channel || channel.previewLatest) return;
  const divider = messages.querySelector('.unread-divider');
  const next = divider?.nextElementSibling;
  const addedUnread = addedRows.find(row => isUnreadHistoryRow(row, channel));
  if (isUnreadHistoryRow(next, channel) && (!addedUnread || Number(next.dataset.messageId) < Number(addedUnread.dataset.messageId))) return;
  const firstUnread = divider ? [...messages.children].find(row => isUnreadHistoryRow(row, channel)) : addedUnread;
  if (!divider && !firstUnread) return;
  const anchor = captureHistoryAnchor([divider ?? firstUnread]);
  if (firstUnread) firstUnread.before(divider ?? element('div', 'ここから未読', 'unread-divider'));
  else divider.remove();
  restoreHistoryAnchor(anchor);
}

function applyWithdrawals(channel, ids) {
  const newIds = new Set(ids.filter(id => !channel.withdrawn.has(id)));
  if (!newIds.size) return;
  for (const id of newIds) {
    channel.withdrawn.add(id);
    channel.messageChanges.delete(id);
  }
  const changedRows = [...document.querySelectorAll('[data-message-id]')].filter(row => newIds.has(Number(row.dataset.messageId)));
  const anchor = captureHistoryAnchor(changedRows);
  for (const row of changedRows) showWithdrawnRow(row);
  for (const quote of document.querySelectorAll('[data-reply-to]')) {
    if (newIds.has(Number(quote.dataset.replyTo))) quote.lastElementChild.textContent = withdrawnText;
  }
  const results = byId('history-search-list');
  const hadResults = results.childElementCount > 0;
  const focusedResult = document.activeElement?.closest('[data-search-id]');
  for (const hit of [...results.children]) {
    if (newIds.has(Number(hit.dataset.searchId))) hit.remove();
  }
  const state = historySearch;
  if (hadResults && !results.childElementCount && !state?.request) {
    status(byId('history-search-status'), '表示していた投稿は取り消されました。', true);
  }
  if (focusedResult && !focusedResult.isConnected && state?.mode) byId(`history-mode-${state.mode}`).focus();
  if (state?.channel === channel.id && newIds.has(state.context?.id)) {
    const focused = document.activeElement;
    const reviewingWithdrawal = withdrawalDialog.open;
    state.context.canManage = false;
    state.context.canWithdraw = false;
    renderPostActions(state.context);
    status(byId('history-context-status'), withdrawnText, true);
    if (reviewingWithdrawal || focused?.hidden) byId(state.direct ? 'close-history-search' : 'history-search-back').focus();
  }
  const reply = channel.draft.reply;
  if (reply && newIds.has(reply.id)) {
    reply.excerpt = withdrawnText;
    renderComposer(channel);
  }
  restoreHistoryAnchor(anchor);
}

function validActivity(activity) {
  return Number.isSafeInteger(activity?.revision) && activity.revision > 0
    && Number.isSafeInteger(activity.editVersion) && activity.editVersion >= 0
    && Array.isArray(activity.reactions) && activity.reactions.every(reaction => reaction && Object.hasOwn(reactions, reaction.kind)
      && Number.isSafeInteger(reaction.count) && reaction.count > 0 && typeof reaction.mine === 'boolean');
}

function validMessageChange(change) {
  return validActivity(change) && Number.isSafeInteger(change.messageId) && change.messageId > 0
    && (typeof change.text === 'string' || (change.text === null && change.editVersion === 0));
}

function applyMessageChanges(channel, changes) {
  const changed = new Map();
  for (const change of changes) {
    if (channel.withdrawn.has(change.messageId) || change.revision <= (channel.messageChanges.get(change.messageId)?.revision ?? 0)) continue;
    channel.messageChanges.set(change.messageId, change);
    changed.set(change.messageId, change);
  }
  if (!changed.size) return;
  const rows = [...document.querySelectorAll('[data-message-id]')].filter(row => changed.has(Number(row.dataset.messageId)));
  const anchor = captureHistoryAnchor(rows);
  for (const row of rows) {
    const change = changed.get(Number(row.dataset.messageId));
    renderMessageActivity(row, change, change.text);
  }
  for (const quote of document.querySelectorAll('[data-reply-to]')) {
    const change = changed.get(Number(quote.dataset.replyTo));
    if (!change || change.editVersion <= Number(quote.dataset.editVersion ?? 0)) continue;
    quote.dataset.editVersion = change.editVersion;
    quote.lastElementChild.textContent = replyText({ ...change, id: change.messageId });
  }
  if (historySearch?.channel === channel.id && historySearch.mode !== 'files') {
    const results = byId('history-search-list');
    const query = historySearch.filters?.query ?? '';
    for (const hit of [...results.children]) {
      const change = changed.get(Number(hit.dataset.searchId));
      if (!change || change.editVersion <= Number(hit.dataset.editVersion)) continue;
      if (!change.text.toLowerCase().includes(query.toLowerCase())) {
        if (hit.contains(document.activeElement)) byId('history-mode-text').focus();
        hit.remove();
        if (!results.childElementCount) status(byId('history-search-status'), '表示していた投稿の本文が変更されました。検索し直せます。');
      } else {
        hit.dataset.editVersion = change.editVersion;
        hit.querySelector('.search-excerpt').textContent = searchExcerpt(change.text, query);
      }
    }
  }
  const reply = channel.draft.reply;
  const replyChange = changed.get(reply?.id);
  if (replyChange && replyChange.editVersion > (reply.editVersion ?? 0)) {
    reply.editVersion = replyChange.editVersion;
    reply.excerpt = replyText({ ...replyChange, id: replyChange.messageId });
    renderComposer(channel);
  }
  restoreHistoryAnchor(anchor);
}

function validHistoryItem(item) {
  return Number.isSafeInteger(item?.id) && item.id > 0 && typeof item.author === 'string' && Number.isFinite(item.createdAt)
    && (item.text === null || typeof item.text === 'string') && (item.filename === null || typeof item.filename === 'string')
    && (item.activity === undefined || validActivity(item.activity));
}

function requireHistoryItems(items, { after = 0, before = Infinity } = {}) {
  if (!Array.isArray(items)) throw new ApiError('network');
  let previous = after;
  for (const item of items) {
    if (!validHistoryItem(item) || item.id <= previous || item.id >= before) throw new ApiError('network');
    previous = item.id;
  }
}

function requireHistoryPage(page, range) {
  if (typeof page?.more !== 'boolean') throw new ApiError('network');
  requireHistoryItems(page.items, range);
  if (page.more && !page.items.length) throw new ApiError('network');
}

async function loadChannelUpdates(channel, includeHistory, request) {
  let historyPage = null;
  let update;
  let more;
  do {
    const query = new URLSearchParams({ withdrawalsAfter: channel.withdrawalsThrough, changesAfter: channel.changesThrough });
    const needsHistory = includeHistory && historyPage === null;
    const after = channel.last;
    if (needsHistory) query.set('after', after);
    update = await api(`/api/channels/${channel.id}/updates?${query}`, { signal: request.signal });
    if (active !== channel || request.signal.aborted) return null;
    requireChannelReadPosition(update);
    if (needsHistory) {
      requireHistoryPage(update.history, { after });
      historyPage = update.history;
    } else if (update.history !== null) throw new ApiError('network');
    const moreWithdrawals = applyWithdrawalPage(channel, update.withdrawals);
    const moreChanges = applyMessageChangePage(channel, update.changes);
    more = moreWithdrawals || moreChanges;
  } while (more);
  applyChannelReadPosition(channel, update);
  return historyPage;
}

function applyMessageChangePage(channel, page) {
  if (!Array.isArray(page?.items) || typeof page.more !== 'boolean' || (page.more && !page.items.length)) {
    throw new ApiError('network');
  }
  let through = channel.changesThrough;
  for (const item of page.items) {
    if (!validMessageChange(item) || item.revision <= through) throw new ApiError('network');
    through = item.revision;
  }
  applyMessageChanges(channel, page.items);
  channel.changesThrough = through;
  return page.more;
}

function requireChannelReadPosition({ readThrough, firstUnread }) {
  if (!Number.isSafeInteger(readThrough) || readThrough < 0
    || (firstUnread !== null && (!Number.isSafeInteger(firstUnread) || firstUnread <= readThrough))) {
    throw new ApiError('network');
  }
}

function applyChannelReadPosition(channel, position) {
  channel.readThrough = Math.max(channel.readThrough, position.readThrough);
  if (position.firstUnread === null) channel.previewLatest = false;
}

function applyWithdrawalPage(channel, page) {
  if (!Array.isArray(page?.items) || typeof page.more !== 'boolean' || (page.more && !page.items.length)) {
    throw new ApiError('network');
  }
  let through = channel.withdrawalsThrough;
  const ids = [];
  for (const item of page.items) {
    if (!Number.isSafeInteger(item?.id) || item.id <= through || !Number.isSafeInteger(item.messageId) || item.messageId < 1) {
      throw new ApiError('network');
    }
    through = item.id;
    ids.push(item.messageId);
  }
  if (ids.length) {
    applyWithdrawals(channel, ids);
    channel.withdrawalsThrough = through;
  }
  return page.more;
}

async function refreshMessages(channel, mode = 'refresh') {
  const navigate = mode !== 'refresh';
  const advance = mode === 'advance';
  const latest = mode === 'latest';
  if (!channel || active !== channel || privacyView || (navigate && (!channel.ready || historyNavigationBusy()))
    || (advance && !channel.moreNewer)) return;
  if (channel.pollRequest) {
    if (!navigate) return;
    channel.pollRequest.abort();
    channel.pollRequest = null;
  }
  const initial = !channel.ready;
  const reset = initial || latest || mode === 'unread';
  if (advance) void markVisibleRead(channel);
  if (navigate) {
    setHistoryNavigationBusy(true);
    olderFeedback();
  }
  const request = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    request.abort();
  }, viewTimeout);
  channel.pollRequest = request;
  try {
    const reply = channel.draft.reply;
    const replyQuery = reply ? `&replyTo=${reply.id}` : '';
    const view = latest ? 'latest' : 'unread';
    const firstBeforeRequest = channel.first;
    const loadingOlder = Boolean(channel.olderRequest);
    const data = reset
      ? await api(`/api/channels/${channel.id}/messages?${view}=1${replyQuery}`, { signal: request.signal })
      : await loadChannelUpdates(channel, advance || !channel.moreNewer, request);
    if (active !== channel || request.signal.aborted) return;
    if (!data) {
      updateUnreadDivider(channel);
      renderHistoryJump(channel);
      byId('history-status').textContent = '';
      return;
    }
    if (reset) {
      requireChannelReadPosition(data);
      requireHistoryItems(data.items);
      if (typeof data.moreOlder !== 'boolean' || typeof data.moreNewer !== 'boolean'
        || typeof data.replyAvailable !== 'boolean' || !Number.isSafeInteger(data.withdrawalsThrough) || data.withdrawalsThrough < 0
        || !Number.isSafeInteger(data.changesThrough) || data.changesThrough < 0) {
        throw new ApiError('network');
      }
    }
    if (navigate && document.activeElement === (advance ? newer : historyJump)) history.focus({ preventScroll: true });
    // A request for earlier history takes priority over following new posts.
    const followNewHistory = !loadingOlder && !channel.olderRequest && channel.first === firstBeforeRequest && historyAtEnd();
    const rows = data.items.map(item => messageNode(item, channel.id));
    const fromUnread = reset && !latest && data.firstUnread !== null;
    if (reset) {
      channel.readThrough = Math.max(channel.readThrough, data.readThrough);
      if (initial) {
        channel.withdrawalsThrough = data.withdrawalsThrough;
        channel.changesThrough = data.changesThrough;
        messageInput.value = channel.draft.text;
      }
      channel.previewLatest = latest && data.firstUnread !== null;
      if (reply && !data.replyAvailable) reply.excerpt = withdrawnText;
      older.hidden = !data.moreOlder;
      closeReactionPicker(messages);
      closeAttachmentPreview(messages);
      messages.replaceChildren();
      channel.first = 0;
      channel.last = 0;
      channel.ready = true;
      renderComposer(channel);
    }
    if (advance && rows.length) {
      older.hidden = false;
      closeReactionPicker(messages);
      closeAttachmentPreview(messages);
      messages.replaceChildren();
      channel.first = 0;
    }
    messages.append(...rows);
    updateUnreadDivider(channel, rows);
    if (data.items.length) {
      channel.first ||= data.items[0].id;
      channel.last = data.items.at(-1).id;
    }
    channel.moreNewer = reset ? data.moreNewer : data.more;
    newer.hidden = !channel.moreNewer;
    byId('history-status').textContent = channel.last ? '' : 'まだメッセージがありません。';
    if (advance || fromUnread) history.scrollTop = 0;
    else if (reset) history.scrollTop = history.scrollHeight;
    else if (followNewHistory && rows.length) revealNewHistory(channel, data.items, rows);
    renderHistoryJump(channel);
  } catch (error) {
    if (active === channel && (timedOut || !request.signal.aborted)) {
      if (connectionFailed(error)) showConnectionCheck();
      else byId('history-status').textContent = error.message;
    }
  } finally {
    clearTimeout(timeout);
    if (channel.pollRequest === request) {
      channel.pollRequest = null;
      if (navigate && active === channel) setHistoryNavigationBusy(false);
      void markVisibleRead(channel);
      if (initial && channel.ready) recheckChannelSubmissions(channel);
    }
  }
}

function revealNewHistory(channel, items, rows) {
  const firstUnread = items.findIndex(item => item.id > channel.readThrough && item.author !== account.id && !isWithdrawn(item));
  if (firstUnread === -1) {
    if (items.length === 1) history.scrollTop = history.scrollHeight;
    return;
  }
  // Keep the divider and the first unread post together.
  const row = rows[firstUnread];
  const previous = row.previousElementSibling;
  const start = previous?.matches('.unread-divider') ? previous : row;
  const top = start.getBoundingClientRect().top - history.getBoundingClientRect().top - history.clientTop;
  history.scrollTop += top;
}

function historyAtEnd() {
  return history.scrollHeight - history.scrollTop - history.clientHeight < 8;
}

function keepModalInputInView() {
  const input = document.activeElement;
  const dialog = input?.closest('dialog[open]');
  if (!dialog || !input.matches('input:not([type="checkbox"]), textarea, select')) return;
  const areaTop = dialog.getBoundingClientRect().top + dialog.clientTop;
  const areaBottom = areaTop + dialog.clientHeight;
  const field = input.getBoundingClientRect();
  if (field.bottom > areaBottom - 8) dialog.scrollTop += field.bottom - areaBottom + 8;
  else if (field.top < areaTop + 8) dialog.scrollTop += field.top - areaTop - 8;
}

function fitVisibleViewport() {
  const viewport = window.visualViewport;
  // Some mobile browsers shrink only the visible viewport while showing the keyboard.
  const reduced = viewport.scale === 1 && viewport.height < document.documentElement.clientHeight;
  const offset = Math.max(0, viewport.offsetTop);
  const top = reduced ? `${Math.floor(offset)}px` : '';
  const bottom = reduced ? `${Math.floor(viewport.height + offset)}px` : '';
  const style = document.body.style;
  if (style.getPropertyValue('--visible-viewport-top') !== top
    || style.getPropertyValue('--visible-viewport-bottom') !== bottom) {
    const atEnd = active?.ready && historyAtEnd();
    if (reduced) {
      style.setProperty('--visible-viewport-top', top);
      style.setProperty('--visible-viewport-bottom', bottom);
    } else {
      style.removeProperty('--visible-viewport-top');
      style.removeProperty('--visible-viewport-bottom');
    }
    if (atEnd) history.scrollTop = history.scrollHeight;
  }
  if (viewport.scale === 1) keepModalInputInView();
  positionReactionPicker();
}

function renderHistoryJump(channel) {
  const hidden = !channel?.ready || (!channel.previewLatest && !channel.moreNewer && historyAtEnd());
  const label = channel?.previewLatest ? '未読位置へ戻る' : '最新の投稿へ';
  if (hidden && document.activeElement === historyJump) history.focus({ preventScroll: true });
  if (historyJump.hidden !== hidden) historyJump.hidden = hidden;
  if (historyJump.textContent !== label) historyJump.textContent = label;
}

async function markVisibleRead(channel) {
  if (!channel?.ready || active !== channel || pageIsHidden() || privacyView || visiblePage !== 'chat'
    || channel.previewLatest || historySearchDialog.open || peopleDialog.open || accountSettings.open || !historyAtEnd()) return;
  if (channel.pollRequest || channel.markingRead || channel.last <= channel.readThrough) return;
  channel.markingRead = true;
  const through = channel.last;
  try {
    const result = await apiWithTimeout(`/api/channels/${channel.id}/read`, { method: 'POST', payload: { through } });
    if (result.ok !== true) throw new ApiError('network');
    channel.readThrough = Math.max(channel.readThrough, through);
    updateUnreadDivider(channel);
    if (active === channel) void loadChannels();
  } catch {
    // A later refresh can confirm the saved position or retry if the end is still visible.
  } finally {
    channel.markingRead = false;
  }
}

function setHistoryNavigationBusy(busy) {
  for (const button of [older, newer, historyJump]) button.setAttribute('aria-disabled', String(busy));
}

function historyNavigationBusy() {
  return older.getAttribute('aria-disabled') === 'true';
}

function olderFeedback(message = '', retry = false) {
  older.textContent = retry ? '以前の履歴を再取得' : '以前の履歴を読む';
  status(byId('older-status'), message);
}

async function loadOlder() {
  const channel = active;
  if (!channel?.first || historyNavigationBusy()) return;
  const before = channel.first;
  const request = new AbortController();
  channel.olderRequest = request;
  setHistoryNavigationBusy(true);
  olderFeedback();
  try {
    const data = await apiWithTimeout(`/api/channels/${channel.id}/messages?before=${before}`, { signal: request.signal });
    if (active !== channel || request.signal.aborted) return;
    requireHistoryPage(data, { before });
    const height = history.scrollHeight;
    const scroll = history.scrollTop;
    const rows = data.items.map(item => messageNode(item, channel.id));
    messages.prepend(...rows);
    if (data.items.length) channel.first = data.items[0].id;
    if (document.activeElement === older) history.focus({ preventScroll: true });
    older.hidden = !data.more;
    history.scrollTop = scroll + (history.scrollHeight - height);
    updateUnreadDivider(channel, rows);
    renderHistoryJump(channel);
  } catch (error) {
    if (active === channel && !request.signal.aborted) olderFeedback(error.message, connectionFailed(error));
  } finally {
    channel.olderRequest = null;
    if (active === channel) setHistoryNavigationBusy(false);
  }
}

function closeMemberConfirmation() {
  memberConfirmation = null;
  if (!memberActionDialog.open) return;
  memberActionDialog.close();
  byId('member-action-help').textContent = '';
}

function clearPeople() {
  channelJoin.close();
  closeMemberConfirmation();
  dialogState?.request?.abort();
  clearTimeout(dialogState?.timer);
  dialogState = null;
  peopleForm.reset();
  byId('people-submit').removeAttribute('aria-disabled');
  byId('people-cancel').hidden = true;
  byId('people-cancel').disabled = false;
  byId('rename-title').required = false;
  byId('people-rename').hidden = true;
  peopleOptions.replaceChildren();
  memberSearch.readOnly = false;
  byId('people-members').hidden = true;
  peopleCandidates.replaceChildren();
  byId('people-picker').hidden = true;
  byId('people-review').hidden = true;
  byId('people-review-list').replaceChildren();
  byId('people-review-share').textContent = '';
  byId('people-selected-count').textContent = '';
  byId('people-management').replaceChildren();
  byId('people-help').textContent = '';
  byId('people-events').hidden = true;
  byId('people-event-list').replaceChildren();
  byId('people-events-older').hidden = true;
  status(byId('people-status'));
}

function membershipAction(state, { label, accessibleLabel, style = 'secondary', path, method, payload, confirmation, leaves = false }) {
  const button = element('button', label, `button ${style}`);
  const { id } = state.channel;
  button.type = 'button';
  button.disabled = membershipOperations.has(id);
  if (accessibleLabel) button.setAttribute('aria-label', accessibleLabel);
  const available = () => dialogState === state && peopleDialog.open && active === state.channel
    && button.isConnected && !button.disabled && !privacyView && !pageIsHidden()
    && !state.busy && !state.request && !membershipOperations.has(id);
  const apply = async () => {
    if (!available()) return;
    const operator = account;
    membershipOperations.set(id, state);
    state.busy = true;
    memberSearch.readOnly = true;
    clearTimeout(state.timer);
    byId('close-people').focus();
    const widgets = peopleDialog.querySelectorAll('#people-members button, #people-management button');
    for (const widget of widgets) widget.disabled = true;
    const feedback = byId('people-status');
    status(feedback, '操作結果を待っています…', true);
    let refreshNotice;
    try {
      const result = await apiWithTimeout(path, { method, payload }, submissionTimeout);
      if (result.ok !== true) throw new ApiError('network');
      if (account !== operator) return;
      if (leaves) forgetChannel(id, false);
      refreshNotice = 'メンバー情報を更新しました。';
    } catch (error) {
      if (account !== operator) return;
      if (connectionFailed(error)) {
        refreshNotice = '操作結果を受け取れませんでした。メンバー一覧で現在の参加状態と管理者を確認してください。';
      } else if (error.code === 'forbidden' || error.code === 'channel_manager' || error.code === 'manager_target' || dialogState !== state) {
        refreshNotice = error.message;
      } else if (peopleDialog.open) status(feedback, error.message);
    } finally {
      if (membershipOperations.get(id) === state) membershipOperations.delete(id);
      state.busy = false;
      if (dialogState === state) {
        memberSearch.readOnly = false;
        for (const widget of widgets) widget.disabled = false;
      }
    }
    if (!refreshNotice || account !== operator) return;
    const view = dialogState;
    if (view?.mode === 'view' && view.channel?.id === id && peopleDialog.open) {
      clearTimeout(view.timer);
      view.request?.abort();
      view.request = null;
      status(feedback, refreshNotice);
      void loadMemberPage(view, view.members.page, { notice: refreshNotice });
    }
    void loadChannels();
  };
  button.addEventListener('click', () => {
    if (!available()) return;
    const confirm = byId('member-action-confirm');
    confirm.textContent = label;
    confirm.className = button.className;
    byId('member-action-help').textContent = confirmation();
    memberConfirmation = { button, apply };
    memberActionDialog.showModal();
  });
  return button;
}

function showMemberOptions(state, members) {
  const { id } = state.channel;
  const manage = members.managerId === account.id;
  const deletePath = target => `/api/channels/${id}/members/${target}`;
  peopleOptions.replaceChildren(...members.items.map(member => {
    const row = element('div', undefined, 'person-option member-row');
    row.dataset.memberId = member.id;
    const identity = element('div');
    identity.append(authorSearchButton(member.id, id, state));
    if (member.id === members.managerId) identity.append(element('span', 'チャンネル管理者', 'status-label'));
    row.append(identity);
    if (manage && member.id !== account.id) {
      const actions = element('div', undefined, 'member-actions');
      if (member.available) {
        actions.append(membershipAction(state, {
          label: '管理を引き継ぐ', accessibleLabel: `${member.id}に管理を引き継ぐ`,
          path: `/api/channels/${id}/manager`, method: 'POST', payload: { target: member.id },
          confirmation: () => `「${state.channel.title}」の管理を ${member.id} に引き継ぎます。`,
        }));
      }
      actions.append(membershipAction(state, {
        label: '参加を解除', accessibleLabel: `${member.id}の参加を解除`, style: 'secondary danger',
        path: deletePath(member.id), method: 'DELETE', confirmation: () => `${member.id} の「${state.channel.title}」への参加を解除します。`,
      }));
      row.append(actions);
    }
    return row;
  }));

  const footer = byId('people-management');
  if (manage) {
    const actions = element('div', undefined, 'people-manager-actions');
    const accessEvents = element('button', '参加操作の履歴', 'button secondary');
    accessEvents.id = 'open-people-events';
    accessEvents.type = 'button';
    accessEvents.addEventListener('click', () => openChannelAccessEvents(state));
    const rename = element('button', 'チャンネル名を変更', 'button secondary');
    rename.id = 'open-people-rename';
    rename.type = 'button';
    rename.addEventListener('click', () => openChannelRename(state));
    const joinRequests = element('button', '参加申請の管理', 'button secondary');
    joinRequests.type = 'button';
    joinRequests.addEventListener('click', () => channelJoin.open(state.channel));
    actions.append(joinRequests, rename, accessEvents);
    footer.replaceChildren(element('p', '退室するときは、先に参加者へ管理を引き継ぎます。', 'subtle'), actions);
  } else {
    const leave = membershipAction(state, {
      label: 'チャンネルを退室', style: 'secondary danger', path: deletePath(account.id), method: 'DELETE', leaves: true,
      confirmation: () => `「${state.channel.title}」から退室します。再参加には招待が必要です。`,
    });
    leave.id = 'leave-channel';
    footer.replaceChildren(leave);
  }
  footer.hidden = false;
}

function resetMemberSearch(state, delay = 0, notice = '') {
  closeMemberConfirmation();
  clearTimeout(state.timer);
  state.request?.abort();
  state.request = null;
  const search = memberSearch.value;
  state.members = { search, query: search.trim(), page: 0, cursors: [null], next: null };
  peopleOptions.replaceChildren();
  memberPrevious.hidden = true;
  memberNext.hidden = true;
  memberRetry.hidden = true;
  status(byId('people-status'), notice, true);
  if (delay) {
    status(byId('member-search-status'), '検索中…', true);
    state.timer = setTimeout(() => void loadMemberPage(state), delay);
    return;
  }
  return loadMemberPage(state, 0, { notice });
}

function invalidateMemberPage(state) {
  closeMemberConfirmation();
  clearTimeout(state.timer);
  state.request?.abort();
  state.request = null;
  peopleOptions.replaceChildren();
  const management = byId('people-management');
  management.replaceChildren();
  management.hidden = true;
  byId('people-help').textContent = '';
  memberPrevious.hidden = true;
  memberNext.hidden = true;
  memberRetry.hidden = true;
  status(byId('member-search-status'));
}

function requireMemberPage({ items, after, memberCount, managerId }, cursor) {
  requireDirectoryPage(items, after, cursor);
  if (!Number.isSafeInteger(memberCount) || memberCount < Math.max(1, items.length)
    || (managerId !== null && !validDirectoryId(managerId))
    || items.some(member => typeof member.available !== 'boolean')) throw new ApiError('network');
}

async function loadMemberPage(state, page, { notice = '', source } = {}) {
  if (dialogState !== state || !peopleDialog.open || privacyView || pageIsHidden() || state.request) return;
  closeMemberConfirmation();
  const members = state.members;
  page ??= members.page;
  let cursor = page > members.page ? members.next : members.cursors[page];
  const request = new AbortController();
  const timeout = setTimeout(() => request.abort(), viewTimeout);
  state.request = request;
  const feedback = byId('member-search-status');
  const controls = [memberPrevious, memberNext, memberRetry, memberInvite];
  for (const control of controls) control.setAttribute('aria-disabled', 'true');
  peopleOptions.replaceChildren();
  byId('people-management').hidden = true;
  status(feedback, '検索中…', true);
  const fetchPage = async after => {
    const page = await api(`/api/channels/${state.channel.id}/member-search`, {
      method: 'POST', payload: { query: members.query, after }, signal: request.signal,
    });
    requireMemberPage(page, after);
    return page;
  };
  try {
    let data = await fetchPage(cursor);
    if (dialogState !== state || state.request !== request || !peopleDialog.open) return;
    if (page > 0 && !data.items.length) {
      page = 0;
      cursor = null;
      data = await fetchPage(cursor);
      if (dialogState !== state || state.request !== request || !peopleDialog.open) return;
    }
    const pageChanged = members.page !== page;
    members.page = page;
    members.cursors[page] = cursor;
    members.next = data.after;
    byId('people-help').textContent = `${data.memberCount}人が参加しています。`;
    setMemberCount(data.memberCount);
    setChannelManagement(state.channel, data.managerId === account.id, { fromMemberPage: true });
    showMemberOptions(state, data);
    peopleOptions.scrollTop = 0;
    const focused = document.activeElement;
    memberPrevious.hidden = page === 0;
    memberNext.hidden = data.after === null;
    memberRetry.hidden = true;
    const focusResults = controls.includes(focused) ? focused.hidden || (focused === source && pageChanged) : pageChanged || notice;
    if (focusResults && focused !== memberSearch && focused !== byId('close-people')) {
      (data.items.length ? peopleOptions : memberSearch).focus({ preventScroll: true });
    }
    status(feedback, data.items.length ? '' : '一致する参加者はいません。', true);
    if (notice) status(byId('people-status'), notice, true);
  } catch (error) {
    if (dialogState === state && state.request === request && peopleDialog.open) {
      members.retryPage = page;
      if (error.code === 'invite_query' && document.activeElement === memberRetry) memberSearch.focus({ preventScroll: true });
      memberRetry.hidden = error.code === 'invite_query';
      if (connectionFailed(error)) {
        const pageRetry = source === memberPrevious || source === memberNext;
        status(feedback, pageRetry ? '参加者を取得できませんでした。同じページ操作か「参加者を再取得」で再試行できます。'
          : '参加者を取得できませんでした。「参加者を再取得」で再試行できます。');
      } else status(feedback, error.message);
    }
  } finally {
    clearTimeout(timeout);
    if (dialogState === state && state.request === request) {
      state.request = null;
      for (const control of controls) control.setAttribute('aria-disabled', 'false');
      if (state.returnFocus && document.activeElement === byId('close-people')) {
        const action = byId(state.returnFocus);
        (action ?? (memberRetry.hidden ? memberSearch : memberRetry)).focus();
      }
      state.returnFocus = null;
      if (state.authorSearchFocus) {
        restoreMemberActionFocus(state.authorSearchFocus);
        state.authorSearchFocus = null;
      }
    }
  }
}

function restoreMemberActionFocus(saved) {
  if (dialogState !== saved.state || !peopleDialog.open || privacyView || pageIsHidden()
    || document.activeElement !== byId('close-people')) return;
  let action;
  if (saved.control) action = byId(saved.control);
  else {
    const row = [...peopleOptions.children].find(item => item.dataset.memberId === saved.id);
    action = row && [...row.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === saved.label);
  }
  if (action && !action.hidden && !action.matches(':disabled, [aria-disabled="true"]')) action.focus();
  else (memberRetry.hidden ? memberSearch : memberRetry).focus();
}

function returnToAuthorInMembers(saved) {
  if (!saved || dialogState !== saved.state || active !== saved.state.channel || !peopleDialog.open
    || privacyView || pageIsHidden()) return;
  const fallback = byId('close-people');
  const focused = document.activeElement;
  if (focused !== peopleDialog && focused !== fallback && peopleDialog.contains(focused)) return;
  fallback.focus();
  if (saved.state.request) saved.state.authorSearchFocus = saved;
  else restoreMemberActionFocus(saved);
}

async function openPeople(mode, message = '') {
  const previous = dialogState;
  const returning = mode === 'view' && previous?.channel === active && previous?.returnMembers;
  clearPeople();
  const state = { mode, channel: active };
  dialogState = state;
  byId('people-management').hidden = true;
  const isCreate = mode === 'create';
  const isView = mode === 'view';
  const title = byId('new-title');
  byId('title-field').hidden = !isCreate;
  byId('people-cancel').hidden = !isCreate;
  title.required = isCreate;
  byId('people-title').textContent = isCreate ? 'チャンネルを作成' : isView ? 'メンバー管理' : 'メンバーを招待';
  const submit = byId('people-submit');
  submit.hidden = isView;
  submit.disabled = true;
  submit.textContent = '選択を確認';
  const help = byId('people-help');
  status(byId('people-status'));
  if (!peopleDialog.open) peopleDialog.showModal();
  else if (returning) byId('close-people').focus();
  if (!isView) {
    if (mode === 'invite') state.returnMembers = previous.members;
    state.picker = { selected: new Set(), query: '', cursors: [], page: 0, next: null };
    renderPeopleResume(state);
    byId('people-picker').hidden = false;
    byId('people-invite-back').hidden = isCreate;
    byId('people-candidates-refresh').hidden = isCreate;
    help.textContent = isCreate ? '一緒に使う職員を選んでください。' : `「${state.channel.title}」に招待する職員を選んでください。`;
    resetInviteeSearch(state);
    (isCreate ? title : peopleSearch).focus();
    return;
  }
  byId('people-members').hidden = false;
  if (returning) {
    state.members = returning;
    state.returnFocus = `open-people-${previous.mode}`;
    memberSearch.value = returning.search;
    invalidateMemberPage(state);
    status(byId('people-status'), message, true);
    return loadMemberPage(state);
  }
  return resetMemberSearch(state, 0, message);
}

function openChannelRename(memberView) {
  if (dialogState !== memberView || !peopleDialog.open || memberView.busy) return;
  const channel = memberView.channel;
  clearPeople();
  dialogState = {
    mode: 'rename', channel, returnMembers: memberView.members, previousTitle: channel.title, saving: false, needsCheck: false,
  };
  byId('people-title').textContent = 'チャンネル名を変更';
  byId('people-help').textContent = `現在の名前 「${channel.title}」`;
  byId('people-management').hidden = true;
  byId('people-rename').hidden = false;
  const input = byId('rename-title');
  input.value = channel.title;
  input.required = true;
  const submit = byId('people-submit');
  submit.hidden = false;
  submit.textContent = '変更を保存';
  renderChannelRenameControls(dialogState);
  input.focus();
  input.select();
}

function renderChannelRenameControls(state) {
  const busy = state.saving || Boolean(state.request);
  const submit = byId('people-submit');
  const retry = byId('people-rename-retry');
  retry.hidden = !state.needsCheck;
  retry.setAttribute('aria-disabled', String(busy));
  if (state.needsCheck && document.activeElement === submit) retry.focus({ preventScroll: true });
  submit.disabled = state.needsCheck;
  submit.setAttribute('aria-disabled', String(busy || state.needsCheck));
  byId('people-rename-back').disabled = busy;
  byId('rename-title').readOnly = busy;
}

function showCheckedChannelRename(state) {
  const title = state.channel.title;
  const input = byId('rename-title');
  state.previousTitle = title;
  state.needsCheck = false;
  if (title === input.value.trim()) {
    void openPeople('view', '入力した名前がチャンネルに反映されています。');
  } else {
    status(byId('people-status'), '現在の名前を確認しました。表示されている名前と入力した案を確認してから、保存し直せます。');
    const focused = document.activeElement;
    renderChannelRenameControls(state);
    if (focused === byId('people-rename-retry') || !peopleDialog.contains(focused)) input.focus({ preventScroll: true });
  }
}

function resumeChannelRename(state) {
  if (state.needsCheck) {
    showCheckedChannelRename(state);
    return;
  }
  const currentTitle = state.channel.title;
  if (state.saving || currentTitle === state.previousTitle) return;
  const input = byId('rename-title');
  if (input.value === state.previousTitle) input.value = currentTitle;
  state.previousTitle = currentTitle;
  status(byId('people-status'), textErrors.channel_title_changed);
}

async function checkChannelRename(state) {
  if (state?.mode !== 'rename' || dialogState !== state || !state.needsCheck || state.request || privacyView || pageIsHidden()) return;
  const request = new AbortController();
  const channel = state.channel;
  const titleAtRequest = channel.title;
  const feedback = byId('people-status');
  state.request = request;
  renderChannelRenameControls(state);
  status(feedback, '保存結果を受け取れませんでした。現在の名前を確認しています…', true);
  try {
    const { channel: latest } = await apiWithTimeout(`/api/me?channel=${channel.id}&withdrawalsAfter=${channel.withdrawalsThrough}`, {
      signal: request.signal,
    });
    if (dialogState !== state || state.request !== request || request.signal.aborted || !peopleDialog.open) return;
    requireSessionChannel(latest);
    if (latest === null) {
      forgetChannel(channel.id, true);
      return;
    }
    setChannelManagement(channel, latest.canManage);
    if (dialogState !== state) return;
    if (channel.title !== titleAtRequest && channel.title !== latest.title) {
      status(feedback, '確認中に名前が更新されました。「現在の名前を再取得」で確認してください。');
      return;
    }
    setChannelTitle(channel, latest.title);
    showCheckedChannelRename(state);
  } catch (error) {
    if (dialogState === state && state.request === request && !request.signal.aborted && peopleDialog.open) {
      const message = connectionFailed(error) ? '現在の名前を確認できませんでした。「現在の名前を再取得」で確認してください。'
        : error.message;
      status(feedback, message);
    }
  } finally {
    if (dialogState === state && state.request === request) {
      state.request = null;
      renderChannelRenameControls(state);
    }
  }
}

async function saveChannelRename(state) {
  if (dialogState !== state || state.saving || state.needsCheck || privacyView || pageIsHidden()) return;
  const channel = state.channel;
  const titleAtRequest = channel.title;
  const input = byId('rename-title');
  const title = input.value.trim();
  const feedback = byId('people-status');
  if (!title) {
    status(feedback, textErrors.title);
    input.focus();
    return;
  }
  state.saving = true;
  renderChannelRenameControls(state);
  status(feedback, '保存中…', true);
  try {
    const result = await apiWithTimeout(`/api/channels/${channel.id}/title`, {
      method: 'PATCH', payload: { title, previousTitle: state.previousTitle },
    }, submissionTimeout);
    if (result.title !== title) throw new ApiError('network');
    if (dialogState === state && peopleDialog.open) {
      if (channel.title !== titleAtRequest && channel.title !== result.title) {
        state.previousTitle = channel.title;
        status(feedback, textErrors.channel_title_changed);
      } else {
        setChannelTitle(channel, result.title);
        void openPeople('view', 'チャンネル名を変更しました。');
      }
    }
    void loadChannels();
  } catch (error) {
    if (dialogState !== state || !peopleDialog.open) return;
    if (error.code === 'forbidden') {
      setChannelManagement(channel, false);
      return;
    }
    if (connectionFailed(error)) {
      state.needsCheck = true;
      await checkChannelRename(state);
      return;
    }
    if (error.currentTitle) {
      if (channel.title === titleAtRequest) setChannelTitle(channel, error.currentTitle);
      state.previousTitle = channel.title;
    }
    status(feedback, error.message);
  } finally {
    if (dialogState === state) {
      state.saving = false;
      renderChannelRenameControls(state);
    }
  }
}

function resetInviteeSearch(state, delay = 0) {
  const picker = state.picker;
  picker.query = peopleSearch.value.trim();
  picker.cursors = [];
  picker.page = 0;
  picker.next = null;
  peopleCandidates.replaceChildren();
  byId('people-candidates-prev').hidden = true;
  byId('people-candidates-next').hidden = true;
  byId('people-candidates-retry').hidden = true;
  clearTimeout(state.timer);
  state.request?.abort();
  state.request = null;
  if (delay) {
    status(byId('people-candidate-status'), '検索中…', true);
    state.timer = setTimeout(() => void loadInviteCandidates(state), delay);
  } else void loadInviteCandidates(state);
  renderInviteeSelection(picker);
}

function invalidateInviteePicker(state) {
  clearTimeout(state.timer);
  if (!state.review) {
    state.request?.abort();
    state.request = null;
  }
  state.picker.reload = true;
  state.picker.needsValidation = true;
  peopleCandidates.replaceChildren();
  byId('people-candidates-prev').hidden = true;
  byId('people-candidates-next').hidden = true;
  byId('people-candidates-retry').hidden = true;
  status(byId('people-candidate-status'));
  if (!state.review) renderInviteeSelection(state.picker);
}

function validDirectoryId(id) {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9._-]{2,31}$/.test(id);
}

function requireDirectoryPage(items, after, cursor) {
  if (!Array.isArray(items)) throw new ApiError('network');
  let previous = cursor ?? '';
  for (const item of items) {
    const id = item?.id;
    if (!validDirectoryId(id) || id <= previous) {
      throw new ApiError('network');
    }
    previous = id;
  }
  if (after !== null && (!items.length || after !== previous)) throw new ApiError('network');
}

function requireInviteePage({ items, after, selected }, cursor, requestedSelection) {
  requireDirectoryPage(items, after, cursor);
  if (requestedSelection && (!Array.isArray(selected) || selected.some(id => !requestedSelection.includes(id))
    || new Set(selected).size !== selected.length)) {
    throw new ApiError('network');
  }
}

async function loadInviteCandidates(state, page = 0, source) {
  if (dialogState !== state || !peopleDialog.open || state.request || state.review || privacyView || pageIsHidden()) return;
  const picker = state.picker;
  let cursor = page > picker.page ? picker.next : picker.cursors[page];
  const selected = picker.needsValidation ? [...picker.selected] : undefined;
  const base = state.mode === 'create' ? '/api/users' : `/api/channels/${state.channel.id}/invitees`;
  const request = new AbortController();
  state.request = request;
  const previous = byId('people-candidates-prev');
  const next = byId('people-candidates-next');
  const retry = byId('people-candidates-retry');
  const controls = [previous, next, retry, byId('people-candidates-refresh')];
  const feedback = byId('people-candidate-status');
  for (const control of controls) control.setAttribute('aria-disabled', 'true');
  status(feedback, '検索中…', true);
  const fetchPage = async after => {
    const data = await apiWithTimeout(base, {
      method: 'POST', payload: { query: picker.query, after, selected }, signal: request.signal,
    });
    requireInviteePage(data, after, selected);
    return data;
  };
  try {
    let data = await fetchPage(cursor);
    if (dialogState !== state || state.request !== request || !peopleDialog.open) return;
    if (page > 0 && !data.items.length) {
      page = 0;
      cursor = undefined;
      data = await fetchPage(cursor);
      if (dialogState !== state || state.request !== request || !peopleDialog.open) return;
    }
    const { items, after } = data;
    if (selected) {
      const removed = selected.length - data.selected.length;
      picker.selected = new Set(data.selected);
      picker.needsValidation = false;
      if (removed) status(byId('people-status'), `追加できなくなった職員${removed}人を選択から外しました。`, true);
    }
    picker.reload = false;
    const pageChanged = picker.page !== page;
    picker.page = page;
    picker.cursors[page] = cursor;
    picker.next = after;
    peopleCandidates.replaceChildren(...items.map(({ id }) => {
      const label = element('label', undefined, 'person-option');
      const checkbox = element('input');
      checkbox.type = 'checkbox';
      checkbox.value = id;
      label.append(checkbox, document.createTextNode(id));
      return label;
    }));
    peopleCandidates.scrollTop = 0;
    renderInviteeSelection(picker);
    const focused = document.activeElement;
    previous.hidden = page === 0;
    next.hidden = after === null;
    retry.hidden = true;
    const focusResults = controls.includes(focused)
      ? focused.hidden || (focused === source && pageChanged)
      : pageChanged && !peopleDialog.contains(focused);
    if (focusResults) peopleCandidates.focus({ preventScroll: true });
    status(feedback, items.length ? '' : picker.query ? '一致する職員はいません。' : '追加できる承認済みユーザーがいません。', true);
  } catch (error) {
    if (dialogState === state && state.request === request && peopleDialog.open) {
      picker.retryPage = page;
      if (error.code === 'invite_query' && document.activeElement === retry) peopleSearch.focus({ preventScroll: true });
      retry.hidden = error.code === 'invite_query';
      if (connectionFailed(error)) {
        const fromPage = source === previous || source === next;
        status(feedback, fromPage ? '候補を取得できませんでした。同じページ操作か「候補を再取得」で再試行できます。'
          : '候補を取得できませんでした。「候補を再取得」で再試行できます。');
      } else status(feedback, error.message);
    }
  } finally {
    if (dialogState === state && state.request === request) {
      state.request = null;
      for (const control of controls) control.setAttribute('aria-disabled', 'false');
    }
  }
}

function restoreInviteeFocus(saved) {
  if (dialogState !== saved.state || !peopleDialog.open || dialogState.review || privacyView || pageIsHidden()
    || document.activeElement !== byId('close-people')) return;
  const target = saved.control ? byId(saved.control)
    : [...peopleCandidates.querySelectorAll('input')].find(input => input.value === saved.id);
  const retry = byId('people-candidates-retry');
  if (target && !target.hidden && !target.matches(':disabled, [aria-disabled="true"]')) target.focus();
  else (retry.hidden ? peopleSearch : retry).focus();
}

function renderInviteeSelection(picker) {
  const count = picker.selected.size;
  byId('people-selected-count').textContent = `選択中 ${count}人（上限${inviteeLimit}人）`;
  for (const checkbox of peopleCandidates.querySelectorAll('input')) {
    checkbox.checked = picker.selected.has(checkbox.value);
    checkbox.disabled = count === inviteeLimit && !checkbox.checked;
  }
  byId('people-submit').disabled = count === 0 || Boolean(picker.needsValidation);
}

function showInviteReview(state) {
  const invitees = [...state.picker.selected].sort();
  const creating = state.mode === 'create';
  const title = creating ? byId('new-title').value.trim() : state.channel.title;
  const feedback = byId('people-status');
  if (!title) {
    status(feedback, textErrors.title);
    byId('new-title').focus();
    return;
  }
  if (!invitees.length || invitees.length > inviteeLimit) {
    status(feedback, textErrors.invitees);
    return;
  }
  state.review = { title, invitees };
  clearTimeout(state.timer);
  const reloading = Boolean(state.request) || state.picker.cursors.length === 0 || state.picker.needsValidation;
  state.request?.abort();
  state.request = null;
  state.picker.reload = reloading;
  byId('title-field').hidden = true;
  byId('people-picker').hidden = true;
  byId('people-review-share').textContent = creating
    ? 'チャンネルを作成すると、選んだ職員と投稿や添付を共有できます。'
    : '招待した職員は、これまでの投稿や添付も閲覧できます。';
  renderInviteReview(state);
  byId('people-review').hidden = false;
  byId('people-submit').disabled = false;
  byId('people-review-back').disabled = false;
  byId('people-review-heading').focus();
  status(feedback);
}

function renderInviteReview(state) {
  const { title, invitees } = state.review;
  byId('people-help').textContent = `「${title}」 · ${invitees.length}人`;
  byId('people-submit').textContent = peopleSubmitLabel(state);
  byId('people-review-list').replaceChildren(...invitees.map(id => {
    const row = element('li');
    const remove = element('button', '外す', 'button quiet');
    remove.type = 'button';
    remove.setAttribute('aria-label', `${id}を選択から外す`);
    remove.addEventListener('click', () => {
      if (state.saving || dialogState !== state) return;
      state.picker.selected.delete(id);
      state.review.invitees = invitees.filter(invitee => invitee !== id);
      if (!state.review.invitees.length) returnToInvitePicker(state);
      else {
        renderInviteReview(state);
        byId('people-review-heading').focus();
      }
    });
    row.append(element('span', id), remove);
    return row;
  }));
}

function peopleSubmissionKey(state) {
  const { title, invitees } = state.review;
  return JSON.stringify([state.mode, state.mode === 'create' ? title : state.channel.id, invitees]);
}

function peopleSubmitLabel(state) {
  const retrying = pendingPeopleSubmissions.has(peopleSubmissionKey(state));
  if (state.mode === 'create') return retrying ? '作成を再試行' : 'この内容で作成';
  return retrying ? '招待を再試行' : 'この相手を招待';
}

function pendingPeopleAttempt(state) {
  const channelId = state.mode === 'create' ? null : state.channel.id;
  return [...pendingPeopleSubmissions.values()].findLast(attempt => attempt.unconfirmed && attempt.channelId === channelId);
}

function renderPeopleResume(state) {
  const resume = byId('people-resume');
  resume.hidden = !pendingPeopleAttempt(state);
  resume.textContent = state.mode === 'create' ? '前回の作成を確認' : '前回の招待を確認';
}

function returnToInvitePicker(state) {
  if (!state?.review || state.saving) return;
  state.review = null;
  const creating = state.mode === 'create';
  byId('title-field').hidden = !creating;
  byId('people-picker').hidden = false;
  byId('people-review').hidden = true;
  byId('people-review-list').replaceChildren();
  byId('people-help').textContent = creating
    ? '一緒に使う職員を選んでください。' : `「${state.channel.title}」に招待する職員を選んでください。`;
  byId('people-submit').textContent = '選択を確認';
  renderPeopleResume(state);
  renderInviteeSelection(state.picker);
  if (state.picker.reload) void loadInviteCandidates(state, state.picker.page);
  peopleSearch.focus();
  status(byId('people-status'));
}

function openChannelAccessEvents(memberView) {
  if (dialogState !== memberView || !peopleDialog.open || memberView.busy) return;
  clearPeople();
  dialogState = { mode: 'events', channel: memberView.channel, returnMembers: memberView.members, before: null, request: null };
  byId('people-title').textContent = '参加操作の履歴';
  byId('people-help').textContent = memberView.channel.title;
  byId('people-management').hidden = true;
  byId('people-events').hidden = false;
  byId('people-events-back').focus();
  void loadChannelAccessEvents();
}

function invalidateChannelAccessEvents(state) {
  state.request?.abort();
  state.request = null;
  state.before = null;
  byId('people-event-list').replaceChildren();
  byId('people-events-older').hidden = true;
  status(byId('people-status'));
}

async function loadChannelAccessEvents(older = false) {
  const state = dialogState;
  if (state?.mode !== 'events' || !peopleDialog.open || !state.channel.canManage || privacyView || pageIsHidden()
    || state.request || (older && !state.before)) return;
  const request = new AbortController();
  state.request = request;
  const refresh = byId('people-events-refresh');
  const previous = byId('people-events-older');
  const feedback = byId('people-status');
  setEventReadBusy(refresh, previous, true);
  status(feedback, '読み込み中…', true);
  try {
    const before = older ? state.before : null;
    const query = before === null ? '' : `?before=${before}`;
    const page = await apiWithTimeout(`/api/channels/${state.channel.id}/access-events${query}`, { signal: request.signal });
    if (dialogState !== state || state.request !== request || !peopleDialog.open || request.signal.aborted) return;
    const rows = operationEventRows(page, before, channelEventLabels, auditDates);
    const list = byId('people-event-list');
    if (older) list.append(...rows);
    else list.replaceChildren(...rows);
    state.before = page.more ? page.items.at(-1).id : null;
    eventReadSucceeded(refresh, previous, page.more);
    status(feedback, list.children.length ? '' : '記録された参加操作はありません。', true);
  } catch (error) {
    if (dialogState !== state || state.request !== request || !peopleDialog.open || request.signal.aborted) return;
    if (error.code === 'forbidden') setChannelManagement(state.channel, false);
    else eventReadFailed(feedback, refresh, previous, older, error);
  } finally {
    if (dialogState === state && state.request === request) {
      state.request = null;
      setEventReadBusy(refresh, previous, false);
    }
  }
}

const adminChannelMembers = bindAdminChannelMembers({
  request: apiWithTimeout, status, newRequestId, validId: validDirectoryId,
  getOperator: () => account?.role === 'admin' && visiblePage === 'admin' && !privacyView && !pageIsHidden() ? account : null,
});

const channelJoin = bindChannelJoin({
  request: apiWithTimeout, status,
  getAccount: () => visiblePage === 'chat' && !privacyView && !pageIsHidden() ? account : null,
});

function invalidateAdminDirectory() {
  adminChannelMembers.close();
  closeAdminConfirmation();
  clearTimeout(adminSearchTimer);
  adminRequest?.abort();
  adminRequest = null;
  setAdminDirectoryBusy(false);
  if (adminDirectory) adminDirectory.retryMove = null;
  for (const section of adminSections) {
    byId(section).replaceChildren();
    byId(`${section}-page`).textContent = '';
    byId(`${section}-prev`).hidden = true;
    byId(`${section}-next`).hidden = true;
  }
  status(byId('admin-status'));
}

function setAdminDirectoryBusy(busy) {
  for (const button of adminPageButtons) button.setAttribute('aria-disabled', String(busy));
}

function clearAdminDirectory(keepSearch = false) {
  invalidateAdminDirectory();
  if (!keepSearch) adminSearch.value = '';
  adminDirectory = { query: adminSearch.value.trim() };
  for (const section of adminSections) adminDirectory[section] = { index: 0, cursors: [null] };
}

function captureAdminActionFocus(button = document.activeElement) {
  if (button !== adminRefresh && adminPageButtons.includes(button)) return { directory: adminDirectory, control: button };
  const row = button?.closest('.user-row[data-user-id]');
  const section = row?.parentElement.id;
  const label = button?.getAttribute('aria-label');
  if (!adminSections.includes(section) || !button.matches('.user-actions button') || !label) return null;
  return { directory: adminDirectory, section, id: row.dataset.userId, label };
}

function restoreAdminActionFocus(saved) {
  if (account?.role !== 'admin' || visiblePage !== 'admin' || privacyView || pageIsHidden()
    || adminDirectory !== saved.directory || document.activeElement !== byId('admin-refresh')) return;
  if (saved.control) {
    (saved.control.hidden ? adminSearch : saved.control).focus({ preventScroll: true });
    return;
  }
  const row = [...byId(saved.section).children].find(item => item.dataset.userId === saved.id);
  const action = row && [...row.querySelectorAll('.user-actions button')]
    .find(button => !button.disabled && button.getAttribute('aria-label') === saved.label);
  (action ?? adminSearch).focus();
}

function closeAdminConfirmation() {
  adminConfirmation = null;
  if (!adminConfirmationDialog.open) return;
  adminConfirmationDialog.close();
  byId('admin-confirmation-description').textContent = '';
}

function openAdminConfirmation(id, source, apply, { title, description }) {
  if (account?.role !== 'admin' || visiblePage !== 'admin' || privacyView || pageIsHidden() || adminActions.has(id)) return;
  adminConfirmation = { source, apply, focus: captureAdminActionFocus(source) };
  byId('admin-confirmation-title').textContent = title;
  byId('admin-confirmation-description').textContent = description;
  const submit = byId('admin-confirmation-submit');
  submit.textContent = source.textContent;
  submit.className = source.className;
  adminConfirmationDialog.showModal();
}

function requireAdminUserPages({ pending, pendingAfter, registered, registeredAfter }, requested) {
  if (!Array.isArray(pending) || !Array.isArray(registered)) throw new ApiError('network');
  const [time, id] = (requested.pendingAfter ?? '0:').split(':');
  let pendingTime = Number(time);
  let pendingId = id;
  const seen = new Set();
  for (const user of pending) {
    if (!validDirectoryId(user?.id) || seen.has(user.id) || !Number.isSafeInteger(user.createdAt)
      || (user.fullName != null && (typeof user.fullName !== 'string' || !user.fullName || user.fullName.length > 80))
      || user.createdAt > 8_640_000_000_000_000 || user.createdAt < pendingTime
      || (user.createdAt === pendingTime && user.id <= pendingId)) throw new ApiError('network');
    pendingTime = user.createdAt;
    pendingId = user.id;
    seen.add(user.id);
  }
  let registeredId = requested.registeredAfter ?? '';
  for (const user of registered) {
    if (!validDirectoryId(user?.id) || user.id <= registeredId || seen.has(user.id)
      || !['approved', 'rejected'].includes(user.status) || !['admin', 'member'].includes(user.role)
      || typeof user.suspended !== 'boolean') throw new ApiError('network');
    registeredId = user.id;
  }
  if ((pendingAfter !== null && (!pending.length || pendingAfter !== `${pendingTime}:${pendingId}`))
    || (registeredAfter !== null && (!registered.length || registeredAfter !== registeredId))) throw new ApiError('network');
}

async function loadAdmin(move = null, savedFocus = null, source = null) {
  if (visiblePage !== 'admin' || account?.role !== 'admin' || privacyView || pageIsHidden()) return;
  clearTimeout(adminSearchTimer);
  const state = adminDirectory;
  const pages = Object.fromEntries(adminSections.map(section => [section, state[section].index]));
  if (move) {
    const index = pages[move.section] + move.step;
    if (index < 0 || (index > 0 && !state[move.section].cursors[index])) return;
    pages[move.section] = index;
  }
  state.retryMove = null;
  adminRequest?.abort();
  const request = new AbortController();
  adminRequest = request;
  setAdminDirectoryBusy(true);
  const feedback = byId('admin-status');
  status(feedback, '読み込み中…', true);
  try {
    let data;
    while (true) {
      const payload = { query: state.query };
      for (const section of adminSections) {
        const cursor = state[section].cursors[pages[section]];
        if (cursor) payload[`${section}After`] = cursor;
      }
      data = await apiWithTimeout('/api/admin/users', { method: 'POST', payload, signal: request.signal });
      if (adminRequest !== request || visiblePage !== 'admin') return;
      requireAdminUserPages(data, payload);
      const exhausted = adminSections.filter(section => pages[section] > 0 && data[section].length === 0);
      if (!exhausted.length) break;
      for (const section of exhausted) pages[section]--;
    }
    const actionFocus = savedFocus ?? adminConfirmation?.focus;
    if (adminConfirmationDialog.open) {
      closeAdminConfirmation();
      byId('admin-refresh').focus();
    }
    const focusPage = move && document.activeElement === source;
    for (const section of adminSections) renderAdminUserPage(state, section, pages[section], data);
    if (focusPage) byId(move.section).focus();
    else if (actionFocus) restoreAdminActionFocus(actionFocus);
    status(feedback);
  } catch (error) {
    if (adminRequest === request && visiblePage === 'admin') {
      if (connectionFailed(error)) {
        state.retryMove = move;
        status(feedback, move ? '職員一覧を取得できませんでした。同じページ操作か「更新」で再試行できます。'
          : '職員一覧を取得できませんでした。「更新」で再試行できます。');
      } else status(feedback, error.message);
    }
  } finally {
    if (adminRequest === request) {
      adminRequest = null;
      setAdminDirectoryBusy(false);
    }
  }
}

function renderAdminUserPage(state, section, page, data) {
  const pending = section === 'pending';
  const list = byId(section);
  const items = data[section];
  const next = data[`${section}After`];
  state[section].index = page;
  state[section].cursors.length = page + 1;
  state[section].cursors.push(next);
  list.replaceChildren(...items.map(user => userRow(user, pending)));
  if (!items.length) {
    const empty = pending ? '承認待ちの申請はありません。' : '登録済みのユーザーはいません。';
    list.append(element('p', state.query ? '一致する職員はいません。' : empty, 'subtle'));
  }
  byId(`${section}-prev`).hidden = page === 0;
  byId(`${section}-next`).hidden = next === null;
  byId(`${section}-page`).textContent = page || next ? `${page + 1}ページ目` : '';
}

function setAdminRowBusy(id, busy) {
  const row = byId('admin').querySelector(`[data-user-id="${id}"]`);
  for (const button of row?.querySelectorAll('.user-actions button') ?? []) button.disabled = busy;
}

async function changeAdminUser(id, label, path, payload) {
  const operator = account;
  if (operator?.role !== 'admin' || visiblePage !== 'admin' || privacyView || pageIsHidden() || adminActions.has(id)) return;
  const action = Symbol();
  adminActions.set(id, action);
  latestAdminAction = action;
  const feedback = byId('admin-action-status');
  const show = (message, success = false) => {
    if (latestAdminAction === action && account === operator && visiblePage === 'admin') status(feedback, message, success);
  };
  const userPath = `/api/admin/users/${id}`;
  setAdminRowBusy(id, true);
  show(`${id}の${label}を処理しています…`, true);
  let refresh = false;
  try {
    const result = await apiWithTimeout(userPath + path, { method: 'POST', payload }, submissionTimeout);
    if (result.ok !== true) throw new ApiError('network');
    refresh = true;
    show(`${id}の状態を更新しました。`, true);
  } catch (error) {
    refresh = connectionFailed(error) || error.code === 'reviewed';
    if (refresh && account === operator && visiblePage === 'admin') {
      const notice = connectionFailed(error) ? `${id}の${label}の結果を受け取れませんでした。` : error.message;
      show(`${notice} 現在の状態を確認しています。`);
      try {
        const { status: current } = await apiWithTimeout(userPath);
        if (typeof current !== 'string' || !Object.hasOwn(adminUserStatuses, current)) throw new ApiError('network');
        show(`${notice} ${id}の現在の状態は「${adminUserStatuses[current]}」です。`);
      } catch {
        show(`${notice} 現在の状態を確認できませんでした。職員一覧で対象の状態を確認してください。`);
      }
    } else show(error.message);
  } finally {
    if (adminActions.get(id) === action) {
      adminActions.delete(id);
      if (refresh && account === operator && visiblePage === 'admin') {
        void loadAdmin();
        void loadAccountEvents();
      } else setAdminRowBusy(id, false);
    }
  }
}

function userRow(user, pending) {
  const row = element('div', undefined, 'user-row');
  row.dataset.userId = user.id;
  const identity = element('div');
  identity.append(element('strong', user.id));
  row.append(identity);
  const actions = element('div', undefined, 'user-actions');

  function action(label, style, path, payload, confirmation) {
    const button = element('button', label, `button ${style}`);
    button.type = 'button';
    button.setAttribute('aria-label', `${user.id}の${label}`);
    const apply = () => void changeAdminUser(user.id, label, path, payload);
    button.addEventListener('click', () => {
      if (confirmation) openAdminConfirmation(user.id, button, apply, confirmation);
      else apply();
    });
    actions.append(button);
  }

  if (pending) {
    const name = user.fullName ?? '氏名未登録';
    const nameLabel = element('span', name, 'application-name');
    nameLabel.dir = 'auto';
    identity.append(nameLabel);
    identity.append(element('span', dates.format(user.createdAt), 'subtle'));
    action('承認', 'primary', '', { decision: 'approved' }, {
      title: '申請を承認しますか？',
      description: `${user.id}（${name}）がチャットにログインできるようになります。本人からの申請であることを確認してから承認してください。`,
    });
    action('却下', 'secondary danger', '', { decision: 'rejected' });
  } else {
    const state = user.suspended ? 'suspended' : user.status;
    const label = user.role === 'admin' ? '承認済み · 管理者' : adminUserStatuses[state];
    identity.append(element('span', label, 'status-label'));

    if (user.status === 'approved' && user.role === 'member') {
      if (user.suspended) {
        action('利用を再開', 'secondary', '/access', { suspended: false }, {
          title: '職員の利用を再開しますか？',
          description: `${user.id}が再ログインすると、参加中のチャンネルを再び閲覧できるようになります。`,
        });
      } else {
        action('利用停止', 'secondary danger', '/access', { suspended: true }, {
          title: '職員の利用を停止しますか？',
          description: `${user.id}の利用を停止します。ログイン中の端末もチャットにアクセスできなくなります。`,
        });
        const reset = element('button', '再設定コード', 'button secondary');
        reset.type = 'button';
        reset.setAttribute('aria-label', `${user.id}の再設定コード`);
        reset.addEventListener('click', () => openIssueDialog(user.id, reset));
        actions.append(reset);
      }
    }
  }
  if (adminActions.has(user.id)) for (const button of actions.children) button.disabled = true;
  if (actions.children.length) row.append(actions);
  return row;
}

function invalidateAccountEvents() {
  accountEventsRequest?.abort();
  accountEventsRequest = null;
  eventsBefore = null;
  byId('account-events').replaceChildren();
  byId('events-older').hidden = true;
  status(byId('events-status'));
}

async function loadAccountEvents(older = false, resumeControl = null) {
  if (visiblePage !== 'admin' || account?.role !== 'admin' || privacyView || pageIsHidden() || (older && !eventsBefore)) return;
  accountEventsRequest?.abort();
  const request = new AbortController();
  accountEventsRequest = request;
  const refreshButton = byId('events-refresh');
  const olderButton = byId('events-older');
  const eventStatus = byId('events-status');
  setEventReadBusy(refreshButton, olderButton, true);
  status(eventStatus, '読み込み中…', true);
  try {
    const before = older ? eventsBefore : null;
    const query = before === null ? '' : `?before=${before}`;
    const page = await apiWithTimeout(`/api/admin/account-events${query}`, { signal: request.signal });
    if (visiblePage !== 'admin' || accountEventsRequest !== request || request.signal.aborted) return;
    const rows = operationEventRows(page, before, accountEventLabels, dates);
    const list = byId('account-events');
    if (older) list.append(...rows);
    else list.replaceChildren(...rows);
    eventsBefore = page.more ? page.items.at(-1).id : null;
    eventReadSucceeded(refreshButton, olderButton, page.more);
    status(eventStatus, list.children.length ? '' : '記録された操作はありません。', true);
  } catch (error) {
    if (visiblePage === 'admin' && accountEventsRequest === request && !request.signal.aborted) {
      eventReadFailed(eventStatus, refreshButton, olderButton, older, error);
    }
  } finally {
    if (accountEventsRequest === request) {
      accountEventsRequest = null;
      setEventReadBusy(refreshButton, olderButton, false);
      if (resumeControl && visiblePage === 'admin' && !privacyView && !pageIsHidden()
        && document.activeElement === byId('events-title')) {
        (resumeControl.hidden ? refreshButton : resumeControl).focus({ preventScroll: true });
      }
    }
  }
}

function setEventReadBusy(refresh, previous, busy) {
  refresh.setAttribute('aria-disabled', String(busy));
  previous.setAttribute('aria-disabled', String(busy));
}

function eventReadSucceeded(refresh, previous, more) {
  if (!more && document.activeElement === previous) refresh.focus();
  previous.hidden = !more;
  refresh.textContent = '更新';
  previous.textContent = '以前の操作を読む';
}

function eventReadFailed(feedback, refresh, previous, older, error) {
  if (connectionFailed(error)) {
    if (older) previous.textContent = '以前の操作を再取得';
    else refresh.textContent = '再取得';
    status(feedback, '操作履歴を取得できませんでした。');
  } else status(feedback, error.message);
}

function operationEventRows({ items, more }, before, labels, formatter) {
  if (!Array.isArray(items) || typeof more !== 'boolean' || (more && !items.length)) throw new ApiError('network');
  let previous = before ?? Infinity;
  return items.map(event => {
    if (!Number.isSafeInteger(event?.id) || event.id < 1 || event.id >= previous
      || !Number.isSafeInteger(event.createdAt) || Math.abs(event.createdAt) > 8_640_000_000_000_000
      || (event.actor !== null && (typeof event.actor !== 'string' || !event.actor))
      || typeof event.target !== 'string' || !event.target || typeof event.action !== 'string' || !event.action) {
      throw new ApiError('network');
    }
    previous = event.id;
    return operationEventRow(event, labels[event.action], formatter);
  });
}

function operationEventRow(event, label, formatter) {
  const row = element('li');
  const time = element('time', formatter.format(event.createdAt));
  time.dateTime = new Date(event.createdAt).toISOString();
  const description = event.actor === event.target ? event.actor : `${event.actor ?? 'サーバー運用者'} → ${event.target}`;
  row.append(time, element('strong', label ?? event.action), element('span', description));
  return row;
}

function clearIssuedCode() {
  issueTarget = null;
  byId('issue-description').textContent = '';
  byId('issued-code').value = '';
  byId('issued-code-expiry').textContent = '';
  byId('issued-code-field').hidden = true;
  status(byId('issue-status'));
}

function openIssueDialog(id, source) {
  if (account?.role !== 'admin' || visiblePage !== 'admin' || privacyView || pageIsHidden() || adminActions.has(id)) return;
  clearIssuedCode();
  issueTarget = { id, adminFocus: captureAdminActionFocus(source) };
  byId('issue-description').textContent = `${id}本人を確認したうえでコードを発行し、本人に直接渡してください。`;
  const submit = byId('issue-submit');
  const notice = resetCodeIssueNotices.get(id);
  submit.textContent = notice ? 'コードを再発行' : 'コードを発行';
  submit.hidden = false;
  submit.setAttribute('aria-disabled', 'false');
  status(byId('issue-status'), notice, notice === resetCodeIssued);
  issueDialog.showModal();
}

byId('login-tab').addEventListener('click', () => authTab('login'));
byId('register-tab').addEventListener('click', () => authTab('register'));
byId('reset-tab').addEventListener('click', () => authTab('reset'));
authForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (authBusy || pendingLogout || pageIsHidden()) return;
  const mode = authMode;
  const data = new FormData(authForm);
  const password = data.get('password');
  if (mode === 'reset' && password !== data.get('confirm')) {
    status(authStatus, textErrors.password_confirmation);
    return;
  }
  restoreRequest?.abort();
  authBusy = true;
  clearCredentialDraft(authSecrets);
  refreshAuthButtons();
  status(authStatus, 'サーバーの応答を待っています…', true);
  showBanner();
  try {
    const payload = { id: data.get('id'), password };
    const path = mode === 'reset' ? '/api/password/reset' : `/api/${mode}`;
    if (mode === 'login' && loginTotpField.open && data.get('totp')) payload.totp = data.get('totp');
    if (mode === 'register') payload.fullName = data.get('fullName');
    if (mode === 'reset') payload.code = data.get('code').trim();
    const result = await apiWithTimeout(path, { method: 'POST', payload }, submissionTimeout);
    if (mode === 'login') {
      requireSessionReply(result);
      applySession(result);
      signalSessionChange(result.logoutTarget);
    } else {
      if (result.ok !== true) throw new ApiError('network');
      authTab('login');
      status(authStatus, mode === 'reset' ? '再設定しました。新しいパスワードでログインしてください。'
        : '申請を受け付けました。管理者の承認後にログインしてください。', true);
      if (!pageIsHidden() && document.activeElement === authSubmit) byId('password').focus({ preventScroll: true });
    }
  } catch (error) {
    const uncertain = connectionFailed(error);
    if (mode === 'login' && error.code === 'totp_required') loginTotpField.open = true;
    if (mode === 'reset' && uncertain) byId('recovery-code').value = '';
    status(authStatus, uncertain ? authModes[mode].uncertain : error.message);
  } finally {
    clearCredentialDraft(authSecrets);
    authBusy = false;
    refreshAuthButtons();
  }
});

function requestLogout() {
  const target = currentLogoutTarget ?? hiddenSession;
  if (!target) return;
  storeLogoutMarker(target);
  enterPendingLogout(target);
  byId('logout-retry').focus({ preventScroll: true });
  void confirmPendingLogout();
}

byId('logout').addEventListener('click', requestLogout);
byId('privacy-logout').addEventListener('click', requestLogout);
byId('logout-retry').addEventListener('click', () => void confirmPendingLogout());
byId('privacy-retry').addEventListener('click', () => void verifyPrivateView(true));
privacyScreen.addEventListener('cancel', event => event.preventDefault());

byId('admin-link').addEventListener('click', () => {
  if (visiblePage === 'admin') return;
  closeChannel();
  visiblePage = 'admin';
  byId('workspace').hidden = true;
  byId('admin').hidden = false;
  clearAdminDirectory();
  status(byId('admin-action-status'));
  void loadAdmin();
  void loadAccountEvents();
});

adminSearch.addEventListener('input', () => {
  clearAdminDirectory(true);
  status(byId('admin-status'), '検索中…', true);
  adminSearchTimer = setTimeout(() => void loadAdmin(), 180);
});
adminRefresh.addEventListener('click', () => {
  if (!adminRequest) void loadAdmin(adminDirectory?.retryMove ?? null, null, adminRefresh);
});
for (const section of adminSections) {
  byId(`${section}-prev`).addEventListener('click', event => {
    if (!adminRequest) void loadAdmin({ section, step: -1 }, null, event.currentTarget);
  });
  byId(`${section}-next`).addEventListener('click', event => {
    if (!adminRequest) void loadAdmin({ section, step: 1 }, null, event.currentTarget);
  });
}
byId('events-refresh').addEventListener('click', () => {
  if (!accountEventsRequest) void loadAccountEvents();
});
byId('events-older').addEventListener('click', () => {
  if (!accountEventsRequest) void loadAccountEvents(true);
});
function resetAccountSettings() {
  sessionView?.overview?.abort();
  sessionView = null;
  passwordForm.reset();
  clearSessionOverview();
  status(byId('session-status'));
}

function clearSessionOverview() {
  revokeForm.reset();
  revokeForm.hidden = true;
  byId('session-count').textContent = '';
  byId('session-expiry').textContent = '';
}

function showAccountSettings(panel) {
  resetAccountSettings();
  const sessions = panel === 'sessions';
  byId('settings-sessions').setAttribute('aria-pressed', String(sessions));
  byId('settings-password').setAttribute('aria-pressed', String(!sessions));
  byId('sessions-panel').hidden = !sessions;
  passwordForm.hidden = sessions;
  const changing = !sessions && Boolean(passwordChange);
  status(byId('password-status'), changing ? passwordChangeProgress : passwordChangeNotice, changing);
  if (sessions) {
    sessionView = { busy: false };
    void loadSessionOverview(sessionView);
  }
}

function setSessionBusy(view, busy) {
  view.busy = busy;
  byId('refresh-sessions').setAttribute('aria-disabled', String(busy));
  byId('revoke-sessions').disabled = busy;
  byId('session-password').readOnly = busy;
}

function invalidateSessionOverview(view) {
  if (view.overview) {
    view.overview.abort();
    view.overview = null;
    setSessionBusy(view, false);
  }
  clearSessionOverview();
  status(byId('session-status'), view.busy ? 'ほかのログインを終了しています…' : '', view.busy);
}

async function loadSessionOverview(view, { restoreFormFocus = false } = {}) {
  if (!view || view !== sessionView) return;
  if (view.busy || privacyView || pageIsHidden()) return;
  if (sessionRevocation) {
    setSessionBusy(view, true);
    status(byId('session-status'), 'ほかのログインを終了しています…', true);
    return;
  }
  const pendingNotice = pendingSessionNotice;
  const { notice = '', confirmed = false } = pendingNotice ?? {};
  const overview = new AbortController();
  view.overview = overview;
  setSessionBusy(view, true);
  const count = byId('session-count');
  const expiry = byId('session-expiry');
  const feedback = byId('session-status');
  clearSessionOverview();
  count.textContent = '確認中…';
  status(feedback, notice, confirmed);
  try {
    const { data: { otherCount, expiresAt }, serverTime } = await apiWithTimeout('/api/sessions', {
      signal: overview.signal, includeServerTime: true,
    });
    if (sessionView !== view || view.overview !== overview || overview.signal.aborted) return;
    const expires = new Date(expiresAt);
    if (!Number.isSafeInteger(otherCount) || otherCount < 0
      || !Number.isSafeInteger(expiresAt) || expiresAt <= 0 || !Number.isFinite(expires.getTime())
      || (Number.isFinite(serverTime) && expiresAt <= serverTime)) throw new ApiError('network');
    count.textContent = `ほかの有効なログイン ${otherCount}件`;
    expiry.textContent = `今のログインの有効期限 ${dates.format(expires)}`;
    revokeForm.hidden = otherCount === 0;
    if (pendingSessionNotice === pendingNotice) pendingSessionNotice = null;
  } catch (error) {
    if (sessionView === view && view.overview === overview && !overview.signal.aborted) {
      count.textContent = '';
      const message = connectionFailed(error) ? '現在のログイン件数を確認できませんでした。「更新」で再取得してください。' : error.message;
      status(feedback, notice ? `${notice} ${message}` : message);
    }
  } finally {
    if (sessionView === view && view.overview === overview) {
      view.overview = null;
      setSessionBusy(view, false);
      if (restoreFormFocus && accountSettings.open && !privacyView && !pageIsHidden()
        && document.activeElement === byId('settings-sessions')) {
        byId(revokeForm.hidden ? 'refresh-sessions' : 'session-password').focus();
      }
    }
  }
}

byId('account-settings-link').addEventListener('click', () => {
  showAccountSettings('sessions');
  accountSettings.showModal();
});
byId('settings-sessions').addEventListener('click', () => {
  if (!sessionView) showAccountSettings('sessions');
});
byId('settings-password').addEventListener('click', () => {
  if (sessionView) showAccountSettings('password');
});
function concealChat() {
  if (!currentLogoutTarget) return;
  setHiddenSession(currentLogoutTarget);
  clearTimeout(idleHideTimer);
  holdPrivateView();
  if (accountSettings.open) accountSettings.close();
  if (!pageIsHidden()) showHiddenChat();
}

byId('hide-chat').addEventListener('click', concealChat);
idleHide.addEventListener('change', restartIdleHide);
byId('close-account-settings').addEventListener('click', () => accountSettings.close());
accountSettings.addEventListener('close', () => {
  if (accountSettings.open) return;
  resetAccountSettings();
  void markVisibleRead(active);
});
byId('refresh-sessions').addEventListener('click', () => void loadSessionOverview(sessionView));
revokeForm.addEventListener('submit', async event => {
  event.preventDefault();
  const view = sessionView;
  if (!view || !accountSettings.open || view.busy || sessionRevocation || revokeForm.hidden || privacyView || pageIsHidden()) return;
  const action = Symbol();
  sessionRevocation = action;
  const currentPassword = new FormData(revokeForm).get('current');
  revokeForm.reset();
  const feedback = byId('session-status');
  const refreshButton = byId('refresh-sessions');
  if (revokeForm.contains(document.activeElement)) refreshButton.focus();
  status(feedback, 'ほかのログインを終了しています…', true);
  setSessionBusy(view, true);
  let refresh;
  let failure;
  try {
    const { revoked } = await apiWithTimeout('/api/sessions/revoke-others', {
      method: 'POST', payload: { currentPassword },
    }, submissionTimeout);
    if (!Number.isSafeInteger(revoked) || revoked < 0) throw new ApiError('network');
    const notice = revoked ? `ほかのログインを${revoked}件終了しました。` : '終了したほかのログインは0件です。';
    refresh = { notice, confirmed: true };
  } catch (error) {
    if (connectionFailed(error)) refresh = { notice: '終了結果を受け取れませんでした。' };
    else failure = error.message;
  }
  if (sessionRevocation !== action) return;
  sessionRevocation = null;
  const current = accountSettings.open ? sessionView : null;
  if (current) setSessionBusy(current, false);
  if (failure && current === view && !revokeForm.hidden && !privacyView && !pageIsHidden()) {
    status(feedback, failure);
    if (document.activeElement === refreshButton || revokeForm.contains(document.activeElement)) {
      byId('session-password').focus();
    }
    return;
  }
  pendingSessionNotice = refresh ?? { notice: failure };
  if (current) void loadSessionOverview(current);
});
function setPasswordChangeBusy(busy) {
  byId('password-submit').setAttribute('aria-disabled', String(busy));
  for (const input of passwordInputs) input.readOnly = busy;
}

passwordForm.addEventListener('submit', async event => {
  event.preventDefault();
  const operator = account;
  if (!operator || passwordChange || privacyView || pageIsHidden()) return;
  passwordChangeNotice = '';
  const data = new FormData(passwordForm);
  const password = data.get('password');
  const feedback = byId('password-status');
  if (password !== data.get('confirm')) {
    status(feedback, textErrors.password_confirmation);
    return;
  }
  const change = { operator, checking: false };
  passwordChange = change;
  passwordForm.reset();
  setPasswordChangeBusy(true);
  showBanner();
  status(feedback, passwordChangeProgress, true);
  try {
    const result = await apiWithTimeout('/api/password/change', {
      method: 'POST', payload: { currentPassword: data.get('current'), password },
    }, submissionTimeout);
    if (result.ok !== true) throw new ApiError('network');
    if (passwordChange === change) {
      showPasswordSignIn(operator.id, 'パスワードを変更しました。新しいパスワードでログインしてください。', true);
    }
  } catch (error) {
    if (passwordChange !== change) return;
    if (connectionFailed(error)) {
      change.checking = true;
      holdPrivateView(byId('account-settings-link'));
      if (accountSettings.open) accountSettings.close();
      void verifyPrivateView();
    } else {
      passwordChangeNotice = error.message;
      if (accountSettings.open && !passwordForm.hidden) {
        status(feedback, passwordChangeNotice);
        if (!privacyView && !pageIsHidden() && passwordForm.contains(document.activeElement)) {
          byId('current-password').focus();
        }
      }
    }
  } finally {
    if (passwordChange === change && !change.checking) {
      passwordChange = null;
      setPasswordChangeBusy(false);
    }
  }
});

adminConfirmationDialog.addEventListener('cancel', event => {
  event.preventDefault();
  closeAdminConfirmation();
});
byId('admin-confirmation-cancel').addEventListener('click', closeAdminConfirmation);
byId('admin-confirmation-submit').addEventListener('click', () => {
  const target = adminConfirmation;
  if (!adminConfirmationDialog.open || !target) return;
  closeAdminConfirmation();
  if (!target.source.isConnected || target.source.disabled) return;
  byId('admin-refresh').focus();
  target.apply();
});
byId('close-issue').addEventListener('click', () => issueDialog.close());
issueDialog.addEventListener('close', () => {
  if (!issueDialog.open) clearIssuedCode();
});
byId('issue-submit').addEventListener('click', async event => {
  const button = event.currentTarget;
  const target = issueTarget;
  const operator = account;
  if (!target || !issueDialog.open || button.hidden || pageIsHidden() || privacyView || adminActions.has(target.id)) return;
  const action = Symbol();
  adminActions.set(target.id, action);
  setAdminRowBusy(target.id, true);
  button.setAttribute('aria-disabled', 'true');
  const feedback = byId('issue-status');
  status(feedback, 'コードを発行しています…', true);
  let refreshEvents = false;
  try {
    const { code, expiresAt } = await apiWithTimeout(`/api/admin/users/${target.id}/password-reset`, {
      method: 'POST',
    }, submissionTimeout);
    refreshEvents = true;
    if (account !== operator) return;
    const expiry = new Date(expiresAt);
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code)
      || !Number.isSafeInteger(expiresAt) || expiresAt <= 0 || !Number.isFinite(expiry.getTime())) throw new ApiError('network');
    resetCodeIssueNotices.set(target.id, resetCodeIssued);
    if (issueTarget !== target || !issueDialog.open || pageIsHidden() || privacyView) return;
    const output = byId('issued-code');
    output.value = code;
    byId('issued-code-field').hidden = false;
    byId('issued-code-expiry').textContent = `有効期限 ${dates.format(expiry)}。この画面を閉じるとコードは表示できません。`;
    const hadSubmitFocus = document.activeElement === button;
    button.hidden = true;
    status(feedback);
    if (hadSubmitFocus) {
      output.focus();
      output.select();
    }
  } catch (error) {
    refreshEvents = connectionFailed(error);
    if (refreshEvents && account === operator) resetCodeIssueNotices.set(target.id, resetCodeIssueUnknown);
    if (issueTarget === target && issueDialog.open) {
      if (refreshEvents) {
        button.textContent = 'コードを再発行';
        status(feedback, resetCodeIssueUnknown);
      } else status(feedback, error.message);
    }
  } finally {
    if (adminActions.get(target.id) === action) {
      adminActions.delete(target.id);
      setAdminRowBusy(target.id, false);
    }
    if (issueTarget === target) button.setAttribute('aria-disabled', 'false');
    if (refreshEvents && visiblePage === 'admin' && account === operator) void loadAccountEvents();
  }
});
byId('back-to-chat').addEventListener('click', () => {
  if (visiblePage !== 'admin') return;
  holdPrivateView(byId('channel-list-heading'));
  visiblePage = 'chat';
  clearAdminDirectory();
  byId('admin').hidden = true;
  byId('workspace').hidden = false;
  void verifyPrivateView();
});

byId('create-channel').addEventListener('click', () => void openPeople('create'));
byId('channel-join-open').addEventListener('click', () => channelJoin.open());
byId('view-members').addEventListener('click', () => void openPeople('view'));
memberInvite.addEventListener('click', () => {
  const state = dialogState;
  if (state?.mode === 'view' && !state.busy && !state.request && !privacyView && !pageIsHidden()) void openPeople('invite');
});
byId('people-invite-back').addEventListener('click', () => void openPeople('view'));
byId('show-channels').addEventListener('click', () => {
  const previous = active?.id;
  closeChannel();
  renderChannelList(previous);
});
byId('open-history-search').addEventListener('click', () => openHistoryMode('text'));
byId('open-history-pins').addEventListener('click', () => openHistoryMode('pins'));
for (const mode of Object.keys(historyViews)) byId(`history-mode-${mode}`).addEventListener('click', () => openHistoryMode(mode));
byId('close-history-search').addEventListener('click', () => historySearchDialog.close());
historySearchDialog.addEventListener('close', () => {
  if (historySearchDialog.open) return;
  const memberOrigin = historySearch?.memberOrigin;
  clearHistorySearch();
  returnToAuthorInMembers(memberOrigin);
  void markVisibleRead(active);
});
historySearchForm.addEventListener('submit', event => {
  event.preventDefault();
  void searchHistory();
});
historySearchForm.addEventListener('input', () => {
  byId('history-search-submit').textContent = '検索';
});
byId('history-search-more').addEventListener('click', () => void searchHistory({ older: true }));
byId('history-results-retry').addEventListener('click', event => {
  if (!event.currentTarget.hidden && historySearch?.filters) {
    void searchHistory({ reuseFilters: true, retrying: true });
  }
});
byId('history-context-retry').addEventListener('click', event => {
  const state = historySearch;
  if (!event.currentTarget.hidden && state?.contextTarget && !state.contextRequest) {
    void openHistoryContext(state.contextTarget, state.source, { retrying: true });
  }
});
byId('history-context-pin').addEventListener('click', () => void changePin());
byId('history-context-withdraw').addEventListener('click', () => {
  const context = historySearch?.context;
  if (context?.canWithdraw && !context.updating && !privacyView && !pageIsHidden()) withdrawalDialog.showModal();
});
byId('cancel-withdrawal').addEventListener('click', () => withdrawalDialog.close());
byId('confirm-withdrawal').addEventListener('click', () => {
  if (!withdrawalDialog.open) return;
  withdrawalDialog.close();
  void withdrawPost();
});
byId('history-search-back').addEventListener('click', () => {
  const state = historySearch;
  if (!state) return;
  state.contextRequest?.abort();
  state.contextRequest = null;
  state.contextTarget = null;
  state.postCheck = null;
  state.returnFocus = null;
  state.context = null;
  byId('history-context-retry').hidden = true;
  renderPostActions(null);
  byId('history-search-context').hidden = true;
  byId('history-search-results').hidden = false;
  closeReactionPicker(byId('history-context-messages'));
  closeAttachmentPreview(byId('history-context-messages'));
  byId('history-context-messages').replaceChildren();
  if (state.reloadResults) {
    byId(`history-mode-${state.mode}`).focus();
    refreshHistoryResults(state);
  } else if (state.source?.isConnected) state.source.focus();
  else if (state.mode) byId(`history-mode-${state.mode}`).focus();
});
channelSearch.addEventListener('input', () => {
  channelPage = 0;
  renderChannelList();
});
channelUnreadFilter.addEventListener('click', () => {
  const pressed = channelUnreadFilter.getAttribute('aria-pressed') === 'true';
  channelUnreadFilter.setAttribute('aria-pressed', String(!pressed));
  channelPage = 0;
  renderChannelList();
});
for (const [button, offset] of [[channelPrevious, -1], [channelNext, 1]]) {
  button.addEventListener('click', () => {
    button.focus();
    channelPage += offset;
    renderChannelList();
  });
}
history.addEventListener('scroll', () => {
  renderHistoryJump(active);
  void markVisibleRead(active);
});
older.addEventListener('click', () => void loadOlder());
newer.addEventListener('click', () => void refreshMessages(active, 'advance'));
historyJump.addEventListener('click', () => void refreshMessages(active, active?.previewLatest ? 'unread' : 'latest'));
byId('close-people').addEventListener('click', () => peopleDialog.close());
byId('people-cancel').addEventListener('click', () => peopleDialog.close());
byId('people-events-back').addEventListener('click', () => void openPeople('view'));
byId('people-rename-back').addEventListener('click', () => void openPeople('view'));
byId('people-rename-retry').addEventListener('click', () => void checkChannelRename(dialogState));
byId('people-events-refresh').addEventListener('click', () => void loadChannelAccessEvents());
byId('people-events-older').addEventListener('click', () => void loadChannelAccessEvents(true));
memberActionDialog.addEventListener('cancel', event => {
  event.preventDefault();
  closeMemberConfirmation();
});
byId('member-action-cancel').addEventListener('click', closeMemberConfirmation);
byId('member-action-confirm').addEventListener('click', () => {
  if (!memberActionDialog.open) return;
  const action = memberConfirmation;
  closeMemberConfirmation();
  void action?.apply();
});
peopleDialog.addEventListener('close', () => {
  if (!peopleDialog.open) clearPeople();
});
memberSearch.addEventListener('input', () => {
  const state = dialogState;
  if (state?.members && !state.busy) resetMemberSearch(state, 180);
});
memberPrevious.addEventListener('click', () => {
  const state = dialogState;
  if (state?.members?.page > 0) void loadMemberPage(state, state.members.page - 1, { source: memberPrevious });
});
memberNext.addEventListener('click', () => {
  const state = dialogState;
  if (state?.members?.next) void loadMemberPage(state, state.members.page + 1, { source: memberNext });
});
memberRetry.addEventListener('click', () => {
  const state = dialogState;
  if (state?.members) void loadMemberPage(state, state.members.retryPage, { source: memberRetry });
});
peopleSearch.addEventListener('input', () => {
  if (dialogState?.picker && !dialogState.review) resetInviteeSearch(dialogState, 180);
});
peopleCandidates.addEventListener('change', event => {
  const picker = dialogState?.picker;
  const control = event.target;
  if (!picker || control.type !== 'checkbox') return;
  if (!control.checked) picker.selected.delete(control.value);
  else if (picker.selected.size < inviteeLimit) picker.selected.add(control.value);
  renderInviteeSelection(picker);
});
byId('people-candidates-refresh').addEventListener('click', () => {
  const state = dialogState;
  if (state?.mode !== 'invite' || state.review || state.request || privacyView || pageIsHidden()) return;
  state.picker.needsValidation = true;
  resetInviteeSearch(state);
});
byId('people-candidates-prev').addEventListener('click', event => {
  const state = dialogState;
  if (state?.picker?.page > 0) void loadInviteCandidates(state, state.picker.page - 1, event.currentTarget);
});
byId('people-candidates-next').addEventListener('click', event => {
  const state = dialogState;
  if (state?.picker?.next) void loadInviteCandidates(state, state.picker.page + 1, event.currentTarget);
});
byId('people-candidates-retry').addEventListener('click', event => {
  const state = dialogState;
  if (state?.picker) void loadInviteCandidates(state, state.picker.retryPage, event.currentTarget);
});
byId('people-resume').addEventListener('click', () => {
  const state = dialogState;
  if (!state?.picker || state.review || state.saving) return;
  const attempt = pendingPeopleAttempt(state);
  if (!attempt) return;
  if (state.mode === 'create') byId('new-title').value = attempt.title;
  state.picker.selected = new Set(attempt.invitees);
  showInviteReview(state);
  void submitPeople(state, true);
});
byId('people-review-back').addEventListener('click', () => returnToInvitePicker(dialogState));
peopleForm.addEventListener('submit', async event => {
  event.preventDefault();
  const request = dialogState;
  if (request?.mode === 'rename') {
    await saveChannelRename(request);
    return;
  }
  if (!request?.picker || request.saving) return;
  if (!request.review) {
    if (request.picker.needsValidation) return;
    showInviteReview(request);
    return;
  }
  await submitPeople(request);
});

function validCreatedChannel(channel) {
  return Number.isSafeInteger(channel?.id) && channel.id > 0
    && typeof channel.title === 'string' && channel.title.length > 0
    && Number.isSafeInteger(channel.memberCount) && channel.memberCount > 0
    && typeof channel.canManage === 'boolean';
}

async function submitPeople(request, checkOnly = false) {
  const { title, invitees } = request.review;
  const creating = request.mode === 'create';
  const channelId = creating ? null : request.channel.id;
  const payloadKey = peopleSubmissionKey(request);
  const previous = pendingPeopleSubmissions.get(payloadKey);
  if (checkOnly && !previous) return;
  const attempt = previous ?? { id: newRequestId(), channelId, title, invitees };
  pendingPeopleSubmissions.delete(payloadKey);
  pendingPeopleSubmissions.set(payloadKey, attempt);
  request.saving = true;
  const submit = byId('people-submit');
  const back = byId('people-review-back');
  const cancel = byId('people-cancel');
  submit.setAttribute('aria-disabled', 'true');
  back.disabled = true;
  cancel.disabled = true;
  for (const button of byId('people-review-list').querySelectorAll('button')) button.disabled = true;
  const controller = new AbortController();
  request.request = controller;
  const path = creating ? '/api/channels' : `/api/channels/${channelId}`;
  const receiptPath = path + (creating ? '/creation-status' : '/invitation-status');
  const validReceipt = creating ? receipt => validCreatedChannel(receipt.channel) : undefined;
  const feedback = byId('people-status');
  const checking = () => status(feedback, creating ? '作成結果を確認中…' : '招待結果を確認中…', true);
  try {
    let result;
    if (checkOnly) {
      checking();
      const receipt = await savedSubmission(receiptPath, attempt.id, controller.signal, validReceipt);
      if (!receipt) throw new ApiError('network');
      result = { receipt };
    } else {
      result = await submitWithReceipt(attempt, controller.signal, receiptPath, async () => {
        attempt.unconfirmed = true;
        status(feedback, '実行中…', true);
        const response = await apiWithTimeout(creating ? path : path + '/members', {
          method: 'POST', payload: creating ? { title, invitees } : { invitees },
          requestId: attempt.id, signal: controller.signal,
        }, submissionTimeout);
        if (creating ? !validCreatedChannel(response) : response.ok !== true) throw new ApiError('network');
        return response;
      }, checking, { validReceipt });
    }
    const { receipt, response } = result;
    if (pendingPeopleSubmissions.get(payloadKey) === attempt) pendingPeopleSubmissions.delete(payloadKey);
    if (dialogState !== request || !peopleDialog.open) return;
    if (creating) {
      peopleDialog.close();
      const channel = receipt?.channel ?? response;
      await openChannel(channel);
      if (receipt && active?.id === channel.id) showBanner('チャンネルの作成を確認しました。');
    } else if (active === request.channel && !privacyView && !pageIsHidden()) {
      void openPeople('view', receipt ? '招待の処理を確認しました。' : 'メンバーを追加しました。');
    } else peopleDialog.close();
    void loadChannels();
  } catch (error) {
    const invalid = error.code === 'invitees' || error.code === 'title';
    if (invalid && pendingPeopleSubmissions.get(payloadKey) === attempt) pendingPeopleSubmissions.delete(payloadKey);
    if (!controller.signal.aborted && dialogState === request && peopleDialog.open) {
      request.saving = false;
      let message = error.message;
      if (error.code === 'invitees') message = '追加できない職員がいます。選択から外すか、候補を選び直してください。';
      if (connectionFailed(error)) {
        message = creating ? '作成結果を確認できませんでした。同じ内容で作成を再試行してください。'
          : '招待結果を確認できませんでした。同じ相手への招待を再試行してください。';
      }
      submit.textContent = peopleSubmitLabel(request);
      status(feedback, message);
      submit.removeAttribute('aria-disabled');
      back.disabled = false;
      cancel.disabled = false;
      for (const button of byId('people-review-list').querySelectorAll('button')) button.disabled = false;
    }
  } finally {
    if (request.request === controller) request.request = null;
  }
}

function uploadCancelAction(upload) {
  if (!upload?.request || upload.request.signal.aborted) return null;
  if (upload.preparingRetry) return '再送';
  if (upload.checkingReceipt) return '照会';
  return upload.transferring ? '転送' : null;
}

function renderUploadProgress({ upload, fileFeedback } = {}) {
  const progress = byId('upload-progress');
  const feedback = byId('upload-status');
  const sending = Boolean(upload?.request);
  const cancelAction = uploadCancelAction(upload);
  const cancelButton = byId('cancel-upload');
  if (!cancelAction && document.activeElement === cancelButton) byId('upload-name').focus({ preventScroll: true });
  if (cancelAction) cancelButton.textContent = `${cancelAction}を中止`;
  cancelButton.hidden = !cancelAction;
  byId('discard-file').hidden = Boolean(cancelAction);
  const message = sending
    ? (upload.transferring ? 'ファイルを転送中…' : '送信結果を確認中…')
    : (fileFeedback?.message ?? '');
  if (feedback.textContent !== message) status(feedback, message, sending || fileFeedback?.confirmed);
  byId('view-sent-file').hidden = sending || !fileFeedback?.messageId;
  if (sending && upload.transferring) {
    progress.max = Math.max(upload.file.size, 1);
    progress.value = upload.loaded;
    progress.hidden = false;
  } else {
    progress.hidden = true;
    progress.removeAttribute('max');
    progress.removeAttribute('value');
  }
}

function pendingSubmissionNotice(submissions) {
  const files = submissions.filter(attempt => attempt.kind === 'file').length;
  const texts = submissions.length - files;
  return [
    texts && `送信結果を確認できていない前の本文が${texts}件あります。`,
    files && `送信結果を確認できていない前の添付が${files}件あります。`,
  ].filter(Boolean).join(' ');
}

function previousSubmissionNotice(draft) {
  const check = draft.previousSubmissionCheck;
  if (check) return `前の送信結果を確認中… ${check.completed}/${check.total}件の照会が終了`;
  if (draft.previousSubmissionCheckPaused) {
    return ['前の送信結果の照会を中止しました。', pendingSubmissionNotice(draft.previousSubmissions)]
      .filter(Boolean).join(' ');
  }
  return draft.previousSubmissionFeedback ?? pendingSubmissionNotice(draft.previousSubmissions);
}

function renderPreviousSubmissionStatus(draft) {
  const feedback = byId('previous-submission-status');
  const notice = previousSubmissionNotice(draft);
  const success = Boolean(draft.previousSubmissionCheck || !draft.previousSubmissions.length);
  if (feedback.textContent !== notice || feedback.classList.contains('success') !== success) {
    status(feedback, notice, success);
  }
}

function renderPreviousReceiptPosts(channel) {
  if (channel && active !== channel) return;
  const details = byId('previous-receipt-posts');
  const list = byId('previous-receipt-list');
  const posts = channel?.draft.previousReceiptPosts ?? [];
  details.hidden = !posts.length;
  if (!posts.length) {
    details.open = false;
    list.replaceChildren();
    return;
  }
  for (let index = list.childElementCount; index < posts.length; index += 1) {
    const { kind, id } = posts[index];
    const label = kind === 'file' ? '添付' : '本文';
    const button = element('button', `${index + 1}件目の${label}を表示`, 'button quiet');
    button.type = 'button';
    button.addEventListener('click', () => {
      if (active !== channel || !details.open || privacyView || pageIsHidden()) return;
      openPostContext(id, channel.id, '送信した投稿');
    });
    const item = element('li');
    item.append(button);
    list.append(item);
  }
}

function updateSendButton(draft) {
  const fileOnly = draft.upload && !messageInput.value.trim();
  messageInput.required = !draft.upload;
  byId('send').disabled = fileOnly ? Boolean(draft.upload.request)
    : Boolean(draft.attempt?.request || draft.previousSubmissionCheck?.pendingTexts > 0);
}

function renderComposer(channel) {
  if (!channel.ready) return;
  const { draft, title } = channel;
  const upload = draft.upload;
  const uploadName = byId('upload-name');
  const sendFileButton = byId('send-file');
  const discardFileButton = byId('discard-file');
  const cancelTextCheck = byId('cancel-text-receipt');
  const cancelPreviousCheck = byId('cancel-previous-submission-check');
  const focused = document.activeElement;
  const hadUploadFocus = uploadSelection.contains(focused);
  const sendingText = Boolean(draft.attempt?.request);
  const checkingText = sendingText && draft.attempt.checking;
  const previousCount = draft.previousSubmissions.length;
  const checkingPrevious = Boolean(draft.previousSubmissionCheck);
  const textStatus = sendingText
    ? (checkingText ? '送信結果を確認中…' : '送信中…')
    : draft.textFeedback?.message;
  updateSendButton(draft);
  byId('attach').disabled = Boolean(upload);
  status(byId('channel-status'), textStatus, sendingText || draft.textFeedback?.confirmed);
  cancelTextCheck.hidden = !checkingText;
  byId('view-sent-text').hidden = sendingText || !draft.textFeedback?.messageId;
  renderPreviousSubmissionStatus(draft);
  cancelPreviousCheck.hidden = !checkingPrevious;
  renderPreviousReceiptPosts(channel);
  byId('reply-draft').hidden = !draft.reply;
  byId('reply-draft-author').textContent = draft.reply ? `返信先 ${draft.reply.author}` : '';
  byId('reply-draft-text').textContent = draft.reply?.excerpt ?? '';
  renderUploadProgress(draft);
  uploadSelection.hidden = !upload;
  uploadName.textContent = upload ? `${upload.name} · ${formatSize(upload.file.size)}` : '';
  byId('upload-target').textContent = upload ? `送信先 ${title}` : '';
  sendFileButton.textContent = upload?.attempted && !upload.request ? '添付を再送' : '添付を送信';
  if (upload?.request && (focused === sendFileButton || focused === discardFileButton
    || (focused === byId('send') && !messageInput.value.trim()))) {
    uploadName.focus({ preventScroll: true });
  }
  sendFileButton.disabled = Boolean(upload?.request);
  discardFileButton.disabled = Boolean(upload?.request);
  const unconfirmed = [draft.attempt, upload].filter(attempt => attempt?.unconfirmed);
  checkSubmissions.hidden = !unconfirmed.length && !previousCount;
  const canCheck = unconfirmed.some(attempt => !attempt.request) || (previousCount > 0 && !checkingPrevious);
  checkSubmissions.setAttribute('aria-disabled', String(!canCheck));
  composer.hidden = false;
  if (!upload && hadUploadFocus) byId('attach').focus({ preventScroll: true });
  if (checkSubmissions.hidden && focused === checkSubmissions) messageInput.focus({ preventScroll: true });
  if ((cancelTextCheck.hidden && focused === cancelTextCheck) || (!checkingPrevious && focused === cancelPreviousCheck)) {
    (canCheck ? checkSubmissions : messageInput).focus({ preventScroll: true });
  }
}

function newRequestId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function sendError(error) {
  return error.code === 'network' || error.code === 'server'
    ? '送信結果を確認できませんでした。再送できます。'
    : error.message;
}

async function submitMessage(path, options, timeout) {
  const response = await apiWithTimeout(path, { ...options, method: 'POST' }, timeout);
  const id = response.item?.id;
  if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('network');
  return response;
}

function refreshComposer(draft, sent) {
  if (active?.draft !== draft) return;
  if (sent) {
    if (messageInput.value !== draft.text) messageInput.value = draft.text;
    if (!active.moreNewer) void refreshMessages(active);
  }
  renderComposer(active);
}

function confirmedPostId(receipt) {
  const id = receipt?.messageId;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function completeSubmission(draft, field, attempt, receipt) {
  const checkingText = field === 'attempt';
  if (receipt) {
    draft[checkingText ? 'textFeedback' : 'fileFeedback'] = {
      message: checkingText ? '本文の送信を確認しました。' : '添付の送信を確認しました。',
      confirmed: true,
      messageId: confirmedPostId(receipt),
    };
  }
  if (checkingText) {
    if (draft.text === attempt.source && (draft.reply?.id ?? null) === attempt.replyTo) {
      draft.text = '';
      delete draft.reply;
    }
  }
  delete draft[field];
}

function finishSubmission(draft, field, attempt) {
  delete attempt.request;
  delete attempt.checking;
  delete attempt.checkingReceipt;
  refreshComposer(draft, !draft[field]);
  if (attempt.recheckOnFinish) {
    delete attempt.recheckOnFinish;
    if (active?.draft === draft && draft[field] === attempt) void recheckChannelSubmission(active, field);
  }
}

function recheckChannelSubmissions(channel, { manual = false } = {}) {
  for (const field of ['attempt', 'upload']) {
    if (manual && channel?.draft[field]?.request) continue;
    void recheckChannelSubmission(channel, field);
  }
  if (manual || !channel?.draft.previousSubmissionCheckPaused) void recheckPreviousSubmissions(channel);
}

checkSubmissions.addEventListener('click', () => recheckChannelSubmissions(active, { manual: true }));
byId('cancel-text-receipt').addEventListener('click', () => {
  if (!active?.ready || privacyView || pageIsHidden()) return;
  const { draft } = active;
  const attempt = draft.attempt;
  if (!attempt?.checking || !attempt.request || attempt.request.signal.aborted) return;
  delete attempt.recheckOnFinish;
  draft.textFeedback = { message: '本文の保存結果の照会を中止しました。もう一度確認できます。' };
  attempt.request.abort();
});
byId('cancel-previous-submission-check').addEventListener('click', () => {
  if (!active?.ready || privacyView || pageIsHidden()) return;
  const { draft } = active;
  if (!draft.previousSubmissionCheck) return;
  draft.previousSubmissionCheckPaused = true;
  draft.previousSubmissionCheck.request.abort();
});

function interruptPreviousSubmissionCheck(draft) {
  const check = draft?.previousSubmissionCheck;
  if (!check) return;
  delete draft.previousSubmissionCheck;
  check.request.abort();
}

for (const [id, feedback] of [['view-sent-text', 'textFeedback'], ['view-sent-file', 'fileFeedback']]) {
  const button = byId(id);
  button.addEventListener('click', () => {
    if (button.hidden || !active?.ready || privacyView || pageIsHidden()) return;
    const messageId = active.draft[feedback]?.messageId;
    if (messageId) openPostContext(messageId, active.id, '送信した投稿');
  });
}

async function recheckPreviousSubmissions(channel) {
  if (active !== channel || !channel?.ready || privacyView || pageIsHidden()) return;
  const { draft } = channel;
  if (!draft.previousSubmissions.length || draft.previousSubmissionCheck) return;
  delete draft.previousSubmissionCheckPaused;
  delete draft.previousSubmissionFeedback;
  const attempts = draft.previousSubmissions.slice();
  const request = new AbortController();
  const check = {
    request,
    total: attempts.length,
    completed: 0,
    pendingTexts: attempts.filter(attempt => attempt.kind === 'text').length,
  };
  draft.previousSubmissionCheck = check;
  refreshComposer(draft, false);
  const path = `/api/channels/${channel.id}/submission-status?include=message`;
  const concurrency = 4;
  const texts = { saved: 0, missing: 0, unknown: 0 };
  const files = { saved: 0, missing: 0, unknown: 0 };
  const missingReceipts = new Set();
  const previousPosts = draft.previousReceiptPosts ??= [];
  const postIds = new Set(previousPosts.map(post => post.id));
  let next = 0;
  async function checkRemaining() {
    while (!request.signal.aborted && next < attempts.length) {
      const attempt = attempts[next];
      next += 1;
      const receipt = await apiWithTimeout(path, { requestId: attempt.id, signal: request.signal }).catch(() => null);
      if (request.signal.aborted) return;
      check.completed += 1;
      const isText = attempt.kind === 'text';
      const counts = isText ? texts : files;
      if (receipt?.saved === true) {
        draft.previousSubmissions = draft.previousSubmissions.filter(pending => pending !== attempt);
        counts.saved += 1;
        const id = confirmedPostId(receipt);
        if (id && !postIds.has(id)) {
          postIds.add(id);
          previousPosts.push({ id, kind: attempt.kind });
          if (active?.draft === draft) renderPreviousReceiptPosts(active);
        }
      } else if (receipt?.saved === false) missingReceipts.add(attempt);
      if (isText) check.pendingTexts -= 1;
      if (isText && check.pendingTexts === 0) refreshComposer(draft, false);
      else if (active?.ready && active.draft === draft) renderPreviousSubmissionStatus(draft);
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, attempts.length) }, checkRemaining));
    if (request.signal.aborted) return;
    const checked = new Set(attempts);
    const newSubmissions = [];
    // The composer may have retried a text while waiting for attachment receipts.
    for (const pending of draft.previousSubmissions) {
      if (checked.has(pending)) {
        const counts = pending.kind === 'text' ? texts : files;
        counts[missingReceipts.has(pending) ? 'missing' : 'unknown'] += 1;
      } else newSubmissions.push(pending);
    }
    draft.previousSubmissionFeedback = [
      texts.saved && `前の本文${texts.saved}件の保存を確認しました。`,
      texts.missing && `前の本文${texts.missing}件の保存記録が見つかりません。同じ内容で再送できます。`,
      texts.unknown && `前の本文${texts.unknown}件の保存結果を照会できませんでした。「送信結果を確認」で再取得できます。`,
      files.saved && `前の添付${files.saved}件の保存を確認しました。`,
      files.missing && `前の添付${files.missing}件の保存記録が見つかりません。`,
      files.unknown && `前の添付${files.unknown}件の保存結果を照会できませんでした。「送信結果を確認」で再取得できます。`,
      pendingSubmissionNotice(newSubmissions),
    ].filter(Boolean).join(' ');
  } finally {
    if (draft.previousSubmissionCheck === check) {
      delete draft.previousSubmissionCheck;
      refreshComposer(draft, texts.saved + files.saved > 0);
    }
  }
}

async function recheckChannelSubmission(channel, field) {
  if (active !== channel || !channel?.ready || privacyView || pageIsHidden()) return;
  const { draft } = channel;
  const attempt = draft[field];
  if (attempt?.request) {
    attempt.recheckOnFinish = true;
    return;
  }
  if (!attempt?.unconfirmed) return;
  const checkingText = field === 'attempt';
  const feedback = checkingText ? 'textFeedback' : 'fileFeedback';
  const request = new AbortController();
  attempt.request = request;
  if (checkingText) {
    attempt.checking = true;
  } else {
    attempt.transferring = false;
    attempt.checkingReceipt = true;
  }
  refreshComposer(draft, false);
  try {
    const receipt = await apiWithTimeout(`/api/channels/${channel.id}/submission-status?include=message`, {
      requestId: attempt.id, signal: request.signal,
    });
    if (request.signal.aborted) return;
    if (receipt.saved === true) completeSubmission(draft, field, attempt, receipt);
    else if (receipt.saved === false) {
      draft[feedback] = { message: checkingText
        ? '前回の本文の保存記録が見つかりません。再送できます。'
        : '添付の保存記録が見つかりません。再送できます。' };
    } else throw new ApiError('network');
  } catch {
    if (!request.signal.aborted) {
      const content = checkingText ? '本文' : '添付';
      draft[feedback] = { message: `${content}の保存結果を照会できませんでした。「送信結果を確認」で再取得できます。` };
    }
  } finally {
    finishSubmission(draft, field, attempt);
  }
}

messageInput.addEventListener('input', () => {
  if (!active) return;
  active.draft.text = messageInput.value;
  if (active.ready) updateSendButton(active.draft);
});

byId('clear-reply').addEventListener('click', () => {
  if (!active?.draft.reply) return;
  delete active.draft.reply;
  renderComposer(active);
  messageInput.focus();
});

composer.addEventListener('submit', async event => {
  event.preventDefault();
  const channel = active;
  if (!channel?.ready || privacyView || pageIsHidden()) return;
  const { draft } = channel;
  const source = messageInput.value;
  const text = source.trim();
  if (!text && draft.upload) {
    await sendFile(channel);
    return;
  }
  if (draft.attempt?.request || draft.previousSubmissionCheck?.pendingTexts > 0) return;
  const replyTo = draft.reply?.id ?? null;
  if (!text) {
    draft.textFeedback = { message: textErrors.message };
    renderComposer(channel);
    return;
  }
  if (draft.attempt?.text !== text || draft.attempt?.replyTo !== replyTo) {
    const previous = draft.previousSubmissions;
    const index = previous.findIndex(attempt => attempt.kind === 'text' && attempt.text === text && attempt.replyTo === replyTo);
    if (draft.attempt?.unconfirmed) previous.push({ ...draft.attempt, kind: 'text' });
    draft.attempt = index >= 0 ? previous.splice(index, 1)[0] : { text, replyTo, id: newRequestId() };
    delete draft.previousSubmissionFeedback;
  }
  const attempt = draft.attempt;
  const request = new AbortController();
  attempt.source = source;
  attempt.request = request;
  attempt.checking = Boolean(attempt.unconfirmed);
  delete draft.textFeedback;
  renderComposer(channel);
  const setChecking = checking => {
    attempt.checking = checking;
    refreshComposer(draft, false);
  };
  try {
    const receiptPath = `/api/channels/${channel.id}/submission-status?include=message`;
    const { receipt } = await submitWithReceipt(attempt, request.signal, receiptPath, () => {
      setChecking(false);
      return submitMessage(`/api/channels/${channel.id}/messages`, {
        payload: { text, replyTo }, requestId: attempt.id, signal: request.signal,
      }, submissionTimeout);
    }, () => setChecking(true));
    if (!request.signal.aborted) completeSubmission(draft, 'attempt', attempt, receipt);
  } catch (error) {
    if (!request.signal.aborted) draft.textFeedback = { message: sendError(error) };
  } finally {
    finishSubmission(draft, 'attempt', attempt);
  }
});

async function savedSubmission(path, requestId, signal, validReceipt) {
  try {
    const result = await apiWithTimeout(path, { requestId, signal });
    // An explicit negative receipt differs from an unavailable receipt.
    if (result.saved === false) return false;
    return result.saved === true && (!validReceipt || validReceipt(result)) ? result : null;
  } catch (error) {
    if (signal.aborted || !connectionFailed(error)) throw error;
    return null;
  }
}

async function submitWithReceipt(attempt, signal, receiptPath, submit, checking, { validReceipt, requireKnownReceipt = false } = {}) {
  const confirmSubmission = () => {
    checking();
    return savedSubmission(receiptPath, attempt.id, signal, validReceipt);
  };
  if (attempt.unconfirmed) {
    const receipt = await confirmSubmission();
    if (signal.aborted) throw new ApiError('network');
    if (receipt) return { receipt };
    if (requireKnownReceipt && receipt === null) throw new ApiError('file_receipt_unknown');
  }
  try {
    return { response: await submit() };
  } catch (error) {
    if (signal.aborted || !connectionFailed(error)) throw error;
    attempt.unconfirmed = true;
    const receipt = await confirmSubmission();
    if (receipt) return { receipt };
    throw error;
  }
}

async function sendFile(channel) {
  if (!channel?.ready || active !== channel || privacyView || pageIsHidden()) return;
  const { draft } = channel;
  const upload = draft.upload;
  if (!upload || upload.request) return;
  const request = new AbortController();
  upload.attempted = true;
  upload.request = request;
  upload.loaded = 0;
  upload.preparingRetry = Boolean(upload.unconfirmed);
  upload.transferring = !upload.preparingRetry;
  delete draft.fileFeedback;
  renderComposer(channel);

  const updateProgress = () => {
    if (active?.draft === draft && active.ready) renderUploadProgress(draft);
  };
  try {
    const receiptPath = `/api/channels/${channel.id}/submission-status?include=message`;
    const { receipt } = await submitWithReceipt(upload, request.signal, receiptPath, () => {
      delete upload.preparingRetry;
      delete upload.checkingReceipt;
      upload.transferring = true;
      updateProgress();
      return submitMessage(`/api/channels/${channel.id}/files`, {
        file: upload.file, fileName: upload.name, requestId: upload.id,
        signal: request.signal,
        onProgress(loaded, transferred) {
          upload.loaded = loaded;
          upload.transferring = !transferred;
          updateProgress();
        },
      }, fileSendTimeout);
    }, () => {
      upload.transferring = false;
      upload.checkingReceipt = true;
      updateProgress();
    }, { requireKnownReceipt: true });
    completeSubmission(draft, 'upload', upload, receipt);
  } catch (error) {
    if (!request.signal.aborted) draft.fileFeedback = { message: sendError(error) };
  } finally {
    delete upload.preparingRetry;
    finishSubmission(draft, 'upload', upload);
  }
}

function closeFilePicker() {
  filePicker?.remove();
  filePicker = null;
}

function selectAttachment(draft, file) {
  const name = normalizeAttachmentName(file.name);
  if (file.size > 16 * 1024 * 1024) {
    draft.fileFeedback = { message: textErrors.size };
  } else if (!name) {
    draft.fileFeedback = { message: textErrors.filename };
  } else {
    delete draft.fileFeedback;
    draft.upload = { file, name, id: newRequestId() };
  }
  if (active?.draft === draft) {
    renderComposer(active);
    if (draft.upload) byId('upload-name').focus();
  }
}

byId('attach').addEventListener('click', event => {
  if (!active?.ready || active.draft.upload) return;
  closeFilePicker();
  const operator = account;
  const { id, draft } = active;
  const input = element('input');
  input.type = 'file';
  input.hidden = true;
  filePicker = input;
  event.currentTarget.before(input);
  input.addEventListener('cancel', () => {
    if (filePicker === input) closeFilePicker();
  });
  input.addEventListener('change', () => {
    if (filePicker !== input) return;
    const [file] = input.files;
    closeFilePicker();
    if (!file || account !== operator || drafts.get(id) !== draft || draft.upload) return;
    selectAttachment(draft, file);
  });
  input.click();
});

function draggedFiles(event) {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files');
}

function canDropAttachment(event) {
  return active?.ready && !active.draft.upload && !privacyView && !pageIsHidden()
    && visiblePage === 'chat' && byId('channel').contains(event.target);
}

document.addEventListener('dragover', event => {
  if (!draggedFiles(event)) return;
  event.preventDefault();
  const canDrop = canDropAttachment(event);
  event.dataTransfer.dropEffect = canDrop ? 'copy' : 'none';
  composer.classList.toggle('file-drop-target', Boolean(canDrop));
});
document.addEventListener('dragleave', event => {
  if (!(event.relatedTarget instanceof Node) || !byId('channel').contains(event.relatedTarget)) {
    composer.classList.remove('file-drop-target');
  }
});
document.addEventListener('drop', event => {
  composer.classList.remove('file-drop-target');
  if (!draggedFiles(event)) return;
  event.preventDefault();
  if (!canDropAttachment(event)) return;
  const { files } = event.dataTransfer;
  const { draft } = active;
  if (files.length !== 1) {
    draft.fileFeedback = { message: 'ファイルを1件ずつ添付してください。' };
    renderComposer(active);
    return;
  }
  closeFilePicker();
  selectAttachment(draft, files[0]);
});
byId('send-file').addEventListener('click', () => void sendFile(active));
byId('cancel-upload').addEventListener('click', () => {
  if (!active?.ready || privacyView || pageIsHidden()) return;
  const { draft } = active;
  const { upload } = draft;
  const action = uploadCancelAction(upload);
  if (!action) return;
  upload.unconfirmed = true;
  delete upload.recheckOnFinish;
  draft.fileFeedback = { message: action === '照会'
    ? '添付の保存結果の照会を中止しました。もう一度確認できます。'
    : `添付の${action}を中止しました。送信結果を確認するか、再送できます。` };
  upload.request.abort();
});
byId('discard-file').addEventListener('click', () => {
  if (!active?.draft.upload || active.draft.upload.request) return;
  const { draft } = active;
  if (draft.upload.unconfirmed) {
    draft.previousSubmissions.push({ kind: 'file', id: draft.upload.id });
    delete draft.previousSubmissionFeedback;
  }
  delete draft.upload;
  delete draft.fileFeedback;
  renderComposer(active);
  if (document.activeElement !== byId('attach')) byId('attach').focus();
});

async function restoreSession() {
  const target = readLogoutMarker();
  if (target) {
    enterPendingLogout(target);
    void confirmPendingLogout();
    return;
  }
  if (hiddenSession) {
    holdPrivateView();
    showHiddenChat();
    return;
  }
  const request = new AbortController();
  restoreRequest = request;
  try {
    const result = await apiWithTimeout('/api/me', { restore: true, signal: request.signal });
    if (!request.signal.aborted && !authBusy && !account) {
      requireSessionReply(result);
      applySession(result);
    }
  } catch (error) {
    if (!request.signal.aborted && error.code !== 'login' && !account) showBanner(error.message);
  } finally {
    restoreRequest = null;
  }
}

function pageIsHidden() {
  return pageAway || document.hidden;
}

function captureChatFocus() {
  const target = memberConfirmation?.button ?? document.activeElement;
  if (visiblePage !== 'chat') return null;
  if (channelList.contains(target)) {
    return {
      entry: {
        id: Number(target.dataset.id),
        position: [...channelList.children].indexOf(target),
        inView: channelEntryInView(target),
      },
    };
  }
  if (channelSidebar.contains(target)) return { sidebarTarget: target };
  if (active && channelHeader.contains(target)) return { channel: active, target };
  if (peopleDialog.open && (target === byId('close-people') || target === byId('people-invite-back'))) {
    return { channel: active, target };
  }
  if (peopleDialog.open && dialogState?.picker && !dialogState.review) {
    if (target === peopleSearch || target === byId('new-title')) return { channel: active, target };
    if (target?.matches('#people-picker .people-pagination button')) {
      return { channel: active, invitee: { state: dialogState, control: target.id } };
    }
    if (peopleCandidates.contains(target) && target?.matches('input[type="checkbox"]')) {
      return { channel: active, invitee: { state: dialogState, id: target.value } };
    }
  }
  if (!active?.ready) return null;
  if (peopleDialog.open && dialogState?.mode === 'view') {
    if (target === memberSearch) return { channel: active, target };
    if ([memberPrevious, memberNext, memberRetry, memberInvite].includes(target) || target?.matches('#people-management button[id]')) {
      return { channel: active, memberAction: { state: dialogState, control: target.id } };
    }
    const row = target?.closest('#people-options [data-member-id]');
    const label = target?.getAttribute('aria-label');
    if (row && label) return { channel: active, memberAction: { state: dialogState, id: row.dataset.memberId, label } };
  }
  if (historySearchDialog.open && historySearch?.contextTarget) {
    const post = { state: historySearch, id: historySearch.contextTarget };
    if (target === byId('history-context-pin') || target === byId('history-context-withdraw')) {
      return { channel: active, postContext: { ...post, control: target } };
    }
    const row = target?.closest('#history-context-messages [data-message-id]');
    if (row) {
      const selector = target.matches('a') ? 'a' : 'button.reply-action';
      if (target.matches(selector)) return { channel: active, postContext: { ...post, item: Number(row.dataset.messageId), selector } };
    }
  }
  if (historySearch?.mode && historySearchDialog.open) {
    const row = target?.closest('#history-search-list [data-search-id]');
    if (row) {
      return {
        channel: active,
        result: { state: historySearch, id: Number(row.dataset.searchId), download: target.matches('a') },
      };
    }
    if (target === byId('history-search-more') || target === byId('history-results-retry')) {
      return { channel: active, result: { state: historySearch, control: target } };
    }
    if (byId('history-search-results').contains(target)
      || (!historySearch.contextTarget && target === byId('close-history-search'))) return { channel: active, target };
  }
  if (!history.contains(target) && !composer.contains(target)) return null;
  if (uploadSelection.contains(target)) return { channel: active, target, upload: active.draft.upload };
  return { channel: active, target };
}

function restoreChatFocus(saved) {
  if (!saved || visiblePage !== 'chat') return;
  if (saved.entry) {
    renderChannelList(undefined, saved.entry);
    return;
  }
  if (saved.sidebarTarget) {
    const target = saved.sidebarTarget;
    if (channelPages.contains(target) && (channelPages.hidden || target.disabled)) focusAvailableChannelPage();
    else target.focus({ preventScroll: true });
    return;
  }
  if (active !== saved.channel) {
    if (!active) focusChannelList();
    return;
  }
  if (saved.memberAction) {
    if (peopleDialog.open && dialogState === saved.memberAction.state) byId('close-people').focus({ preventScroll: true });
    return;
  }
  if (saved.invitee) {
    if (peopleDialog.open && dialogState === saved.invitee.state && !dialogState.review) byId('close-people').focus({ preventScroll: true });
    return;
  }
  if (saved.result || saved.postContext) return;
  if (saved.upload) {
    if (active.draft.upload !== saved.upload) {
      (active.draft.upload ? byId('message') : byId('attach')).focus({ preventScroll: true });
    } else {
      (saved.target.disabled ? byId('upload-name') : saved.target).focus({ preventScroll: true });
    }
    return;
  }
  if (saved.target.isConnected) saved.target.focus({ preventScroll: true });
  if (document.activeElement !== saved.target) history.focus({ preventScroll: true });
}

function holdPrivateView(focusAfter = privacyView?.focusAfter) {
  channelJoin.close();
  closeMessageEditor();
  closeReactionPicker();
  closeAttachmentPreview();
  composer.classList.remove('file-drop-target');
  const clearedName = clearCredentialDraft([applicationName]);
  if ((clearCredentialDraft(authCredentialInputs) || clearedName) && !account && !authBusy) {
    status(authStatus, clearedName ? '画面を離れたため、氏名とパスワードの入力欄を消去しました。もう一度入力してください。'
      : '画面を離れたため、パスワードや認証・再設定コードを消去しました。もう一度入力してください。');
  }
  if (!account && !hiddenSession) return;
  const chatFocus = privacyView?.chatFocus ?? captureChatFocus();
  const adminFocus = privacyView?.adminFocus ?? (visiblePage === 'admin'
    ? (adminConfirmation?.focus ?? (issueDialog.open ? issueTarget?.adminFocus : captureAdminActionFocus()))
    : null);
  let eventsFocus = privacyView?.eventsFocus;
  let sessionFormFocus = privacyView?.sessionFormFocus;
  if (withdrawalDialog.open) withdrawalDialog.close();
  if (issueDialog.open) {
    issueDialog.close();
    clearIssuedCode();
  }
  if (accountSettings.open && sessionView) {
    const focused = document.activeElement;
    if (!focusAfter && revokeForm.contains(focused)) {
      focusAfter = byId('settings-sessions');
      if (!sessionView.busy) sessionFormFocus = sessionView;
    } else if (!focusAfter && focused === byId('refresh-sessions')) focusAfter = focused;
    invalidateSessionOverview(sessionView);
  }
  if (accountSettings.open && !passwordForm.hidden && clearCredentialDraft(passwordInputs)) {
    if (!focusAfter && passwordForm.contains(document.activeElement)) focusAfter = byId('current-password');
    if (!passwordChange) status(byId('password-status'), '画面を隠したため、パスワード欄を消去しました。もう一度入力してください。');
  }
  if (visiblePage === 'admin') {
    const focused = document.activeElement;
    if (!focusAfter && (adminFocus || focused === adminRefresh)) focusAfter = adminRefresh;
    if (!focusAfter && (focused === adminSearch || adminSections.some(section => byId(section).contains(focused)))) focusAfter = adminSearch;
    if (!focusAfter && focused === byId('events-refresh')) focusAfter = focused;
    if (!focusAfter && focused === byId('events-older')) {
      focusAfter = byId('events-title');
      eventsFocus = focused;
    }
    invalidateAdminDirectory();
    invalidateAccountEvents();
  }
  if (dialogState?.mode === 'events') {
    if (!focusAfter && ['people-events-refresh', 'people-events-older'].includes(document.activeElement?.id)) focusAfter = byId('close-people');
    invalidateChannelAccessEvents(dialogState);
  }
  if (dialogState?.mode === 'rename') {
    dialogState.request?.abort();
    dialogState.request = null;
    renderChannelRenameControls(dialogState);
  }
  if (dialogState?.mode === 'view') invalidateMemberPage(dialogState);
  if (dialogState?.picker) {
    if (!focusAfter && !chatFocus?.invitee && peopleCandidates.contains(document.activeElement)) focusAfter = peopleSearch;
    invalidateInviteePicker(dialogState);
  }
  clearTimeout(privacyView?.retryTimer);
  privacyView?.request?.abort();
  privacyView = { request: null, focusAfter, chatFocus, adminFocus, eventsFocus, sessionFormFocus };
  // Keep the validator while invalidating a list request from before the screen was hidden.
  channelListSnapshot = { ...channelListSnapshot };
  active?.pollRequest?.abort();
  active?.olderRequest?.abort();
  const draft = active?.draft;
  if (!draft?.previousSubmissionCheckPaused) interruptPreviousSubmissionCheck(draft);
  historySearch?.contextRequest?.abort();
  if (historySearch?.filters || historySearch?.mode === 'pins') {
    historySearch.request?.abort();
    historySearch.request = null;
    historySearch.before = null;
    historySearch.reloadResults = true;
    byId('history-search-list').replaceChildren();
    byId('history-search-more').hidden = true;
    byId('history-results-retry').hidden = true;
    status(byId('history-search-status'));
  }
  document.body.dataset.privacyCheck = 'pending';
}

function connectionFailed(error) {
  return error.code === 'network' || error.code === 'server';
}

function showPrivacyCheck(message, { label = '再試行', checking = false } = {}) {
  byId('privacy-status').textContent = message;
  const retry = byId('privacy-retry');
  retry.textContent = checking ? '確認中…' : label;
  retry.setAttribute('aria-disabled', String(checking));
  retry.hidden = false;
  if (!privacyScreen.open) privacyScreen.showModal();
}

function showHiddenChat() {
  byId('privacy-title').textContent = 'チャット画面を隠しています';
  showPrivacyCheck('再表示する前に、ログインと閲覧権限を確認します。', { label: '表示を確認する' });
}

function schedulePrivacyRetry(view) {
  const delay = view.retryDelay ?? privacyRetryDelay;
  view.retryDelay = Math.min(maxPrivacyRetryDelay, delay * 2);
  view.retryTimer = setTimeout(() => {
    // The intranet server can still respond when the browser reports offline.
    if (privacyView === view) void verifyPrivateView();
  }, delay);
}

function showConnectionCheck() {
  if (!account || privacyView || pageIsHidden()) return;
  holdPrivateView();
  schedulePrivacyRetry(privacyView);
  showPrivacyCheck('更新できませんでした。接続が戻ると再確認します。');
}

function closePrivacyView() {
  clearTimeout(privacyView?.retryTimer);
  privacyView?.request?.abort();
  privacyView = null;
  if (privacyScreen.open) privacyScreen.close();
  byId('privacy-title').textContent = '表示を確認しています';
  delete document.body.dataset.privacyCheck;
}

async function verifyPrivateView(explicit = false) {
  const view = privacyView;
  const concealedSession = hiddenSession;
  if (!view || view.request || pageIsHidden() || (concealedSession && !explicit)) return;
  if (!explicit && hideWhenIdle()) return;
  const savedLogout = readLogoutMarker();
  if (savedLogout && savedLogout === (currentLogoutTarget ?? concealedSession)) {
    enterPendingLogout(savedLogout);
    void confirmPendingLogout();
    return;
  }
  clearTimeout(view.retryTimer);
  const request = new AbortController();
  view.request = request;
  const timeout = setTimeout(() => request.abort(), viewTimeout);
  try {
    showPrivacyCheck(passwordChange?.checking
      ? 'パスワードの変更結果を受け取れませんでした。ログイン状態を確認します。'
      : 'ログインと閲覧権限を確認します。', { checking: true });
    while (privacyView === view && !pageIsHidden()) {
      const channel = active;
      const snapshot = channelListSnapshot;
      const draftsAtRequest = new Map(drafts);
      const signal = request.signal;
      const query = channel ? `?channel=${channel.id}&withdrawalsAfter=${channel.withdrawalsThrough}` : '';
      const [result, list] = await Promise.all([
        api(`/api/me${query}`, { signal }),
        account && visiblePage === 'chat' ? api('/api/channels', { signal, etag: snapshot.etag }) : null,
      ]);
      if (privacyView !== view || pageIsHidden()) return;
      requireSessionReply(result);
      if (concealedSession && result.logoutTarget !== concealedSession) {
        closeChangedSession('session_changed');
        return;
      }
      if (!account) {
        setHiddenSession(null);
        applySession(result, explicit);
        return;
      }
      if (result.user.id !== account.id || result.user.role !== account.role || result.logoutTarget !== currentLogoutTarget) {
        closeChangedSession('session_changed');
        return;
      }
      if (channel && active === channel) requireSessionChannel(result.channel);
      if (list) {
        if (channelListSnapshot !== snapshot) continue;
        requireChannelList(list.data);
        const items = list.data?.items ?? snapshot.items;
        if (channel && active === channel && result.channel !== null && !items.some(item => item.id === channel.id)) {
          throw new ApiError('network');
        }
        applyChannelList(list, draftsAtRequest);
      }
      if (channel && active === channel) {
        if (result.channel === null) forgetChannel(channel.id, true);
        else {
          requireChannelReadPosition(result.channel);
          setMemberCount(result.channel.memberCount);
          setChannelManagement(channel, result.channel.canManage);
          setChannelTitle(channel, result.channel.title);
          if (applyWithdrawalPage(channel, result.channel.withdrawals)) await loadChannelUpdates(channel, false, request);
          else applyChannelReadPosition(channel, result.channel);
          updateUnreadDivider(channel);
          renderHistoryJump(channel);
        }
      }
      if (!active || active === channel) break;
    }
    if (privacyView !== view || pageIsHidden()) return;
    if (request.signal.aborted) throw new ApiError('network');
    if (!explicit && hideWhenIdle()) return;
    if (concealedSession) setHiddenSession(null);
    if (explicit) restartIdleHide();
    closePrivacyView();
    if (view.focusAfter) view.focusAfter.focus();
    else restoreChatFocus(view.chatFocus);
    if (passwordChange?.checking) {
      passwordChange = null;
      setPasswordChangeBusy(false);
      passwordChangeNotice = 'パスワードの変更結果を確認できませんでした。現在のログインで操作を続けられます。';
      showBanner(passwordChangeNotice);
    }
    if (accountSettings.open && sessionView) {
      void loadSessionOverview(sessionView, { restoreFormFocus: view.sessionFormFocus === sessionView });
    }
    if (visiblePage === 'chat') {
      if (peopleDialog.open && dialogState?.mode === 'view') {
        const state = dialogState;
        const members = loadMemberPage(state);
        const saved = view.chatFocus?.memberAction;
        if (saved?.state === state) void members.then(() => restoreMemberActionFocus(saved));
      }
      if (peopleDialog.open && dialogState?.mode === 'events') void loadChannelAccessEvents();
      if (peopleDialog.open && dialogState?.mode === 'rename') resumeChannelRename(dialogState);
      const people = dialogState;
      if (peopleDialog.open && people?.picker && !people.saving) {
        if (!people.review) {
          const candidates = loadInviteCandidates(people, people.picker.page);
          const saved = view.chatFocus?.invitee;
          if (saved?.state === people) void candidates.then(() => restoreInviteeFocus(saved));
        } else if (!pendingPeopleSubmissions.has(peopleSubmissionKey(people))) returnToInvitePicker(people);
      }
      const state = historySearch;
      if (historySearchDialog.open && state) {
        if (state.reloadResults) {
          const results = refreshHistoryResults(state);
          if (!state.contextTarget && view.chatFocus?.target !== document.activeElement
            && !historySearchForm.contains(document.activeElement)) {
            const fallback = byId(`history-mode-${state.mode}`);
            fallback.focus();
            const saved = view.chatFocus?.result;
            if (saved?.state === state) void results?.then(() => restoreSearchResultFocus(saved, fallback));
          }
        }
        if (state.contextTarget) void openHistoryContext(state.contextTarget, state.source, { returnFocus: view.chatFocus?.postContext });
      }
      void refreshMessages(active);
      recheckChannelSubmissions(active);
    } else {
      void loadAdmin(null, view.adminFocus);
      void loadAccountEvents(false, view.eventsFocus);
    }
  } catch (error) {
    if (privacyView !== view) return;
    request.abort();
    if (error.code === 'login' || error.code === 'session_changed') {
      closeChangedSession(error.code);
      return;
    }
    if (!concealedSession && connectionFailed(error)) {
      schedulePrivacyRetry(view);
      showPrivacyCheck('閲覧権限を確認できません。接続が戻ると再確認します。');
    } else showPrivacyCheck('閲覧権限を確認できません。接続を確認して再試行してください。');
  } finally {
    clearTimeout(timeout);
    if (privacyView === view) view.request = null;
  }
}

window.addEventListener('storage', event => {
  if (event.key === sessionChangeKey) {
    const target = event.newValue;
    if (!/^[a-f0-9]{32}$/.test(target ?? '') || target === currentLogoutTarget) return;
    if (account && !hiddenSession) {
      holdPrivateView();
      void verifyPrivateView();
    } else if (!pendingLogout && restoreRequest && !restoreRequest.signal.aborted) {
      restoreRequest.abort();
      showBanner(textErrors.session_changed);
    }
    return;
  }
  if (event.key !== logoutStorageKey) return;
  const target = readLogoutMarker();
  if (target) {
    if (currentLogoutTarget && target !== currentLogoutTarget) return;
    enterPendingLogout(target);
    void confirmPendingLogout();
  } else if (/^[a-f0-9]{32}$/.test(event.newValue ?? '')) {
    // Confirmation may have finished before this tab receives the first event.
    closedLogoutTarget = event.newValue;
    if (currentLogoutTarget === closedLogoutTarget || (restoreRequest && !restoreRequest.signal.aborted)) {
      enterPendingLogout(closedLogoutTarget);
      finishPendingLogout(closedLogoutTarget);
    }
  } else if (event.oldValue) finishPendingLogout(event.oldValue);
});
window.addEventListener('offline', showConnectionCheck);
window.addEventListener('online', () => {
  void confirmPendingLogout();
  void verifyPrivateView();
});
void restoreSession();
function refreshVisiblePage() {
  if (pageIsHidden()) return;
  if (pendingLogout) {
    void confirmPendingLogout();
    return;
  }
  if (!account || privacyView) return;
  if (visiblePage === 'chat') {
    void loadChannels();
    void refreshMessages(active);
  } else if (!syncing) {
    const owner = account;
    syncing = true;
    void apiWithTimeout('/api/me').catch(error => {
      if (account === owner && visiblePage === 'admin' && connectionFailed(error)) showConnectionCheck();
    }).finally(() => { syncing = false; });
  }
}

setInterval(refreshVisiblePage, 3000);
function resumeVisiblePage() {
  if (pageIsHidden()) holdPrivateView();
  else if (hideWhenIdle()) return;
  else if (hiddenSession) showHiddenChat();
  else if (privacyView) void verifyPrivateView();
  else refreshVisiblePage();
}
for (const event of ['pointerdown', 'keydown', 'click', 'wheel', 'input']) {
  document.addEventListener(event, noteChatActivity, { capture: true, passive: event === 'wheel' });
}
document.addEventListener('visibilitychange', resumeVisiblePage);
window.addEventListener('resize', positionReactionPicker);
window.addEventListener('pagehide', () => {
  pageAway = true;
  holdPrivateView();
});
window.addEventListener('pageshow', event => {
  const wasAway = pageAway;
  pageAway = false;
  if (wasAway || event.persisted) resumeVisiblePage();
});
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', fitVisibleViewport);
  window.visualViewport.addEventListener('scroll', fitVisibleViewport);
  fitVisibleViewport();
}
