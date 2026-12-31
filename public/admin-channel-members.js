export function bindAdminChannelMembers({ request, status, getOperator, newRequestId, validId }) {
  const find = name => document.getElementById(`admin-channel-${name}`);
  const dialog = find('dialog');
  const controls = find('controls');
  const feedback = find('status');
  const closeButton = document.getElementById('close-admin-channel-members');
  const channelName = find('name');
  const memberCount = find('count');
  const addId = find('add-id');
  const reviewPanel = find('review');
  const cancel = find('cancel');
  const apply = find('apply');
  const base = '/api/admin/channels';
  let operator;
  let channel;
  let review;
  let pending;

  const channels = {
    panel: find('directory'), input: find('search'), results: find('results'), more: find('more'),
    form: find('search-form'), first: 0, path: () => `${base}/search`, row: channelRow,
  };
  const members = {
    panel: find('members'), input: find('member-search'), results: find('member-results'), more: find('member-more'),
    form: find('member-search-form'), first: null, path: () => `${base}/${channel.id}/member-search`, row: memberRow,
  };

  function current() {
    return operator && dialog.open && getOperator() === operator;
  }

  function channelLabel({ id, title }) {
    return `${title}（#${id}）`;
  }

  function actionButton(label, run) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button secondary';
    button.textContent = label;
    button.addEventListener('click', run);
    return button;
  }

  function channelRow(item) {
    const row = document.createElement('li');
    row.append(actionButton(channelLabel(item), () => selectChannel(item)));
    return row;
  }

  function memberRow(item, { managerId }) {
    const row = document.createElement('li');
    row.className = 'person-option member-row';
    const id = document.createElement('span');
    id.textContent = item.id;
    row.append(id);
    if (item.id === managerId) {
      const manager = document.createElement('span');
      manager.className = 'field-hint';
      manager.textContent = 'チャンネル管理者';
      row.append(manager);
    } else if (item.id !== operator.id) {
      const button = actionButton('参加を解除', () => confirmChange(item.id, 'remove', button));
      button.setAttribute('aria-label', `${item.id} の参加を解除`);
      row.append(button);
    }
    return row;
  }

  function resetList(list) {
    list.input.value = '';
    list.results.replaceChildren();
    list.query = '';
    list.more.hidden = true;
    list.after = null;
  }

  async function run(path, options, { change = false, notice = '' } = {}) {
    if (!current() || pending) return;
    const controller = new AbortController();
    const operation = { controller, change };
    pending = operation;
    controls.disabled = true;
    closeButton.disabled = change;
    status(feedback, change ? '変更を送信しています…' : '読み込んでいます…', true);
    try {
      const response = await request(path, { ...options, signal: controller.signal });
      if (pending === operation && current()) return response;
    } catch (error) {
      if (pending !== operation || !current()) return;
      const uncertain = change && ['network', 'server'].includes(error.code);
      status(feedback, uncertain ? '変更結果を確認できませんでした。参加者一覧を更新して確認してください。'
        : [notice, error.message].filter(Boolean).join(' '));
    } finally {
      if (pending === operation) {
        pending = null;
        controls.disabled = false;
        closeButton.disabled = false;
      }
    }
  }

  async function loadPage(list, { append = false, notice = '' } = {}) {
    const payload = append ? { query: list.query, after: list.after }
      : { query: list.input.value.trim(), after: list.first };
    const data = await run(list.path(), { method: 'POST', payload }, { notice });
    if (!data || !current()) return;
    list.query = payload.query;
    list.after = data.after;
    list.more.hidden = data.after === null;
    const rows = data.items.map(item => list.row(item, data));
    if (append) list.results.append(...rows);
    else list.results.replaceChildren(...rows);
    if (list === members) {
      channel = { id: channel.id, title: data.title };
      channelName.textContent = channelLabel(channel);
      memberCount.textContent = `参加者 ${data.memberCount}人`;
    }
    const empty = list === channels ? '一致するチャンネルはありません。' : '一致する参加者はいません。';
    status(feedback, notice || (!rows.length ? empty : ''), Boolean(notice));
  }

  function selectChannel(item) {
    if (!current() || pending) return;
    channel = item;
    resetList(members);
    addId.value = '';
    memberCount.textContent = '';
    channelName.textContent = channelLabel(channel);
    channels.panel.hidden = true;
    members.panel.hidden = false;
    channelName.focus();
    void loadPage(members);
  }

  function confirmChange(id, kind, source) {
    if (!current() || pending || !channel) return;
    const adding = kind === 'add';
    review = { id, kind, source };
    find('review-title').textContent = adding ? 'メンバーを追加しますか？' : 'メンバーの参加を解除しますか？';
    find('review-description').textContent = adding
      ? `「${channelLabel(channel)}」に ${id} を追加します。追加した職員は過去の投稿と添付も閲覧できます。`
      : `「${channelLabel(channel)}」から ${id} の参加を解除します。解除後はこのチャンネルを閲覧できません。`;
    apply.textContent = adding ? '追加する' : '解除する';
    apply.classList.toggle('danger', !adding);
    members.panel.hidden = true;
    reviewPanel.hidden = false;
    status(feedback);
    cancel.focus();
  }

  function leaveReview(focus) {
    review = null;
    reviewPanel.hidden = true;
    find('review-description').textContent = '';
    members.panel.hidden = false;
    focus.focus();
  }

  async function applyChange() {
    if (!review || pending || !current()) return;
    const { kind, id, source } = review;
    const adding = kind === 'add';
    const path = `${base}/${channel.id}/members`;
    const result = await run(adding ? path : `${path}/${encodeURIComponent(id)}`, adding
      ? { method: 'POST', payload: { invitees: [id] }, requestId: newRequestId() }
      : { method: 'DELETE' }, { change: true });
    if (!current()) return;
    if (result?.ok !== true) {
      leaveReview(source);
      return;
    }
    if (adding) addId.value = '';
    leaveReview(channelName);
    await loadPage(members, { notice: adding ? `${id} を追加しました。` : `${id} の参加を解除しました。` });
  }

  function close() {
    pending?.controller.abort();
    pending = null;
    operator = null;
    channel = null;
    review = null;
    controls.disabled = false;
    closeButton.disabled = false;
    if (dialog.open) dialog.close();
    for (const list of [channels, members]) resetList(list);
    channels.panel.hidden = false;
    members.panel.hidden = true;
    reviewPanel.hidden = true;
    channelName.textContent = '';
    memberCount.textContent = '';
    find('review-description').textContent = '';
    addId.value = '';
    status(feedback);
  }

  document.getElementById('open-admin-channel-members').addEventListener('click', () => {
    operator = getOperator();
    if (!operator || dialog.open) return;
    dialog.showModal();
    void loadPage(channels);
  });
  closeButton.addEventListener('click', close);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (!pending?.change) close();
  });
  for (const list of [channels, members]) {
    list.form.addEventListener('submit', event => {
      event.preventDefault();
      void loadPage(list);
    });
    list.more.addEventListener('click', () => void loadPage(list, { append: true }));
  }
  find('back').addEventListener('click', () => {
    if (!current() || pending) return;
    members.panel.hidden = true;
    channels.panel.hidden = false;
    status(feedback);
    channels.input.focus();
  });
  find('add-form').addEventListener('submit', event => {
    event.preventDefault();
    const id = addId.value.trim().toLowerCase();
    if (!operator || !validId(id) || id === operator.id) {
      status(feedback, '追加する職員本人の ID を入力してください。');
      addId.focus();
      return;
    }
    confirmChange(id, 'add', addId);
  });
  cancel.addEventListener('click', () => {
    if (review && current()) leaveReview(review.source);
  });
  apply.addEventListener('click', () => void applyChange());
  return { close };
}
