const enc = new TextEncoder();
const week = 7 * 86400000;
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
const unhex = s => Uint8Array.from(s.match(/../g) || [], x => parseInt(x, 16));
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const digest = async s => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
function equal(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i=0; i<a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function derive(password, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({name:'PBKDF2', hash:'SHA-256', salt:unhex(salt), iterations:100000}, key, 256));
}
async function passwordHash(password) {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  return salt + ':' + await derive(password, salt);
}
async function verify(password, stored) {
  const [salt, hash] = stored.split(':');
  return equal(await derive(password,salt),hash);
}
class Failure extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new Failure(status,message); };
async function jsonBody(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) fail(415,'Нужен JSON');
  if (Number(request.headers.get('content-length') || 0) > 8192) fail(413,'Слишком большой запрос');
  const reader = request.body?.getReader();
  if (!reader) fail(400,'Пустой запрос');
  let size = 0;
  const chunks = [];
  while (true) {
    const {done,value} = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 8192) { await reader.cancel(); fail(413,'Слишком большой запрос'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk,offset); offset += chunk.length; }
  let value;
  try { value = JSON.parse(new TextDecoder().decode(bytes)); } catch { fail(400,'Некорректный JSON'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400,'Некорректный запрос');
  return value;
}
const stmt = (db, sql, ...args) => db.prepare(sql).bind(...args);
async function rate(db, key, max, duration) {
  const now = Date.now();
  const row = await stmt(db, 'INSERT INTO rate_limits(key,count,expires_at) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET count=CASE WHEN expires_at<=? THEN 1 ELSE count+1 END, expires_at=CASE WHEN expires_at<=? THEN excluded.expires_at ELSE expires_at END RETURNING count', key,now+duration,now,now).first();
  if (row.count > max) fail(429,'Слишком много запросов. Попробуй позже.');
  if (Math.random() < 0.02) await stmt(db,'DELETE FROM rate_limits WHERE expires_at<?',now).run();
}
async function issueSession(db, user) {
  const token = random();
  await stmt(db,'INSERT INTO sessions(hash,user_id,expires_at) VALUES (?,?,?)',await digest(token),user.id,Date.now()+week).run();
  return {token,user:{username:user.username,role:user.role}};
}
async function authenticate(db, request) {
  const match = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization') || '');
  if (!match) fail(401,'Войди в аккаунт');
  const hash = await digest(match[1]);
  const user = await stmt(db,'SELECT u.id,u.username,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.hash=? AND s.expires_at>? AND u.banned=0',hash,Date.now()).first();
  if (!user) fail(401,'Сессия завершена. Войди снова.');
  return {...user,sessionHash:hash};
}
function owner(user) { if (user.role !== 'owner') fail(403,'Доступ только владельцу'); }
async function invite(db, role) {
  const code = random();
  await stmt(db,'INSERT INTO invites(hash,role,created_at) VALUES (?,?,?)',await digest(code),role,Date.now()).run();
  return {invite:code};
}
const landing = '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fandla Community API</title><body><h1>Fandla Community API</h1><p>Сервер общения Fand Labs.</p><p><a href="https://ivanuse647-cloud.github.io/fandla-scratch-portfolio/community.html">Открыть чат</a></p></body></html>';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('origin');
    const allowed = !origin || origin === url.origin || origin === 'https://ivanuse647-cloud.github.io';
    const headers = {
      'Content-Type':'application/json; charset=utf-8',
      'Cache-Control':'no-store',
      'X-Content-Type-Options':'nosniff',
      'Vary':'Origin'
    };
    if (origin && allowed) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
      headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    }
    const send = (status, data) => new Response(JSON.stringify(data), {status,headers});
    try {
      if (!allowed) fail(403,'Источник не разрешён');
      if (request.method === 'OPTIONS') return new Response(null,{status:204,headers});
      if (url.pathname === '/' && request.method === 'GET') return new Response(landing,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
      const db = env.DB;
      if (!db) fail(503,'База данных недоступна');
      const path = url.pathname;
      const method = request.method;
      if (path === '/api/health' && method === 'GET') {
        await db.prepare('SELECT 1 AS ok FROM users LIMIT 1').first();
        return send(200,{ok:true});
      }
      const ip = request.headers.get('cf-connecting-ip') || 'unknown';
      await rate(db,'api:' + ip,240,60000);
      const body = method === 'POST' ? await jsonBody(request) : {};
      if (path === '/api/bootstrap/invite' && method === 'POST') {
        await rate(db,'bootstrap:' + ip,10,900000);
        const auth = request.headers.get('authorization') || '';
        if (!env.ADMIN_KEY || !equal(await digest(auth),await digest('Bearer ' + env.ADMIN_KEY))) fail(401,'Нет доступа');
        if (await db.prepare("SELECT id FROM users WHERE role='owner' LIMIT 1").first()) fail(409,'Владелец уже создан');
        return send(201,await invite(db,'owner'));
      }
      if ((path === '/api/register' || path === '/api/login') && method === 'POST') {
        await rate(db,'auth:' + ip,12,900000);
        const {username,password} = body;
        if (typeof username !== 'string' || !/^[a-zA-Z0-9_]{3,20}$/.test(username) ||
            typeof password !== 'string' || password.length < 12 || password.length > 128)
          fail(400,'Ник: 3–20 латинских букв, цифр или _. Пароль: 12–128 символов.');
        if (path === '/api/register') {
          await rate(db,'signup:' + ip,6,3600000);
          const supplied = body.invite !== undefined && body.invite !== '';
          let hash, inv;
          if (supplied) {
            if (typeof body.invite !== 'string' || !/^[a-f0-9]{64}$/.test(body.invite)) fail(400,'Код приглашения недействителен');
            hash = await digest(body.invite);
            inv = await stmt(db,'SELECT role FROM invites WHERE hash=? AND used=0',hash).first();
            if (!inv) fail(400,'Код приглашения недействителен');
          }
          if (await stmt(db,'SELECT id FROM users WHERE username=?',username).first()) fail(409,'Ник занят');
          const pass = await passwordHash(password);
          try {
            if (inv) {
              const result = await db.batch([
                stmt(db,"INSERT INTO users(username,password_hash,role) SELECT ?,?,role FROM invites WHERE hash=? AND used=0 AND (role!='owner' OR NOT EXISTS(SELECT 1 FROM users WHERE role='owner'))",username,pass,hash),
                stmt(db,'UPDATE invites SET used=1 WHERE hash=?',hash)
              ]);
              if (!result[0].meta.changes) fail(400,'Код приглашения недействителен');
            } else {
              await stmt(db,"INSERT INTO users(username,password_hash,role) VALUES (?,?,'member')",username,pass).run();
            }
          } catch (error) {
            if (error instanceof Failure) throw error;
            fail(409,'Не удалось создать аккаунт. Возможно, ник занят.');
          }
          const user = await stmt(db,'SELECT id,username,role FROM users WHERE username=?',username).first();
          return send(201,await issueSession(db,user));
        }
        const user = await stmt(db,'SELECT * FROM users WHERE username=?',username).first();
        const valid = await verify(password,user?.password_hash || '00000000000000000000000000000000:' + '00'.repeat(32));
        if (!valid || !user || user.banned) fail(401,'Неверный ник или пароль');
        await stmt(db,'DELETE FROM sessions WHERE expires_at<=?',Date.now()).run();
        return send(200,await issueSession(db,user));
      }
      const user = await authenticate(db,request);
      if (path === '/api/me' && method === 'GET') return send(200,{user:{username:user.username,role:user.role}});
      if (path === '/api/logout' && method === 'POST') {
        await stmt(db,'DELETE FROM sessions WHERE hash=?',user.sessionHash).run();
        return send(200,{ok:true});
      }
      if (path === '/api/messages' && method === 'GET') {
        const result = await db.prepare('SELECT m.id,m.body,m.created_at,u.username FROM messages m JOIN users u ON u.id=m.user_id WHERE m.hidden=0 ORDER BY m.id DESC LIMIT 100').all();
        return send(200,{messages:result.results.reverse()});
      }
      if (path === '/api/messages' && method === 'POST') {
        await rate(db,'message:' + user.id,12,60000);
        const message = typeof body.message === 'string' ? body.message.trim() : '';
        if (!message || message.length > 500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(message)) fail(400,'Сообщение должно содержать 1–500 символов');
        const result = await stmt(db,'INSERT INTO messages(user_id,body,created_at) VALUES (?,?,?)',user.id,message,Date.now()).run();
        return send(201,{id:result.meta.last_row_id});
      }
      if (path === '/api/report' && method === 'POST') {
        if (!Number.isSafeInteger(body.id) || !await stmt(db,'SELECT id FROM messages WHERE id=? AND hidden=0',body.id).first()) fail(404,'Сообщение не найдено');
        await stmt(db,'INSERT OR IGNORE INTO reports(message_id,reporter_id,created_at) VALUES (?,?,?)',body.id,user.id,Date.now()).run();
        return send(200,{ok:true});
      }
      if (path === '/api/invites' && method === 'POST') {
        owner(user);
        await rate(db,'invite:' + user.id,30,3600000);
        return send(201,await invite(db,'member'));
      }
      if (path === '/api/moderation' && method === 'GET') {
        owner(user);
        const reports = await db.prepare('SELECT r.id,m.id AS message_id,m.body,m.hidden,u.username FROM reports r JOIN messages m ON m.id=r.message_id JOIN users u ON u.id=m.user_id ORDER BY r.id DESC LIMIT 100').all();
        return send(200,{reports:reports.results});
      }
      if (path === '/api/moderation/hide' && method === 'POST') {
        owner(user);
        if (!Number.isSafeInteger(body.id)) fail(400,'Неверный ID');
        await stmt(db,'UPDATE messages SET hidden=1 WHERE id=?',body.id).run();
        return send(200,{ok:true});
      }
      if (path === '/api/moderation/ban' && method === 'POST') {
        owner(user);
        if (typeof body.username !== 'string' || body.username.toLowerCase() === user.username.toLowerCase()) fail(400,'Неверный ник');
        await db.batch([
          stmt(db,"UPDATE users SET banned=1 WHERE username=? AND role!='owner'",body.username),
          stmt(db,'DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE banned=1 AND username=?)',body.username)
        ]);
        return send(200,{ok:true});
      }
      fail(404,'Не найдено');
    } catch (error) {
      if (error instanceof Failure) return send(error.status,{error:error.message});
      return send(500,{error:'Ошибка сервера'});
    }
  }
};
