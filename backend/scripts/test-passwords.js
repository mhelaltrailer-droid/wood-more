/* Run: node backend/scripts/test-passwords.js  (no DB needed — fake pool) */
const assert = require('assert');
process.env.PRIMARY_ADMIN_EMAIL = 'primary.admin@example.test';
const P = require('../passwords');
const A = require('../auth_tokens');

const PRIMARY = 'primary.admin@example.test';

function fakeDb(initialUsers) {
  const users = initialUsers.map((u) => ({ ...u }));
  const requests = [];
  const notifications = [];
  let reqSeq = 0;
  const log = [];
  return {
    users, requests, notifications, log,
    async query(sql, params = []) {
      log.push(sql);
      if (sql.startsWith('SELECT id, password FROM users WHERE password IS NULL OR password !~')) {
        const re = new RegExp(params[0].replace(/\\\$/g, '\\$'));
        return { rows: users.filter((u) => u.password == null || !re.test(u.password)).map((u) => ({ id: u.id, password: u.password })) };
      }
      if (sql.startsWith('UPDATE users SET password = $1 WHERE id = $2 AND password IS NOT DISTINCT FROM $3')) {
        const u = users.find((x) => x.id === params[1] && x.password === params[2]);
        if (u) u.password = params[0];
        return { rows: [], rowCount: u ? 1 : 0 };
      }
      if (sql.startsWith('UPDATE users SET password = $1 WHERE id = $2 AND password = $3')) {
        const u = users.find((x) => x.id === params[1] && x.password === params[2]);
        if (u) u.password = params[0];
        return { rows: [], rowCount: u ? 1 : 0 };
      }
      if (sql.startsWith('SELECT id, name, email FROM users WHERE LOWER(TRIM(email))')) {
        const u = users.find((x) => String(x.email).trim().toLowerCase() === params[0]);
        return { rows: u ? [{ id: u.id, name: u.name, email: u.email }] : [] };
      }
      if (sql.startsWith('SELECT id, role FROM users WHERE LOWER(TRIM(email))')) {
        const u = users.find((x) => String(x.email).trim().toLowerCase() === params[0]);
        return { rows: u ? [{ id: u.id, role: u.role }] : [] };
      }
      if (sql.startsWith('INSERT INTO password_reset_requests')) {
        const recent = requests.some((r) => r.user_id === params[0] && Date.now() - r.at < 3600 * 1000 - 0);
        if (recent) return { rows: [] };
        const row = { id: ++reqSeq, user_id: params[0], at: Date.now() };
        requests.push(row);
        return { rows: [{ id: row.id }] };
      }
      if (sql.startsWith('DELETE FROM password_reset_requests WHERE id')) {
        const i = requests.findIndex((r) => r.id === params[0]);
        if (i >= 0) requests.splice(i, 1);
        return { rows: [] };
      }
      if (sql.startsWith('INSERT INTO notifications')) {
        if (this.failNotify) throw new Error('boom');
        notifications.push({ recipient_user_id: params[0], recipient_role: params[1], title: params[2], body: params[3], event_type: params[4], actor_user_id: params[5] });
        return { rows: [] };
      }
      throw new Error('unexpected sql: ' + sql.slice(0, 80));
    },
  };
}

const muteLogs = async (fn) => {
  const orig = [console.log, console.warn];
  const out = [];
  console.log = (...a) => out.push(a.join(' '));
  console.warn = (...a) => out.push(a.join(' '));
  try { await fn(); } finally { [console.log, console.warn] = orig; }
  return out;
};

