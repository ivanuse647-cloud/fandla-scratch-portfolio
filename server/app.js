import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { openDatabase } from './database.js';
import { token, digest, hashPassword, verifyPassword } from './security.js';

const root = resolve(import.meta.dirname, '..');
const staticFiles = new Set(['index.html','style.css','app.js','community.html','community.css','community.js','community-config.js',
  'assets/avatar.png','assets/unfaxed.png','assets/fandla-engine.png','assets/radio.png','assets/fandblox.png']);
const types = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.png':'image/png' };
const week = 7 * 24 * 60 * 60 * 1000;
const usernamePattern = /^[a-zA-Z0-9_]{3,20}$/;
const fail = (status, message) => Object.assign(new Error(message), { status });

export function createApp({ db = openDatabase(), origins = [] } = {}) {
  const allowed = new Set(origins);
  const limits = new Map();
  const dummyHash = '00000000000000000000000000000000:' + '00'.repeat(64);
  function limit(key, max, interval) {
    const now = Date.now();
    let entry = limits.get(key);
    if (!entry || entry.until <= now) {
      entry = { count: 0, until: now + interval };
      if (limits.size > 10000) {
        for (const [k,v] of limits) if (v.until <= now) limits.delete(k);
        if (limits.size > 10000) throw fail(429, 'Слишком много запросов');
      }
      limits.set(key, entry);
    }
    if (++entry.count > max) throw fail(429, 'Слишком много запросов. Попробуй позже.');
  }
  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store' });
      res.end(JSON.stringify(data));
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname;
      if (!path.startsWith('/api/')) {
        if (!['GET','HEAD'].includes(req.method)) throw fail(405,'Метод не поддерживается');
        const file = path === '/' ? 'index.html' : path.slice(1);
        if (!staticFiles.has(file)) throw fail(404,'Страница не найдена');
        const contents = await readFile(resolve(root,file));
        res.writeHead(200, { 'Content-Type':types[extname(file)] || 'application/octet-stream' });
        return res.end(req.method === 'HEAD' ? undefined : contents);
      }
      const origin = req.headers.origin;
      // Same-origin requests without Origin are accepted. Cross-origin access is explicitly allowlisted.
      if (origin) {
        if (!allowed.has(origin)) throw fail(403,'Источник не разрешён');
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary','Origin');
        res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type');
        res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');
      }
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      const ip = req.socket.remoteAddress || 'unknown';
      limit('api:' + ip, 240, 60000);
      if (path === '/api/health' && req.method === 'GET') return send(200,{ ok:true });
      let body = {};
      if (req.method === 'POST') {
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw fail(415,'Нужен JSON');
        let size = 0;
        const chunks = [];
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 8192) throw fail(413,'Слишком большой запрос');
          chunks.push(chunk);
        }
        try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { throw fail(400,'Некорректный JSON'); }
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400,'Некорректный запрос');
      }
      function session(user) {
        const secret = token();
        db.prepare('INSERT INTO sessions(hash,user_id,expires_at) VALUES (?,?,?)').run(digest(secret),user.id,Date.now()+week);
        return { token:secret, user:{ username:user.username } };
      }
      if (['/api/register','/api/login'].includes(path) && req.method === 'POST') {
        limit('auth:' + ip, 12, 15 * 60000);
        const { username, password, invite } = body;
        if (typeof username !== 'string' || !usernamePattern.test(username) || typeof password !== 'string' || password.length < 12 || password.length > 128)
          throw fail(400,'Ник: 3–20 латинских букв, цифр или _. Пароль: 12–128 символов.');
        if (path === '/api/register') {
          if (typeof invite !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(invite)) throw fail(400,'Нужно действующее приглашение');
          const hashedInvite = digest(invite);
          if (!db.prepare('SELECT 1 FROM invites WHERE hash=? AND used=0').get(hashedInvite)) throw fail(400,'Приглашение недействительно');
          const passwordHash = await hashPassword(password);
          db.exec('BEGIN IMMEDIATE');
          try {
            if (!db.prepare('SELECT 1 FROM invites WHERE hash=? AND used=0').get(hashedInvite)) throw fail(400,'Приглашение недействительно');
            if (db.prepare('SELECT 1 FROM users WHERE username=?').get(username)) throw fail(409,'Ник занят');
            const id = Number(db.prepare('INSERT INTO users(username,password_hash) VALUES (?,?)').run(username,passwordHash).lastInsertRowid);
            db.prepare('UPDATE invites SET used=1 WHERE hash=?').run(hashedInvite);
            const result = session({ id, username });
            db.exec('COMMIT');
            return send(201,result);
          } catch (e) { db.exec('ROLLBACK'); throw e; }
        }
        const user = db.prepare('SELECT * FROM users WHERE username=?').get(username);
        const valid = await verifyPassword(password, user?.password_hash || dummyHash);
        if (!valid || !user || user.banned) throw fail(401,'Неверный ник или пароль');
        db.prepare('DELETE FROM sessions WHERE expires_at<=?').run(Date.now());
        return send(200,session(user));
      }
      const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || '');
      if (!match) throw fail(401,'Войди в аккаунт');
      const sessionHash = digest(match[1]);
      const user = db.prepare(`SELECT u.id,u.username FROM sessions s JOIN users u ON u.id=s.user_id
        WHERE s.hash=? AND s.expires_at>? AND u.banned=0`).get(sessionHash,Date.now());
      if (!user) throw fail(401,'Сессия завершена. Войди снова.');
      if (path === '/api/me' && req.method === 'GET') return send(200,{ user });
      if (path === '/api/logout' && req.method === 'POST') {
        db.prepare('DELETE FROM sessions WHERE hash=?').run(sessionHash);
        return send(200,{ ok:true });
      }
      if (path === '/api/messages' && req.method === 'GET') {
        const messages = db.prepare(`SELECT m.id,m.body,m.created_at,u.username FROM messages m
          JOIN users u ON u.id=m.user_id WHERE m.hidden=0 ORDER BY m.id DESC LIMIT 100`).all().reverse();
        return send(200,{ messages });
      }
      if (path === '/api/messages' && req.method === 'POST') {
        limit('message:' + user.id, 12, 60000);
        const message = typeof body.message === 'string' ? body.message.trim() : '';
        if (!message || message.length > 500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(message)) throw fail(400,'Сообщение должно содержать 1–500 символов');
        const id = Number(db.prepare('INSERT INTO messages(user_id,body,created_at) VALUES (?,?,?)').run(user.id,message,Date.now()).lastInsertRowid);
        return send(201,{ id });
      }
      if (path === '/api/report' && req.method === 'POST') {
        if (!Number.isSafeInteger(body.id) || !db.prepare('SELECT 1 FROM messages WHERE id=? AND hidden=0').get(body.id)) throw fail(404,'Сообщение не найдено');
        db.prepare('INSERT OR IGNORE INTO reports(message_id,reporter_id,created_at) VALUES (?,?,?)').run(body.id,user.id,Date.now());
        return send(200,{ ok:true });
      }
      throw fail(404,'Не найдено');
    } catch (e) {
      if (res.headersSent || res.destroyed) return;
      if (!e.status) console.error('Request failed:', e.message);
      send(e.status || 500,{ error:e.status ? e.message : 'Ошибка сервера' });
    }
  });
  return server;
}
