import { openDatabase } from './database.js';
import { token, digest } from './security.js';
const [command, value] = process.argv.slice(2);
const db = openDatabase();
try {
  if (command === 'invite') {
    const code = token();
    db.prepare('INSERT INTO invites(hash, created_at) VALUES (?, ?)').run(digest(code), Date.now());
    console.log('Одноразовое приглашение:', code);
  } else if (command === 'reports') {
    console.table(db.prepare(`SELECT r.id, r.message_id, r.created_at, u.username AS author, m.body, m.hidden
      FROM reports r JOIN messages m ON m.id=r.message_id JOIN users u ON u.id=m.user_id
      ORDER BY r.id DESC LIMIT 100`).all());
  } else if (command === 'hide' && /^\d+$/.test(value || '')) {
    console.log('Скрыто сообщений:', db.prepare('UPDATE messages SET hidden=1 WHERE id=?').run(Number(value)).changes);
  } else if (command === 'ban' && value) {
    const user = db.prepare('SELECT id FROM users WHERE username=?').get(value);
    if (!user) throw new Error('Пользователь не найден');
    db.exec('BEGIN IMMEDIATE');
    db.prepare('UPDATE users SET banned=1 WHERE id=?').run(user.id);
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);
    db.exec('COMMIT');
    console.log('Доступ закрыт');
  } else {
    console.error('Команды: invite | reports | hide ID | ban USERNAME');
    process.exitCode = 1;
  }
} finally { db.close(); }
