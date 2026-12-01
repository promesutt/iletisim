const NICK_STORAGE_KEY = 'chat_nick';
const ADMIN_TOKEN_KEY = 'chat_admin_token';

const joinView = document.getElementById('join-view');
const joinForm = document.getElementById('join-form');
const nickInput = document.getElementById('nick-input');
const joinError = document.getElementById('join-error');

const chatView = document.getElementById('chat-view');
const connectionStatus = document.getElementById('connection-status');
const onlineBadge = document.getElementById('online-badge');
const currentNickEl = document.getElementById('current-nick');
const changeNickBtn = document.getElementById('change-nick-btn');
const adminOpenBtn = document.getElementById('admin-open-btn');

const adminBar = document.getElementById('admin-bar');
const selectAllBtn = document.getElementById('select-all-btn');
const bulkDeleteBtn = document.getElementById('bulk-delete-btn');
const clearAllBtn = document.getElementById('clear-all-btn');
const adminLogoutBtn = document.getElementById('admin-logout-btn');
const adminUsersPanel = document.getElementById('admin-users-panel');
const adminUsersTitle = document.getElementById('admin-users-title');
const adminUsersList = document.getElementById('admin-users-list');

const toastBanner = document.getElementById('toast-banner');
const messagesContainer = document.getElementById('messages-container');
const emptyState = document.getElementById('empty-state');

const chatForm = document.getElementById('chat-form');
const messageInput = document.getElementById('message-input');

const adminDialog = document.getElementById('admin-dialog');
const adminDialogClose = document.getElementById('admin-dialog-close');
const adminLoginForm = document.getElementById('admin-login-form');
const adminPasswordInput = document.getElementById('admin-password-input');
const adminLoginError = document.getElementById('admin-login-error');
const adminCancelBtn = document.getElementById('admin-cancel-btn');

const clearDialog = document.getElementById('clear-dialog');
const clearDialogClose = document.getElementById('clear-dialog-close');

const timeFormatter = new Intl.DateTimeFormat('tr-TR', {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

let currentNick = localStorage.getItem(NICK_STORAGE_KEY)?.trim() || '';
let adminToken = sessionStorage.getItem(ADMIN_TOKEN_KEY) || '';
let ws = null;
let reconnectAttempt = 0;
let reconnectTimer = null;
let toastTimer = null;
const selectedIds = new Set();

// closedby="any" desteği olmayan tarayıcılar için dış tıklama ile kapatma fallback'i
if (!('closedBy' in HTMLDialogElement.prototype)) {
  for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
    dialog.addEventListener('click', (event) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const isDialogContent =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!isDialogContent) {
        dialog.close();
      }
    });
  }
}

function showToast(text) {
  toastBanner.textContent = text;
  toastBanner.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastBanner.hidden = true;
  }, 3500);
}

function setConnectionState(state) {
  connectionStatus.classList.remove('conn-open', 'conn-connecting', 'conn-closed');
  if (state === 'open') {
    connectionStatus.classList.add('conn-open');
    connectionStatus.title = 'Bağlı';
  } else if (state === 'connecting') {
    connectionStatus.classList.add('conn-connecting');
    connectionStatus.title = 'Bağlanıyor...';
  } else {
    connectionStatus.classList.add('conn-closed');
    connectionStatus.title = 'Bağlantı kesildi, yeniden deneniyor...';
  }
}

function updateAdminUI(isAdmin) {
  document.body.classList.toggle('is-admin', isAdmin);
  adminBar.hidden = !isAdmin;
  adminUsersPanel.hidden = !isAdmin;
  adminOpenBtn.hidden = isAdmin;
  if (!isAdmin) {
    selectedIds.clear();
    syncSelectedUI();
  }
}

function syncSelectedUI() {
  const checkboxes = messagesContainer.querySelectorAll('.msg-select-checkbox');
  for (const cb of checkboxes) {
    cb.checked = selectedIds.has(cb.dataset.id);
  }
  bulkDeleteBtn.textContent = `Seçilenleri Sil (${selectedIds.size})`;
  bulkDeleteBtn.disabled = selectedIds.size === 0;

  const totalMessages = checkboxes.length;
  const allSelected = totalMessages > 0 && selectedIds.size === totalMessages;
  selectAllBtn.textContent = allSelected ? 'Seçimi Kaldır' : 'Tümünü Seç';
}

