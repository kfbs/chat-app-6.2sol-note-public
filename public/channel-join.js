export function bindChannelJoin({ request, getAccount, status }) {
  const byId = id => document.getElementById(`channel-join-${id}`);
  const dialog = byId('dialog');
  const list = byId('list');
  const feedback = byId('status');
  const reception = byId('reception');
  const refresh = byId('refresh');
  const more = byId('more');
  let view = null;

  function close() {
    view?.pending?.abort();
    view = null;
    list.replaceChildren();
    reception.hidden = true;
    more.hidden = true;
    status(feedback);
    if (dialog.open) dialog.close();
  }

  function action(label, run, accessibleLabel) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button secondary';
    button.textContent = label;
    if (accessibleLabel) button.setAttribute('aria-label', accessibleLabel);
    button.addEventListener('click', run);
    return button;
  }

  function rowFor(state, item) {
    const row = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = state.channel ? item.userId : item.title;
    row.append(label);
    if (!state.channel) {
      if (item.requested) {
        const pending = document.createElement('span');
        pending.className = 'status-label';
        pending.textContent = '申請中';
        row.append(pending);
      } else {
        row.append(action('申請する', () => void load(state, {
          path: `${state.path}/${item.id}`, method: 'POST', notice: '参加を申請しました。',
        }), `「${item.title}」に申請する`));
      }
      return row;
    }

    const controls = document.createElement('div');
    controls.className = 'member-actions';
    const review = (decision, notice) => void load(state, {
      path: `${state.path}/${item.id}`, method: 'POST', payload: { decision }, notice,
    });
    if (item.available) controls.append(action('承認', () => {
      if (view === state && !state.pending && getAccount() === state.account
        && window.confirm(`${item.userId} の参加申請を承認します。承認すると、過去の本文と添付も共有されます。`)) {
        review('approved', '参加申請を承認しました。');
      }
    }, `${item.userId}の参加申請を承認`));
    else controls.append('利用停止中');
    controls.append(action('却下', () => review('rejected', '参加申請を却下しました。'), `${item.userId}の参加申請を却下`));
    row.append(controls);
    return row;
  }

  async function load(state, change = null, append = false) {
    if (!state || view !== state || state.pending || getAccount() !== state.account || !dialog.open) return;
    const pending = new AbortController();
    const current = () => view === state && state.pending === pending && getAccount() === state.account && dialog.open;
    const focused = document.activeElement;
    const focusWasInList = list.contains(focused);
    state.pending = pending;
    reception.disabled = refresh.disabled = more.disabled = true;
    const rowActions = list.querySelectorAll('button');
    for (const button of rowActions) button.disabled = true;
    status(feedback, change ? '処理しています…' : '読み込んでいます…', true);
    try {
      if (change) {
        await request(change.path, { method: change.method, payload: change.payload, signal: pending.signal });
        if (!current()) return;
      }
      const after = append ? state.after : 0;
      const data = await request(`${state.path}?after=${after}`, { signal: pending.signal });
      if (!current()) return;
      state.after = data.after;
      state.open = data.open;
      reception.hidden = !state.channel;
      reception.textContent = state.open ? '参加申請の受付を停止' : '参加申請の受付を開始';
      const rows = data.items.map(item => rowFor(state, item));
      if (append) list.append(...rows);
      else list.replaceChildren(...rows);
      more.hidden = state.after === null;
      status(feedback, change?.notice || (!list.children.length
        ? (state.channel ? '承認待ちの参加申請はありません。' : '参加申請を受け付けている未参加チャンネルはありません。')
        : ''), true);
    } catch (error) {
      if (!current()) return;
      list.replaceChildren();
      reception.hidden = true;
      more.hidden = true;
      status(feedback, change ? `${error.message} 「更新」で現在の状態を確認してください。` : error.message);
    } finally {
      if (view === state && state.pending === pending) {
        state.pending = null;
        reception.disabled = refresh.disabled = more.disabled = false;
        for (const button of list.querySelectorAll('button')) button.disabled = false;
        const focusStayed = document.activeElement === document.body || dialog.contains(document.activeElement);
        if (focusStayed && ((!append && focusWasInList) || (focused === more && more.hidden))) refresh.focus();
      }
    }
  }

  function open(channel = null) {
    const account = getAccount();
    if (!account || dialog.open) return;
    view = { account, channel, path: channel ? `/api/channels/${channel.id}/join-requests` : '/api/channel-join' };
    byId('title').textContent = channel ? '参加申請の管理' : 'チャンネルへの参加申請';
    byId('help').textContent = channel
      ? `「${channel.title}」の受付を開始すると、ログイン済みの未参加職員にチャンネル名が表示されます。停止後も既に届いた申請は確認できます。`
      : '受付中のチャンネルに参加を申請できます。承認後、参加中のチャンネル一覧に表示されます。';
    dialog.showModal();
    void load(view);
  }

  reception.addEventListener('click', () => {
    const state = view;
    if (!state?.channel) return;
    const open = !state.open;
    void load(state, { path: state.path, method: 'PUT', payload: { open }, notice: open ? '受付を開始しました。' : '受付を停止しました。' });
  });
  refresh.addEventListener('click', () => void load(view));
  more.addEventListener('click', () => void load(view, null, true));
  byId('close').addEventListener('click', close);
  dialog.addEventListener('close', () => { if (!dialog.open) close(); });
  return {
    open, close,
    closeManager(channel) {
      if (view?.channel === channel) close();
    },
  };
}
