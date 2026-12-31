import { API_BASE } from './community-config.js?v=5';
const $ = id => document.getElementById(id);
const base = API_BASE.replace(/\/$/, '');
const storageKey = 'fandla-community-session';
// A private, one-time owner setup link can supply the owner credential.
const ownerSetup = /^#owner=([a-f0-9]{64})$/.exec(location.hash);
let ownerInvite = ownerSetup ? ownerSetup[1] : '';
if (ownerSetup) history.replaceState(null, '', location.pathname + location.search);
let secret = sessionStorage.getItem(storageKey) || '';
let mode = 'login';
let polling = false;
let pollTimer = null;
let pollDelay = 4000;
let pendingWake = false;
let lastSignature = '';
let connected = false;
const validBase = (() => {
  if (!base) return true;
  try {
    const url = new URL(base);
    return url.origin === base && (url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname)));
  } catch { return false; }
})();
const unavailable = !validBase || (!base && location.hostname.endsWith('.github.io'));
function feedback(text) { $('feedback').textContent = text; }
async function api(path, { method = 'GET', data } = {}) {
  const headers = {};
  if (secret) headers.Authorization = 'Bearer ' + secret;
  if (data !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(base + '/api' + path, {
    method, headers, body: data === undefined ? undefined : JSON.stringify(data),
    cache:'no-store', credentials:'omit', redirect:'error',
    signal:AbortSignal.timeout(15000)
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || 'Ошибка сервера'), { status:response.status });
  return result;
}
function setMode(next) {
  mode = next;
  $('login-tab').setAttribute('aria-pressed', String(next === 'login'));
  $('register-tab').setAttribute('aria-pressed', String(next === 'register'));
  $('password').autocomplete = next === 'register' ? 'new-password' : 'current-password';
  $('auth-submit').textContent = next === 'register' ? 'Создать аккаунт' : 'Войти';
  feedback('');
}
function schedulePoll(delay) {
  clearTimeout(pollTimer);
  if (secret) pollTimer = setTimeout(refresh, delay);
}
function clearSession() {
  clearTimeout(pollTimer);
  pollDelay = 4000;
  secret = '';
  sessionStorage.removeItem(storageKey);
  $('chat').hidden = true;
  $('owner-tools').hidden = true;
  $('reports-list').replaceChildren();
  $('auth').hidden = !connected;
  $('messages').replaceChildren();
  lastSignature = '';
}
function showChat(user) {
  $('auth').hidden = true;
  $('chat').hidden = false;
  $('signed-in').textContent = 'Ты вошёл как ' + user.username;
  $('owner-tools').hidden = user.role !== 'owner';
}
async function refresh() {
  if (!secret) return;
  clearTimeout(pollTimer);
  if (polling) { pendingWake = true; return; }
  if (document.hidden) { schedulePoll(15000); return; }
  polling = true;
  const currentSession = secret;
  try {
    const { messages } = await api('/messages');
    if (secret !== currentSession) return;
    pollDelay = 4000;
    $('connection').textContent = '● Чат обновляется автоматически';
    const signature = JSON.stringify(messages);
    if (signature === lastSignature) return;
    lastSignature = signature;
    const list = $('messages');
    const previousScroll = list.scrollTop;
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 45;
    const nodes = messages.map(m => {
      const item = document.createElement('article');
      item.className = 'message';
      const meta = document.createElement('div');
      meta.className = 'message-meta';
      const author = document.createElement('strong');
      author.textContent = m.username;
      meta.append(author, ' · ' + new Date(m.created_at).toLocaleString('ru-RU'));
      const body = document.createElement('p');
      body.textContent = m.body;
      const report = document.createElement('button');
      report.type = 'button';
      report.className = 'report';
      report.textContent = 'Пожаловаться';
      report.addEventListener('click', async () => {
        try { await api('/report', { method:'POST', data:{ id:m.id } }); feedback('Жалоба отправлена модератору.'); }
        catch (e) { feedback(e.message); }
      });
      item.append(meta, body, report);
      return item;
    });
    list.replaceChildren(...nodes);
    if (atBottom || !list.dataset.loaded) list.scrollTop = list.scrollHeight;
    else list.scrollTop = previousScroll;
    list.dataset.loaded = '1';
  } catch (e) {
    if (secret !== currentSession) return;
    if (e.status === 401) {
      clearSession();
      feedback('Сессия завершена. Войди снова.');
    } else {
      pollDelay = Math.min(30000, pollDelay * 2);
      $('connection').textContent = 'Соединение прервано. Повторяю попытку…';
    }
  } finally {
    polling = false;
    const delay = pendingWake ? 0 : pollDelay;
    pendingWake = false;
    schedulePoll(delay);
  }
}
$('login-tab').addEventListener('click', () => setMode('login'));
$('register-tab').addEventListener('click', () => setMode('register'));
$('auth-form').addEventListener('submit', async event => {
  event.preventDefault();
  $('auth-submit').disabled = true;
  try {
    const data = { username:$('username').value.trim(), password:$('password').value };
    if (mode === 'register' && ownerInvite) data.invite = ownerInvite;
    const result = await api('/' + mode, { method:'POST', data });
    ownerInvite = '';
    secret = result.token;
    sessionStorage.setItem(storageKey, secret);
    $('auth-form').reset();
    showChat(result.user);
    feedback('');
    await refresh();
  } catch (e) { feedback(e.status ? e.message : 'Сервер недоступен.'); }
  finally { $('auth-submit').disabled = false; }
});
$('message-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  const message = $('message').value.trim();
  if (!message) return;
  button.disabled = true;
  try {
    await api('/messages', { method:'POST', data:{ message } });
    $('message').value = '';
    feedback('');
    await refresh();
  } catch (e) { feedback(e.status ? e.message : 'Не удалось отправить сообщение.'); }
  finally { button.disabled = false; }
});
$('logout').addEventListener('click', async () => {
  try { await api('/logout', { method:'POST', data:{} }); feedback('Выход выполнен.'); }
  catch { feedback('Локальный выход выполнен. Сервер мог не получить запрос.'); }
  finally { clearSession(); }
});
async function init() {
  if (unavailable) {
    $('connection').textContent = 'Сервер общения ещё не подключён. Вход появится после настройки хостинга.';
    return;
  }
  try {
    await api('/health');
    connected = true;
    $('connection').textContent = '● Сервер на связи';
    if (secret) {
      try {
        const { user } = await api('/me');
        showChat(user);
        await refresh();
      } catch (e) { clearSession(); if (e.status !== 401) feedback('Не удалось восстановить сессию.'); }
    } else $('auth').hidden = false;
  } catch { $('connection').textContent = 'Сервер общения недоступен. Попробуй позже.'; }
}
function resumeChat() {
  if (secret && !document.hidden) refresh();
}
document.addEventListener('visibilitychange', resumeChat);
window.addEventListener('focus', resumeChat);
window.addEventListener('online', resumeChat);
async function showReports() {
  try {
    const { reports } = await api('/moderation');
    const list = $('reports-list');
    list.replaceChildren();
    if (!reports.length) { list.textContent = 'Жалоб пока нет.'; return; }
    for (const report of reports) {
      const item = document.createElement('article');
      item.className = 'message';
      const text = document.createElement('p');
      text.textContent = report.username + ': ' + report.body + (report.hidden ? ' (скрыто)' : '');
      item.append(text);
      if (!report.hidden) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'report';
        button.textContent = 'Скрыть сообщение';
        button.addEventListener('click', async () => {
          try { await api('/moderation/hide', { method:'POST', data:{id:report.message_id} }); await showReports(); }
          catch (e) { feedback(e.message); }
        });
        item.append(button);
      }
      list.append(item);
    }
  } catch (e) { feedback(e.message); }
}
$('show-reports').addEventListener('click', showReports);
$('ban-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!confirm('Закрыть доступ этому участнику?')) return;
  try {
    await api('/moderation/ban', { method:'POST', data:{username:$('ban-name').value.trim()} });
    $('ban-name').value = '';
    feedback('Команда блокировки выполнена.');
  } catch (e) { feedback(e.message); }
});
if (ownerInvite) setMode('register');
init();