function updateEmptyState() {
  const hasMessages = messagesContainer.querySelector('.message-row') !== null;
  emptyState.hidden = hasMessages;
}

function scrollToBottom(force = false) {
  const nearBottom =
    messagesContainer.scrollHeight - messagesContainer.scrollTop - messagesContainer.clientHeight < 120;
  if (force || nearBottom) {
    messagesContainer.scrollTop = messagesContainer.scrollHeight;
  }
}

function formatMessageTime(isoString) {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  return timeFormatter.format(date);
}

function createMessageElement(msg) {
  const row = document.createElement('div');
  row.className = 'message-row';
  if (currentNick && msg.nick === currentNick) {
    row.classList.add('is-own');
  }
  row.dataset.id = msg.id;
  row.dataset.nick = msg.nick;

  const bubble = document.createElement('div');
  bubble.className = 'message-bubble';

  const meta = document.createElement('div');
  meta.className = 'message-meta';

  const nickSpan = document.createElement('span');
  nickSpan.className = 'message-nick';
  nickSpan.textContent = msg.nick;

  const timeSpan = document.createElement('span');
  timeSpan.className = 'message-time';
  timeSpan.textContent = formatMessageTime(msg.createdAt);

  meta.append(nickSpan, timeSpan);

  const textP = document.createElement('p');
  textP.className = 'message-text';
  textP.textContent = msg.text;

  bubble.append(meta, textP);

  const adminControls = document.createElement('div');
  adminControls.className = 'msg-admin-controls';

  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.className = 'msg-select-checkbox';
  checkbox.dataset.id = msg.id;
  checkbox.checked = selectedIds.has(msg.id);
  checkbox.setAttribute('aria-label', 'Mesajı seç');
  checkbox.addEventListener('change', () => {
    if (checkbox.checked) {
      selectedIds.add(msg.id);
    } else {
      selectedIds.delete(msg.id);
    }
    syncSelectedUI();
  });

  const deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.className = 'msg-delete-btn';
  deleteBtn.textContent = 'Sil';
  deleteBtn.addEventListener('click', () => {
    deleteSingleMessage(msg.id);
  });

  adminControls.append(checkbox, deleteBtn);
  row.append(bubble, adminControls);
  return row;
}

function renderAllMessages(list, forceScroll = true) {
  const rows = messagesContainer.querySelectorAll('.message-row');
  for (const r of rows) r.remove();

  const validIds = new Set(list.map((m) => m.id));
  for (const id of Array.from(selectedIds)) {
    if (!validIds.has(id)) selectedIds.delete(id);
  }

  const fragment = document.createDocumentFragment();
  for (const msg of list) {
    fragment.appendChild(createMessageElement(msg));
  }
  messagesContainer.appendChild(fragment);
  updateEmptyState();
  syncSelectedUI();
  scrollToBottom(forceScroll);
}

function appendMessage(msg) {
  if (messagesContainer.querySelector(`.message-row[data-id="${CSS.escape(msg.id)}"]`)) {
    return;
  }
  const el = createMessageElement(msg);
  messagesContainer.appendChild(el);
  updateEmptyState();
  syncSelectedUI();
  scrollToBottom(msg.nick === currentNick);
}

function removeMessageElements(ids) {
  for (const id of ids) {
    selectedIds.delete(id);
    const el = messagesContainer.querySelector(`.message-row[data-id="${CSS.escape(id)}"]`);
    if (el) el.remove();
  }
  updateEmptyState();
  syncSelectedUI();
}

function refreshOwnMessageStyles() {
  const rows = messagesContainer.querySelectorAll('.message-row');
  for (const row of rows) {
    row.classList.toggle('is-own', Boolean(currentNick) && row.dataset.nick === currentNick);
  }
}

function renderAdminUsersList(count, users, userList) {
  adminUsersTitle.textContent = `Odadaki Kullanıcılar (${count}):`;
  adminUsersList.textContent = '';

  const entries =
    Array.isArray(userList) && userList.length > 0
      ? userList
      : users.map((nick) => ({ nick, count: 1 }));

  if (entries.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'admin-user-empty';
    empty.textContent = 'Şu anda aktif kullanıcı yok.';
    adminUsersList.appendChild(empty);
    return;
  }

  for (const entry of entries) {
    const li = document.createElement('li');
    li.className = 'admin-user-chip';

    const dot = document.createElement('span');
    dot.className = 'admin-user-dot';
    dot.setAttribute('aria-hidden', 'true');

    const name = document.createElement('span');
    name.textContent = entry.count > 1 ? `${entry.nick} (${entry.count})` : entry.nick;

    li.append(dot, name);
    adminUsersList.appendChild(li);
  }
}