(async () => {
  // ——— hashing ———
  const h = await P.hashPassword('s3cret');
  assert.ok(P.isBcryptHash(h) && h.startsWith('$2'), 'bcrypt hash');
  assert.ok(h.includes('$10$'), 'cost 10');
  assert.ok(!P.isBcryptHash('0000') && !P.isBcryptHash('') && !P.isBcryptHash(null));
  assert.deepStrictEqual(await P.verifyPassword(h, 's3cret'), { ok: true, rehash: false });
  assert.strictEqual((await P.verifyPassword(h, 'wrong')).ok, false);
  // plaintext fallback: same semantics as before (stored trimmed, empty => '0000')
  assert.deepStrictEqual(await P.verifyPassword('abc ', 'abc'), { ok: true, rehash: true });
  assert.strictEqual((await P.verifyPassword('abc', 'abd')).ok, false);
  assert.deepStrictEqual(await P.verifyPassword('', '0000'), { ok: true, rehash: true });
  assert.strictEqual((await P.verifyPassword('  ', 'x')).ok, false);

  // ——— migration: idempotent, trims like old login, never logs passwords ———
  const SECRET_A = 'plain-pass-A', SECRET_B = 'plain-pass-B';
  const existing = await P.hashPassword('already');
  const db = fakeDb([
    { id: 1, name: 'Admin', email: PRIMARY, role: 'app_admin', password: SECRET_A },
    { id: 2, name: 'Shams', email: 'shams', role: 'operation_manager', password: ' ' + SECRET_B + ' ' },
    { id: 3, name: 'Hashed', email: 'h@x.com', role: 'qs', password: existing },
    { id: 4, name: 'Empty', email: 'e', role: 'qs', password: '' },
  ]);
  const logs = await muteLogs(async () => { await P.migratePasswords(db); });
  assert.deepStrictEqual(logs, ['[password-hash] start', '[password-hash] hashed rows=3', '[password-hash] done']);
  assert.ok(!logs.join('\n').includes(SECRET_A) && !logs.join('\n').includes(SECRET_B));
  assert.strictEqual(db.users[2].password, existing, 'existing hash untouched');
  assert.ok(db.users.every((u) => P.isBcryptHash(u.password)));
  assert.strictEqual((await P.verifyPassword(db.users[0].password, SECRET_A)).ok, true);
  assert.strictEqual((await P.verifyPassword(db.users[1].password, SECRET_B)).ok, true, 'trimmed like old login');
  assert.strictEqual((await P.verifyPassword(db.users[3].password, '0000')).ok, true, 'empty => 0000');
  const snapshot = db.users.map((u) => u.password).join('|');
  const logs2 = await muteLogs(async () => { await P.migratePasswords(db); });
  assert.deepStrictEqual(logs2, ['[password-hash] start', '[password-hash] hashed rows=0', '[password-hash] done']);
  assert.strictEqual(db.users.map((u) => u.password).join('|'), snapshot, 'second run is a no-op');

  // ——— plaintext fallback + immediate rehash ———
  const db2 = fakeDb([{ id: 9, name: 'Old', email: 'old', role: 'qs', password: 'legacy1' }]);
  const stored = db2.users[0].password;
  const v = await P.verifyPassword(stored, 'legacy1');
  assert.deepStrictEqual(v, { ok: true, rehash: true });
  assert.strictEqual(await P.rehashPlaintext(db2, 9, stored, 'legacy1'), true);
  assert.ok(P.isBcryptHash(db2.users[0].password));
  assert.ok((await P.verifyPassword(db2.users[0].password, 'legacy1')).ok);
  // concurrent change is not overwritten
  const db3 = fakeDb([{ id: 9, name: 'Old', email: 'old', role: 'qs', password: 'changed-meanwhile' }]);
  await P.rehashPlaintext(db3, 9, 'legacy1', 'legacy1');
  assert.strictEqual(db3.users[0].password, 'changed-meanwhile');
  // unknown user: dummy check does not throw
  await P.burnPasswordCheck('whatever');

  // ——— forgot password ———
  const fdb = fakeDb([
    { id: 1, name: 'مدير', email: PRIMARY, role: 'app_admin', password: 'x' },
    { id: 2, name: 'Shams', email: 'shams', role: 'operation_manager', password: 'x' },
    { id: 3, name: 'Amr', email: 'amr@x.com', role: 'site_engineer', password: 'x' },
  ]);
  const opts = { primaryEmail: PRIMARY };
  let r = await P.requestPasswordReset(fdb, '  Shams ', opts); // username-style login, case/space-insensitive
  assert.strictEqual(r.notified, true);
  assert.strictEqual(fdb.notifications.length, 1);
  assert.deepStrictEqual(
    [fdb.notifications[0].recipient_user_id, fdb.notifications[0].event_type, fdb.notifications[0].body, fdb.notifications[0].actor_user_id],
    [1, 'password_reset_request', 'Shams ارسل طلب تغيير كلمة السر', 2],
  );
  // second request in the hour: silently ignored (no extra notification)
  r = await P.requestPasswordReset(fdb, 'shams', opts);
  assert.deepStrictEqual([r.notified, r.reason], [false, 'rate_limited']);
  assert.strictEqual(fdb.notifications.length, 1);
  // another user is independent
  assert.strictEqual((await P.requestPasswordReset(fdb, 'amr@x.com', opts)).notified, true);
  assert.strictEqual(fdb.notifications.length, 2);
  // unknown / empty identifiers: nothing created, never throws
  for (const bad of ['nobody', '', null, undefined, 'x'.repeat(400)]) {
    r = await P.requestPasswordReset(fdb, bad, opts);
    assert.strictEqual(r.notified, false);
  }
  assert.strictEqual(fdb.notifications.length, 2);
  assert.strictEqual(fdb.requests.length, 2);
  // notification failure rolls the request row back so the user can retry
  const fdb2 = fakeDb(fdb.users);
  fdb2.failNotify = true;
  await muteLogs(async () => { r = await P.requestPasswordReset(fdb2, 'shams', opts); });
  assert.deepStrictEqual([r.notified, r.reason], [false, 'error']);
  assert.strictEqual(fdb2.requests.length, 0);
  // no email is ever involved
  assert.ok(!P.requestPasswordReset.toString().toLowerCase().includes('sendmail'));

  // ——— IP limiter ———
  let t = 0;
  const lim = P.createIpLimiter({ max: 3, windowMs: 1000, now: () => t });
  assert.deepStrictEqual([1, 2, 3, 4].map(() => lim.allow('1.1.1.1')), [true, true, true, false]);
  assert.strictEqual(lim.allow('2.2.2.2'), true);
  t = 1500;
  assert.strictEqual(lim.allow('1.1.1.1'), true, 'window expires');
  assert.strictEqual(P.clientIp({ headers: { 'cf-connecting-ip': '9.9.9.9', 'x-forwarded-for': '1.1.1.1, 2.2.2.2' } }), '9.9.9.9');
  assert.strictEqual(P.clientIp({ headers: { 'x-forwarded-for': '1.1.1.1, 2.2.2.2' } }), '1.1.1.1');
  assert.strictEqual(P.clientIp({ headers: {}, socket: { remoteAddress: '3.3.3.3' } }), '3.3.3.3');

  // ——— auth middleware route lists ———
  assert.strictEqual(A.isPublicRoute('POST', '/auth/forgot-password'), true, 'forgot-password is always open');
  assert.strictEqual(A.isPublicRoute('GET', '/auth/forgot-password'), false);
  assert.strictEqual(A.isSensitiveRoute('PUT', '/users/5/password'), true);
  assert.strictEqual(A.isSensitiveRoute('PUT', '/users/5'), true);
  const mw = A.createAuthMiddleware({ query: async () => ({ rows: [] }) }, { now: () => new Date('2026-12-28T00:00:00Z'), env: {} });
  const out = await new Promise((resolve) => {
    const res = { status() { return this; }, json: (b) => resolve({ blocked: b }) };
    mw({ method: 'POST', path: '/auth/forgot-password', headers: {}, body: {}, query: {} }, res, () => resolve({ next: true }));
  });
  assert.deepStrictEqual(out, { next: true }, 'open even after the legacy grace period');

  console.log('passwords tests: ok');
})().catch((e) => { console.error(e); process.exit(1); });
