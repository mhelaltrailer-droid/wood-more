/* Run: node backend/scripts/test-auth-tokens.js  (no DB needed — fake pool) */
const assert = require('assert');
process.env.PRIMARY_ADMIN_EMAIL = 'primary.admin@example.test';
const A = require('../auth_tokens');

function fakePool(users) {
  const sessions = [];
  return {
    sessions,
    async query(sql, params = []) {
      if (sql.startsWith('INSERT INTO user_sessions')) {
        sessions.push({ id: sessions.length + 1, user_id: params[0], token_hash: params[1], expires_at: params[2], last_used_at: new Date(), revoked_at: null });
        return { rows: [] };
      }
      if (sql.includes('FROM user_sessions s JOIN users u')) {
        const s = sessions.find((x) => x.token_hash === params[0]);
        if (!s) return { rows: [] };
        const u = users.find((x) => x.id === s.user_id);
        return { rows: [{ session_id: s.id, expires_at: s.expires_at, revoked_at: s.revoked_at, last_used_at: s.last_used_at, ...u }] };
      }
      if (sql.startsWith('UPDATE user_sessions SET revoked_at = NOW() WHERE user_id')) {
        sessions.filter((x) => x.user_id === params[0]).forEach((x) => { x.revoked_at = new Date(); });
        return { rows: [] };
      }
      if (sql.startsWith('UPDATE user_sessions SET revoked_at = NOW() WHERE token_hash')) {
        sessions.filter((x) => x.token_hash === params[0]).forEach((x) => { x.revoked_at = new Date(); });
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
}

function run(mw, req) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ status: this.statusCode, body: b, next: false }); } };
    mw(req, res, () => resolve({ status: 200, next: true }));
  });
}
const mkReq = (method, path, opts = {}) => ({ method, path, headers: opts.headers || {}, body: opts.body || {}, query: opts.query || {} });

(async () => {
  // Plain-username "emails" like "shams" must work unchanged (no email validation).
  const users = [
    { id: 13, name: 'Admin', email: 'primary.admin@example.test', role: 'app_admin' },
    { id: 7, name: 'Shams', email: 'shams', role: 'operation_manager' },
  ];
  const pool = fakePool(users);
  const before = new Date('2026-12-20T00:00:00Z');
  const after = new Date('2026-12-28T00:00:00Z');
  const mwBefore = A.createAuthMiddleware(pool, { now: () => before, env: {} });
  const mwAfter = A.createAuthMiddleware(pool, { now: () => after, env: {} });

  const { token } = await A.createSession(pool, 7);
  assert.ok(token.length >= 40);
  assert.notStrictEqual(pool.sessions[0].token_hash, token, 'raw token must not be stored');
  assert.strictEqual(pool.sessions[0].token_hash, A.hashToken(token));

  // token wins over spoofed requester fields
  let req = mkReq('GET', '/users', { headers: { authorization: 'Bearer ' + token }, query: { requesterEmail: 'primary.admin@example.test', actorUserId: '13' } });
  let out = await run(mwAfter, req);
  assert.ok(out.next);
  assert.strictEqual(req.authUser.id, 7);
  assert.strictEqual(req.authUser.email, 'shams');
  assert.strictEqual(req.query.requesterEmail, 'shams');
  assert.strictEqual(req.query.actorUserId, '7');
  assert.strictEqual(A.callerUserId(req, '13'), 7);

  // no token: grace before cutoff, update_required after
  out = await run(mwBefore, mkReq('GET', '/notifications', { query: { userId: '7' } }));
  assert.ok(out.next);
  out = await run(mwAfter, mkReq('GET', '/notifications'));
  assert.deepStrictEqual([out.status, out.body.error], [401, 'update_required']);
  // sensitive routes: no grace
  for (const [m, p] of [['POST', '/users'], ['PUT', '/users/5'], ['DELETE', '/users/5'], ['PUT', '/system-lock'], ['PUT', '/home-icons-visibility/qs']]) {
    out = await run(mwBefore, mkReq(m, p));
    assert.strictEqual(out.status, 401, m + ' ' + p);
  }
  // public routes always pass (old APKs can still log in and download updates)
  for (const [m, p] of [
    ['POST', '/auth/login'],
    ['GET', '/healthz'],
    ['GET', '/app-release/latest'],
    ['GET', '/system-lock'],
    ['GET', '/invoices-owner/public-verify/AbCdEfGhIjKlMnOpQrStUvWxYz012345'],
    ['GET', '/invoices-owner/public-verify/AbCdEfGhIjKlMnOpQrStUvWxYz012345/attachments/11'],
  ]) {
    assert.ok((await run(mwAfter, mkReq(m, p))).next, m + ' ' + p);
  }
  assert.strictEqual(
    A.isPublicRoute('GET', '/invoices-owner/public-verify/tok/attachments/1'),
    true,
  );
  assert.strictEqual(A.isPublicRoute('GET', '/invoices-owner/verify/tok'), false);
  // bad token
  out = await run(mwBefore, mkReq('GET', '/users', { headers: { authorization: 'Bearer nope' } }));
  assert.deepStrictEqual([out.status, out.body.error], [401, 'token_invalid']);
  // bad token on login is ignored
  assert.ok((await run(mwBefore, mkReq('POST', '/auth/login', { headers: { authorization: 'Bearer nope' } }))).next);
  // expired
  pool.sessions[0].expires_at = '2026-12-01T00:00:00Z';
  out = await run(mwBefore, mkReq('GET', '/users', { headers: { authorization: 'Bearer ' + token } }));
  assert.deepStrictEqual([out.status, out.body.error], [401, 'token_expired']);
  // revoked
  const t2 = (await A.createSession(pool, 7)).token;
  await A.revokeUserSessions(pool, 7);
  out = await run(mwBefore, mkReq('GET', '/users', { headers: { authorization: 'Bearer ' + t2 } }));
  assert.strictEqual(out.body.error, 'token_invalid');
  // logout revokes only the given token
  const t3 = (await A.createSession(pool, 13)).token;
  const t4 = (await A.createSession(pool, 13)).token;
  await A.revokeToken(pool, t3);
  assert.strictEqual((await run(mwBefore, mkReq('GET', '/x', { headers: { authorization: 'Bearer ' + t3 } }))).status, 401);
  assert.ok((await run(mwBefore, mkReq('GET', '/x', { headers: { authorization: 'Bearer ' + t4 } }))).next);
  // view-as: requester id comes from the token
  req = mkReq('GET', '/x', { headers: { authorization: 'Bearer ' + t4, 'x-requester-user-id': '99' } });
  req.viewAsRole = 'qs'; req.viewAsRequesterId = 99;
  await run(mwBefore, req);
  assert.strictEqual(req.viewAsRequesterId, 13);
  // env override of cutoff
  assert.strictEqual(A.legacyAuthUntil({ LEGACY_AUTH_UNTIL: '2027-01-10' }).toISOString().slice(0, 10), '2027-01-10');
  assert.strictEqual(A.legacyAuthUntil({}).toISOString(), new Date(A.DEFAULT_LEGACY_AUTH_UNTIL).toISOString());
  console.log('auth_tokens tests: ok');
})().catch((e) => { console.error(e); process.exit(1); });