function updatePresence(count, users, userList) {
  onlineBadge.textContent = `${count} çevrimiçi`;
  onlineBadge.title = users.length > 0 ? `Çevrimiçi: ${users.join(', ')}` : 'Çevrimiçi kimse yok';
  renderAdminUsersList(count, users, userList);
}

function sendWs(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
    return true;
  }
  return false;
}

function connectWebSocket() {
  clearTimeout(reconnectTimer);
  setConnectionState('connecting');

  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(`${protocol}//${location.host}/ws`);
  ws = socket;

  socket.addEventListener('open', () => {
    reconnectAttempt = 0;
    setConnectionState('open');
    if (currentNick) {
      sendWs({ type: 'join', nick: currentNick });
    }
  });

  socket.addEventListener('message', (event) => {
    let data;
    try {
      data = JSON.parse(event.data);
    } catch {
      return;
    }

    switch (data.type) {
      case 'init':
        renderAllMessages(Array.isArray(data.messages) ? data.messages : [], true);
        updatePresence(
          data.onlineCount || 0,
          Array.isArray(data.onlineUsers) ? data.onlineUsers : [],
          data.onlineUserList
        );
        break;
      case 'sync_messages': {
        const incoming = Array.isArray(data.messages) ? data.messages : [];
        const currentIds = Array.from(messagesContainer.querySelectorAll('.message-row'))
          .map((r) => r.dataset.id)
          .join(',');
        const nextIds = incoming.map((m) => m.id).join(',');
        if (currentIds !== nextIds) {
          renderAllMessages(incoming, false);
        }
        break;
      }
      case 'joined':
        currentNick = data.nick;
        localStorage.setItem(NICK_STORAGE_KEY, currentNick);
        currentNickEl.textContent = currentNick;
        refreshOwnMessageStyles();
        break;
      case 'new_message':
        if (data.message) appendMessage(data.message);
        break;
      case 'message_deleted':
        if (data.id) removeMessageElements([data.id]);
        break;
      case 'messages_bulk_deleted':
        if (Array.isArray(data.ids)) removeMessageElements(data.ids);
        break;
      case 'messages_cleared':
        renderAllMessages([]);
        break;
      case 'presence':
        updatePresence(
          data.onlineCount || 0,
          Array.isArray(data.onlineUsers) ? data.onlineUsers : [],
          data.onlineUserList
        );
        break;
      case 'error':
        if (data.error) showToast(data.error);
        break;
      default:
        break;
    }
  });

  socket.addEventListener('close', (event) => {
    if (ws !== socket) return;
    setConnectionState('closed');
    if (event.code === 1012) {
      reconnectAttempt = 0;
      reconnectTimer = setTimeout(connectWebSocket, 0);
      return;
    }
    const delay = Math.min(1000 * 2 ** reconnectAttempt, 15000);
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(connectWebSocket, delay);
  });
}

async function adminFetch(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${adminToken}`,
      ...(options.headers || {}),
    },
  });

  if (res.status === 401) {
    logoutAdmin();
    showToast('Yönetici oturumu sona erdi. Lütfen tekrar giriş yapın.');
    return null;
  }
  return res;
}

async function verifyStoredAdminToken() {
  if (!adminToken) {
    updateAdminUI(false);
    return;
  }
  try {
    const res = await fetch('/api/admin/verify', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    if (res.ok) {
      updateAdminUI(true);
    } else {
      logoutAdmin();
    }
  } catch {
    updateAdminUI(false);
  }
}

function logoutAdmin() {
  adminToken = '';
  sessionStorage.removeItem(ADMIN_TOKEN_KEY);
  updateAdminUI(false);
}

async function deleteSingleMessage(id) {
  if (!adminToken) return;
  const res = await adminFetch(`/api/messages/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (res && !res.ok) {
    const body = await res.json().catch(() => ({}));
    showToast(body.error || 'Mesaj silinemedi.');
  }
}

