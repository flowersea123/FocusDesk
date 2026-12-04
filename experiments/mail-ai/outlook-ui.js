if (document.body.dataset.mailMode !== 'preview') {
const byId = id => document.getElementById(id);
const outlookNotice = byId('outlook-notice');
const outlookForm = byId('connect-form');
const setup = byId('app-registration');
const clientField = byId('client-id');
const guid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
let submitting = false;
let manualSync = false;
let initial = true;
let statusSerial = 0;
let lastConnected = false;
let connectedType;
let historyLimit = 60;
let renderedHistory = '';

const accountOptions = {
  personal: {
    name: "Personal Outlook",
    hint: '支持个人 Microsoft 账户的应用 ID 可以直接使用。',
    audience: '账户类型选择「仅限个人 Microsoft 账户」，或选择同时支持组织和个人 Microsoft 账户的选项。',
    ids: '从应用「概述」复制应用程序（客户端）ID，填入上方。',
  },
  organization: {
    name: "School or work account",
    hint: '单租户应用填写两个 ID。多租户应用可留空租户 ID。',
    audience: '使用学校或工作目录注册，选「仅此组织目录中的帐户」。组织限制注册时，可向 IT 索取已注册应用的 ID。',
    ids: '从应用「概述」复制应用程序（客户端）ID 和目录（租户）ID，填入上方。',
  },
};
function configuredType(state) {
  if (!state.connected && !state.configured) return 'personal';
  if (state.accountType === 'personal' || state.accountType === 'organization') return state.accountType;
  // Older configured registrations were for organizational accounts.
  return state.tenantId === 'consumers' ? 'personal' : 'organization';
}
function selectType(type) {
  const option = accountOptions[type];
  outlookForm.elements.accountType.value = type;
  byId('tenant-field').hidden = type === 'personal';
  byId('tenant-id').disabled = type === 'personal';
  byId('registration-hint').textContent = option.hint;
  byId('registration-audience').textContent = option.audience;
  byId('registration-ids').textContent = option.ids;
  updateLogin();
}
function updateLogin() {
  const ready = guid.test(clientField.value.trim());
  byId('outlook-login').textContent = ready
    ? "Sign in" + accountOptions[outlookForm.elements.accountType.value].name
    : "Set up Outlook";
  byId('registration-status').textContent = ready
    ? '下一步将在 Microsoft 登录并选择邮箱。'
    : '连接 Outlook 需要部署者提供 Microsoft 应用 ID。试读示例或打开自己的 EML 都不需要它。';
}
clientField.addEventListener('input', () => {
  clientField.removeAttribute('aria-invalid');
  outlookNotice.textContent = '';
  updateLogin();
});
for (const radio of outlookForm.elements.accountType) {
  radio.addEventListener('change', () => { selectType(radio.value); outlookNotice.textContent = ''; });
}

const phaseLabels = { baseline: "Initializing inbox", incremental: "Watching for new mail", error: "Sync needs attention", disconnected: "Waiting for connection" };
const actionLabels = { added: "Imported", existing: "Already imported", full: '待办已满，等待重试', review: "Needs review", retry: "Retry pending", pending: "Waiting to save", expired: "Expired" };
const mailLabels = { queued: "Analysis pending", retry: "Retry pending", unavailable: "Unreadable", review: "Needs review", processed: "Analyzed" };

function time(value) {
  if (!value || !Number.isFinite(new Date(value).getTime())) return '';
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value));
}
function line(parent, tag, text, cls) {
  const child = document.createElement(tag);
  if (cls) child.className = cls;
  child.textContent = text;
  parent.append(child);
}
function showHistory(messages) {
  const list = byId('outlook-history');
  const signature = JSON.stringify(messages);
  if (signature === renderedHistory || (messages.length && (savingMailPlans.size || list.contains(document.activeElement) && document.activeElement.matches('input')))) return;
  renderedHistory = signature;
  list.replaceChildren();
  for (const mail of messages) {
    const row = document.createElement('article');
    row.className = 'item';
    line(row, 'h3', mail.subject || "Untitled email");
    line(row, 'p', [time(mail.receivedAt), mailLabels[mail.status]].filter(Boolean).join(' · '), 'hint');
    if (mail.summary) line(row, 'p', mail.summary, 'summary');
    if (mail.reason) line(row, 'p', mail.reason, 'hint');
    for (const action of mail.actions || []) {
      const date = time(action.dueAt);
      const section = document.createElement('section'); section.className = 'mail-action';
      if (mail.actions.length > 1) line(section, 'h4', action.deviceTitle);
      line(section, 'p', [date && "Deadline " + date + '（北京）', action.reason || (!action.entry && actionLabels[action.status])].filter(Boolean).join(' · '), 'hint');
      section.append(mailPlanForm(action, values => outlookAction('plan', { messageId: mail.id, actionId: action.id, ...values }),
        document.getElementById('hub-link').href));
      row.append(section);
    }
    list.append(row);
  }
  if (!messages.length) line(list, 'p', '连接后收到的新邮件会显示在这里。', 'hint');
}
async function refreshOutlook() {
  const ticket = ++statusSerial;
  try {
    const res = await fetch('/api/outlook/status' + (historyLimit === 60 ? '' : '?limit=' + historyLimit), { cache: 'no-store' });
    if (ticket !== statusSerial) return;
    if (res.status === 404) { byId('outlook').hidden = true; return; }
    const state = await res.json();
    if (!res.ok) throw new Error(state.error || '邮箱状态读取失败。');
    if (ticket !== statusSerial) return;
    byId('outlook').hidden = false;
    byId('outlook-retry').hidden = true;
    const sync = state.sync || {};
    const type = configuredType(state);
    connectedType = state.connected ? type : undefined;
    byId('outlook-title').textContent = state.connected ? accountOptions[type].name : "Connect Outlook";
    byId('outlook-reconnect').textContent = "Sign in again" + accountOptions[type].name;
    byId('outlook-state').textContent = state.connected
      ? [manualSync || sync.syncing ? "Syncing" : (phaseLabels[sync.phase] || "Connected"), sync.lastSyncAt && "Last sync " + time(sync.lastSyncAt), sync.lastError].filter(Boolean).join(' · ')
      : "Disconnected";
    outlookForm.hidden = state.connected;
    byId('outlook-inbox').hidden = !state.connected;
    byId('outlook-reconnect').hidden = !(state.connected && sync.phase === 'error');
    byId('redirect-uri').textContent = state.redirectUri || 'http://localhost:' + location.port + '/auth/callback';
    if (initial || state.connected !== lastConnected) {
      clientField.value = state.clientId || '';
      byId('tenant-id').value = type === 'organization' && state.tenantId !== 'organizations' ? state.tenantId || '' : '';
      selectType(type);
      setup.open = false;
      initial = false;
    }
    if (lastConnected && !state.connected) { mailPlanDrafts.clear(); historyLimit = 60; renderedHistory = ''; }
    lastConnected = state.connected;
    byId('outlook-more').hidden = !(sync.historyCount > (sync.history?.length || 0));
    showHistory(state.connected ? sync.history || [] : []);
  } catch (err) {
    if (ticket !== statusSerial) return;
    if (manualSync) {
      byId('outlook-state').textContent = 'Syncing · 暂时无法读取进度，稍后会再检查。';
      return;
    }
    byId('outlook-state').textContent = "Status unavailable · " + err.message;
    byId('outlook').hidden = false;
    outlookForm.hidden = true;
    byId('outlook-inbox').hidden = true;
    byId('outlook-retry').hidden = false;
  }
}
async function outlookAction(path, data = {}) {
  const response = await fetch('/api/outlook/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const result = await response.json();
  if (!response.ok) throw Object.assign(Error(result.error || '操作失败，请重试。'), {current: result.current, planRevision: result.planRevision});
  return result;
}
async function act(operation, { sync = false } = {}) {
  if (submitting) return;
  submitting = true;
  manualSync = sync;
  // A status request started before this action must not replace its progress.
  statusSerial++;
  if (manualSync) byId('outlook-state').textContent = "Syncing";
  outlookNotice.textContent = '';
  const buttons = Array.from(byId('outlook').querySelectorAll('button:not(:disabled)'));
  buttons.forEach(button => { button.disabled = true; });
  try { await operation(); }
  catch (err) { outlookNotice.textContent = err.message; }
  finally {
    // Discard progress polls still in flight before reading the completed result.
    statusSerial++;
    manualSync = false;
    if (sync) byId('outlook-state').textContent = "Reading sync results…";
    submitting = false;
    buttons.forEach(button => { button.disabled = false; });
    await refreshOutlook();
  }
}
outlookForm.addEventListener('submit', event => {
  event.preventDefault();
  const clientId = clientField.value.trim();
  if (!guid.test(clientId)) {
    setup.open = true;
    clientField.focus();
    if (clientId) clientField.setAttribute('aria-invalid', 'true');
    outlookNotice.textContent = clientId
      ? '请从 Microsoft 应用的「概述」复制完整的客户端 ID，例如 12345678-1234-1234-1234-123456789abc。'
      : '连接邮箱需要部署者提供的 Microsoft 应用 ID。先试读示例或打开自己的 EML 不需要它。';
    return;
  }
  act(async () => {
    const accountType = outlookForm.elements.accountType.value;
    const settings = { accountType, clientId };
    if (accountType === 'organization') settings.tenantId = byId('tenant-id').value.trim();
    const { authorizationUrl } = await outlookAction('connect', settings);
    location.assign(authorizationUrl);
  });
});
byId('outlook-retry').addEventListener('click', refreshOutlook);
byId('outlook-reconnect').addEventListener('click', () => act(async () => {
  const { authorizationUrl } = await outlookAction('connect', { accountType: connectedType });
  location.assign(authorizationUrl);
}));
byId('outlook-more').addEventListener('click', () => { historyLimit += 60; refreshOutlook(); });
byId('outlook-sync').addEventListener('click', () => act(() => outlookAction('sync'), { sync: true }));
byId('outlook-disconnect').addEventListener('click', () => act(() => outlookAction('disconnect')));
if (location.hash.startsWith('#outlook-error=')) {
  const query = new URLSearchParams(location.hash.slice('#outlook-'.length));
  outlookNotice.textContent = query.get('error');
  history.replaceState(null, '', '/');
} else if (location.hash === '#outlook-connected') {
  outlookNotice.textContent = '微软授权成功，正在准备收件箱。';
  history.replaceState(null, '', '/');
}
refreshOutlook();
setInterval(() => { if (!document.hidden && (!submitting || manualSync)) refreshOutlook(); }, 10_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshOutlook(); });

}
