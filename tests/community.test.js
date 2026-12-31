import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';
import { openDatabase } from '../server/database.js';
import { token, digest } from '../server/security.js';

test('invite registration, login, chat and moderation', async () => {
  const db = openDatabase(':memory:');
  const invite = token();
  db.prepare('INSERT INTO invites(hash,created_at) VALUES (?,?)').run(digest(invite),Date.now());
  const server = createApp({ db, origins:['https://example.test'] });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  async function request(path, { data, auth, origin } = {}) {
    const headers = {};
    if (data !== undefined) headers['Content-Type'] = 'application/json';
    if (auth) headers.Authorization = 'Bearer ' + auth;
    if (origin) headers.Origin = origin;
    const response = await fetch(base + '/api' + path, { method:data === undefined ? 'GET' : 'POST',
      headers, body:data === undefined ? undefined : JSON.stringify(data) });
    return [response.status, await response.json()];
  }
  try {
    assert.equal((await request('/health'))[0],200);
    assert.equal((await request('/health',{origin:'https://evil.test'}))[0],403);
    assert.equal((await request('/messages'))[0],401);
    const credentials = { username:'Fandla', password:'long-test-password', invite };
    const [status, account] = await request('/register',{data:credentials,origin:'https://example.test'});
    assert.equal(status,201);
    assert.equal((await request('/register',{data:credentials}))[0],400);
    assert.equal((await request('/login',{data:{username:'Fandla',password:'wrong-password'}}))[0],401);
    const [loginStatus, login] = await request('/login',{data:credentials});
    assert.equal(loginStatus,200);
    assert.equal((await request('/me',{auth:account.token}))[1].user.username,'Fandla');
    const [sent, message] = await request('/messages',{auth:login.token,data:{message:'<script>alert(1)</script>'}});
    assert.equal(sent,201);
    assert.equal((await request('/messages',{auth:account.token}))[1].messages[0].body,'<script>alert(1)</script>');
    assert.equal((await request('/report',{auth:account.token,data:{id:message.id}}))[0],200);
    assert.equal(db.prepare('SELECT count(*) AS n FROM reports').get().n,1);
    db.prepare('UPDATE messages SET hidden=1 WHERE id=?').run(message.id);
    assert.equal((await request('/messages',{auth:account.token}))[1].messages.length,0);
    assert.equal((await request('/logout',{auth:account.token,data:{}}))[0],200);
    assert.equal((await request('/me',{auth:account.token}))[0],401);
    assert.equal((await fetch(base + '/server/security.js')).status,404);
    assert.equal((await fetch(base + '/community.html')).status,200);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
});