async function deleteSelectedMessages() {
  if (!adminToken || selectedIds.size === 0) return;
  const ids = Array.from(selectedIds);
  const res = await adminFetch('/api/messages/bulk-delete', {
    method: 'POST',
    body: JSON.stringify({ ids }),
  });
  if (res && !res.ok) {
    const body = await res.json().catch(() => ({}));
    showToast(body.error || 'Seçili mesajlar silinemedi.');
  }
}

async function clearAllMessages() {
  if (!adminToken) return;
  const res = await adminFetch('/api/messages', { method: 'DELETE' });
  if (res && !res.ok) {
    const body = await res.json().catch(() => ({}));
    showToast(body.error || 'Mesaj geçmişi temizlenemedi.');
  }
}

function enterChatView(nick) {
  currentNick = nick;
  localStorage.setItem(NICK_STORAGE_KEY, nick);
  currentNickEl.textContent = nick;
  joinView.hidden = true;
  chatView.hidden = false;
  refreshOwnMessageStyles();
  sendWs({ type: 'join', nick });
  messageInput.focus();
  scrollToBottom(true);
}

function showJoinView() {
  chatView.hidden = true;
  joinView.hidden = false;
  nickInput.value = currentNick;
  nickInput.focus();
  nickInput.select();
}

// Olay dinleyicileri
joinForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const nick = nickInput.value.replace(/\s+/g, ' ').trim().slice(0, 24);
  if (!nick) {
    joinError.textContent = 'Lütfen bir takma ad yazın.';
    joinError.hidden = false;
    return;
  }
  joinError.hidden = true;
  enterChatView(nick);
});

changeNickBtn.addEventListener('click', () => {
  showJoinView();
});

chatForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const text = messageInput.value.trim();
  if (!text) return;

  if (!sendWs({ type: 'chat', text })) {
    showToast('Bağlantı bekleniyor, mesaj gönderilemedi.');
    return;
  }

  messageInput.value = '';
  messageInput.style.height = 'auto';
  messageInput.focus();
});

messageInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    chatForm.requestSubmit();
  }
});

messageInput.addEventListener('input', () => {
  messageInput.style.height = 'auto';
  messageInput.style.height = `${Math.min(messageInput.scrollHeight, 140)}px`;
});

// Yönetici giriş modalı
adminOpenBtn.addEventListener('click', () => {
  adminLoginError.hidden = true;
  adminPasswordInput.value = '';
  adminDialog.showModal();
});

adminDialogClose.addEventListener('click', () => adminDialog.close());
adminCancelBtn.addEventListener('click', () => adminDialog.close());

adminLoginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  adminLoginError.hidden = true;
  const password = adminPasswordInput.value;

  try {
    const res = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.token) {
      adminLoginError.textContent = data.error || 'Giriş başarısız.';
      adminLoginError.hidden = false;
      adminPasswordInput.focus();
      adminPasswordInput.select();
      return;
    }

    adminToken = data.token;
    sessionStorage.setItem(ADMIN_TOKEN_KEY, adminToken);
    updateAdminUI(true);
    adminDialog.close();
  } catch {
    adminLoginError.textContent = 'Sunucuya bağlanılamadı.';
    adminLoginError.hidden = false;
  }
});

adminLogoutBtn.addEventListener('click', () => {
  logoutAdmin();
});

selectAllBtn.addEventListener('click', () => {
  const checkboxes = messagesContainer.querySelectorAll('.msg-select-checkbox');
  if (checkboxes.length === 0) return;

  const allSelected = selectedIds.size === checkboxes.length;
  selectedIds.clear();
  if (!allSelected) {
    for (const cb of checkboxes) {
      selectedIds.add(cb.dataset.id);
    }
  }
  syncSelectedUI();
});

bulkDeleteBtn.addEventListener('click', () => {
  deleteSelectedMessages();
});

clearAllBtn.addEventListener('click', () => {
  clearDialog.showModal();
});

clearDialogClose.addEventListener('click', () => {
  clearDialog.close('cancel');
});

clearDialog.addEventListener('close', () => {
  const action = clearDialog.returnValue;
  clearDialog.returnValue = '';
  if (action === 'confirm') {
    clearAllMessages();
  }
});

// Başlangıç
connectWebSocket();
verifyStoredAdminToken();
if (currentNick) {
  enterChatView(currentNick);
} else {
  showJoinView();
}
