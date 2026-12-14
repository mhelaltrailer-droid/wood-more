/* Run: node backend/scripts/test-primary-admin-lock.js  (no DB needed — fake pool) */
const assert = require('assert');
process.env.PRIMARY_ADMIN_EMAIL = 'primary.admin@example.test';
const L = require('../primary_admin_lock');

const PRIMARY = 'primary.admin@example.test';
const PID = 13;
const PNAME = 'محمد هلال';
const INFO = { id: PID, name: PNAME, email: PRIMARY };

function fakePool(opts = {}) {
  const log = [];
  const mk = (tag) => ({
    async query(sql, params) {
      log.push({ tag, sql: String(sql).replace(/\s+/g, ' ').trim(), params });
      if (String(sql).startsWith('SELECT id, name FROM users WHERE lower(trim(email))')) {
        if (opts.lookupFails) throw new Error('db down');
        return { rows: opts.noPrimary ? [] : [{ id: PID, name: PNAME }] };
      }
      if (opts.failOn && String(sql).includes(opts.failOn)) throw new Error('boom');
      return { rows: [], rowCount: 1 };
    },
    release() { log.push({ tag, sql: 'RELEASE' }); },
  });
  const pool = mk('pool');
  pool.connect = async () => mk('client');
  pool.log = log;
  return pool;
}

const muteLogs = async (fn) => {
  const orig = [console.log, console.warn];
  const out = [];
  console.log = (...a) => out.push(a.join(' '));
  console.warn = (...a) => out.push(a.join(' '));
  try { await fn(); } finally { [console.log, console.warn] = orig; }
  return out;
};

function fakeRes() {
  const r = { code: 200, body: undefined };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}
const authReq = (email, id, extra = {}) => ({
  authUser: { id, email, emailNorm: email.toLowerCase(), role: 'app_admin' },
  path: '/x', ...extra,
});

(async () => {
  // ——— isPrimaryViewer: التوكن فقط ———
  assert.strictEqual(L.isPrimaryViewer(authReq(PRIMARY, PID)), true);
  assert.strictEqual(L.isPrimaryViewer(authReq('  Primary.Admin@Example.Test ', PID)), true);
  assert.strictEqual(L.isPrimaryViewer(authReq('shams', 5)), false);
  assert.strictEqual(L.isPrimaryViewer({ query: { requesterEmail: PRIMARY }, body: { requesterEmail: PRIMARY } }), false, 'legacy/spoofed email is not primary');

  // ——— sanitizer ———
  const S = (d) => L.sanitizeForViewer(d, INFO);
  // قائمة المستخدمين
  const users = [
    { id: 5, name: 'Ali', email: 'shams', role: 'site_engineer' },
    { id: PID, name: PNAME, email: PRIMARY, role: 'app_admin' },
    { id: 6, name: 'Omar', email: 'omar@x.com', role: 'qs' },
  ];
  assert.deepStrictEqual(S(users).map((u) => u.id), [5, 6]);
  assert.strictEqual(users.length, 3, 'input not mutated');
  // حضور: سجل له يُعاد تسميته (لا يُحذف هنا) + بريد
  const att = S([{ id: 1, user_id: PID, user_name: PNAME, user_email: PRIMARY, project_name: 'P1', type: 'in' }]);
  assert.strictEqual(att.length, 1);
  assert.strictEqual(att[0].user_name, 'الإدارة');
  assert.strictEqual(att[0].user_email, '');
  assert.strictEqual(att[0].project_name, 'P1');
  // أسماء المنفّذ/المسؤول (snake و camel)
  const rep = S({
    created_by_user_id: PID, created_by_user_name: PNAME,
    current_assignee_user_id: PID, current_assignee_user_name: PNAME,
    actor_user_id: 5, actor_user_name: 'Ali',
    actions: [{ actorUserId: PID, actorUserName: PNAME, toUserId: 5, toUserName: 'Ali', actorName: PNAME, uploaderName: 'x' }],
  });
  assert.strictEqual(rep.created_by_user_name, 'الإدارة');
  assert.strictEqual(rep.current_assignee_user_name, 'الإدارة');
  assert.strictEqual(rep.actor_user_name, 'Ali');
  assert.strictEqual(rep.actions[0].actorUserName, 'الإدارة');
  assert.strictEqual(rep.actions[0].actorName, 'الإدارة');
  assert.strictEqual(rep.actions[0].toUserName, 'Ali');
  // ids الأخرى المطابقة لرقمه لا تُلمس (project_id = 13 مثلاً)
  const proj = S({ id: PID, name: 'Villa 13', project_id: PID, contractor_id: PID, contractor_name: 'C', created_by_user_id: 5, created_by_user_name: 'Ali' });
  assert.strictEqual(proj.name, 'Villa 13');
  assert.strictEqual(proj.contractor_name, 'C');
  assert.strictEqual(proj.created_by_user_name, 'Ali');
  assert.deepStrictEqual(S([{ id: PID, name: 'Project 13' }]), [{ id: PID, name: 'Project 13' }]);
  // إشعار: النص يُستبدل لو المنفّذ هو، وإلا فقط لو الاسم متعدد الكلمات
  const note = S({ actor_user_id: PID, actor_user_name: PNAME, title: 'رفع ملف', body: 'قام "' + PNAME + '" برفع ملف' });
  assert.strictEqual(note.body, 'قام "الإدارة" برفع ملف');
  const note2 = S({ actor_user_id: 5, title: 'x', body: 'ذكر ' + PNAME + ' في الاجتماع' });
  assert.strictEqual(note2.body, 'ذكر الإدارة في الاجتماع');
  const single = L.sanitizeForViewer({ actor_user_id: 5, body: 'قابل محمد اليوم' }, { id: PID, name: 'محمد', email: PRIMARY });
  assert.strictEqual(single.body, 'قابل محمد اليوم', 'single-word name is not text-replaced without an actor match');
  const single2 = L.sanitizeForViewer({ actor_user_id: PID, actor_user_name: 'محمد', body: 'قام "محمد" بالرفع' }, { id: PID, name: 'محمد', email: PRIMARY });
  assert.strictEqual(single2.body, 'قام "الإدارة" بالرفع');
  assert.strictEqual(L.sanitizeForViewer({ actor_user_id: PID, body: 'محمدي' }, { id: PID, name: 'محمد', email: PRIMARY }).body, 'محمدي', 'word boundary');
  // اسم بدون id (حقل اسم مستخدم فقط)
  assert.strictEqual(S({ uploaderName: PNAME }).uploaderName, 'الإدارة');
  assert.strictEqual(S({ project_name: PNAME }).project_name, PNAME, 'non-user name keys are untouched');
  // بدون id معروف (حساب غير موجود): لا يكسر
  assert.deepStrictEqual(L.sanitizeForViewer([{ a: 1 }, null, 'x', 3], { id: null, name: '', email: PRIMARY }), [{ a: 1 }, null, 'x', 3]);
  // Date و null و أرقام تعدّي
  const d = new Date();
  assert.strictEqual(S({ when: d }).when, d);

  // ——— middleware ———
  {
    const pool = fakePool();
    const cache = L.createPrimaryInfoCache(pool);
    const mw = L.createHidingMiddleware(cache);
    // غير المسؤول: يُنظَّف
    const req = authReq('shams', 5, { path: '/users' });
    const res = fakeRes();
    await mw(req, res, () => {});
    res.json(users);
    assert.deepStrictEqual(res.body.map((u) => u.id), [5, 6]);
    assert.strictEqual(req.hiddenPrimaryUserId, PID);
    // طلب بدون توكن (legacy) يُعامل كغير مسؤول حتى لو أرسل بريده
    const lreq = { path: '/users', query: { requesterEmail: PRIMARY }, headers: {} };
    const lres = fakeRes();
    await mw(lreq, lres, () => {});
    lres.json(users);
    assert.strictEqual(lres.body.length, 2);
    // المسؤول نفسه: لا تنظيف ولا استعلام
    const before = pool.log.length;
    const preq = authReq(PRIMARY, PID, { path: '/users' });
    const pres = fakeRes();
    let nexted = false;
    await mw(preq, pres, () => { nexted = true; });
    pres.json(users);
    assert.ok(nexted);
    assert.strictEqual(pres.body.length, 3);
    assert.strictEqual(preq.hiddenPrimaryUserId, undefined);
    assert.strictEqual(pool.log.length, before);
    // تسجيل الدخول و healthz: بدون تنظيف وبدون استعلام DB
    const pool2 = fakePool();
    const mw2 = L.createHidingMiddleware(L.createPrimaryInfoCache(pool2));
    for (const p of ['/auth/login', '/healthz', '/']) {
      const r2 = fakeRes();
      await mw2({ path: p, headers: {} }, r2, () => {});
      r2.json({ id: PID, name: PNAME, email: PRIMARY, role: 'app_admin', token: 't' });
      assert.strictEqual(r2.body.email, PRIMARY, p);
    }
    assert.strictEqual(pool2.log.length, 0, 'no DB access on login/healthz');
    // الكاش: استعلام واحد لعدة طلبات
    const pool3 = fakePool();
    const c3 = L.createPrimaryInfoCache(pool3, { now: (() => { let t = 0; return () => t; })() });
    await c3.get(); await c3.get(); await c3.get();
    assert.strictEqual(pool3.log.filter((l) => l.tag === 'pool').length, 1);
    // فشل البحث: لا يكسر الطلب، ويُنظَّف بالبريد على الأقل
    const pool4 = fakePool({ lookupFails: true });
    const mw4 = L.createHidingMiddleware(L.createPrimaryInfoCache(pool4));
    const r4 = fakeRes();
    await muteLogs(async () => { await mw4(authReq('shams', 5), r4, () => {}); });
    r4.json(users);
    assert.strictEqual(r4.body.length, 2);
  }

  // ——— 404 guard ———
  {
    const g = L.createNotFoundGuard();
    const hit = async (req) => { const res = fakeRes(); let n = false; g(req, res, () => { n = true; }); return { res, n }; };
    for (const p of ['/users/13', '/users/13/password', '/users/13/home-icon-order', '/attendance/by-user/13', '/engineer-balance/13']) {
      const r = await hit({ ...authReq('shams', 5), path: p, hiddenPrimaryUserId: PID });
      assert.strictEqual(r.res.code, 404, p);
      assert.deepStrictEqual(r.res.body, { error: 'not found' });
      assert.strictEqual(r.n, false);
    }
    for (const p of ['/users/12', '/users/130', '/users/1/password', '/users', '/users/site-engineers', '/projects/13', '/attendance/by-user/12']) {
      const r = await hit({ ...authReq('shams', 5), path: p, hiddenPrimaryUserId: PID });
      assert.strictEqual(r.n, true, p);
    }
    // المسؤول نفسه يمر
    assert.strictEqual((await hit({ ...authReq(PRIMARY, PID), path: '/users/13' })).n, true);
    // legacy بدون id معروف لا يكسر
    assert.strictEqual((await hit({ path: '/users/13', headers: {} })).n, true);
  }

  // ——— bypass: فقط للمسؤول نفسه على صفّه ———
  {
    const run = async (req, targetId) => {
      const pool = fakePool();
      let used = null;
      await L.withPrimarySelfChange(pool, req, targetId, async (db) => {
        used = db === pool ? 'pool' : 'client';
        await db.query('UPDATE users SET password = $1 WHERE id = $2', ['h', targetId]);
      });
      return { used, log: pool.log };
    };
    const self = await run(authReq(PRIMARY, PID), '13');
    assert.strictEqual(self.used, 'client');
    const sqls = self.log.map((l) => l.sql);
    assert.deepStrictEqual(sqls.slice(0, 2), ['BEGIN', 'SELECT set_config($1, $2, true)']);
    assert.deepStrictEqual(self.log[1].params, ['app.primary_admin_change', 'on']);
    assert.ok(sqls.indexOf('UPDATE users SET password = $1 WHERE id = $2') > 1);
    assert.ok(sqls.includes('COMMIT') && sqls.includes('RELEASE'));
    assert.ok(self.log.slice(0, -1).every((l) => l.tag === 'client'), 'all on one client (same transaction)');
    // المسؤول يعدّل مستخدم آخر: بدون bypass
    const other = await run(authReq(PRIMARY, PID), 7);
    assert.strictEqual(other.used, 'pool');
    assert.ok(!other.log.some((l) => /set_config/.test(l.sql)));
    // مستخدم عادي id مختلف / يحاول id المسؤول: بدون bypass
    for (const [req, tid] of [[authReq('shams', 5), 13], [authReq('shams', 5), 5], [authReq('shams', PID), 13], [{ path: '/x' }, 13], [{ body: { requesterEmail: PRIMARY } }, 13]]) {
      const r = await run(req, tid);
      assert.strictEqual(r.used, 'pool');
      assert.ok(!r.log.some((l) => /set_config/.test(l.sql)));
    }
    // خطأ: ROLLBACK ويُرمى
    const pool = fakePool({ failOn: 'UPDATE users' });
    await assert.rejects(
      L.withPrimarySelfChange(pool, authReq(PRIMARY, PID), 13, (db) => db.query('UPDATE users SET name = 1')),
      /boom/,
    );
    const s2 = pool.log.map((l) => l.sql);
    assert.ok(s2.includes('ROLLBACK') && !s2.includes('COMMIT') && s2.includes('RELEASE'));
  }

  // ——— migration idempotent + log ———
  {
    const pool = fakePool();
    const out = await muteLogs(async () => { await L.ensurePrimaryAdminLock(pool); await L.ensurePrimaryAdminLock(pool); });
    assert.strictEqual(out.filter((l) => l === '[primary-admin-lock] ok').length, 2);
    const sqls = pool.log.map((l) => l.sql);
    assert.ok(sqls.some((q) => q.startsWith('CREATE OR REPLACE FUNCTION wm_primary_admin_guard()')));
    assert.ok(sqls.some((q) => q.startsWith('DROP TRIGGER IF EXISTS wm_primary_admin_guard_trg ON users')));
    assert.ok(sqls.some((q) => q.startsWith('CREATE TRIGGER wm_primary_admin_guard_trg BEFORE UPDATE OR DELETE ON users')));
    assert.ok(sqls.indexOf('BEGIN') < sqls.findIndex((q) => q.startsWith('CREATE OR REPLACE')));
    // الفشل لا يكسر الـ startup
    const bad = fakePool({ failOn: 'CREATE TRIGGER' });
    const out2 = await muteLogs(async () => { await L.ensurePrimaryAdminLock(bad); });
    assert.ok(out2.some((l) => l.includes('[primary-admin-lock] failed')));
    assert.ok(bad.log.some((l) => l.sql === 'ROLLBACK'));
    assert.ok(!out2.includes('[primary-admin-lock] ok'));
  }
  // ثوابت الـ SQL
  assert.ok(L.guardFunctionSql(PRIMARY).includes("'" + PRIMARY + "'"));
  assert.ok(L.guardFunctionSql(PRIMARY).includes("current_setting('app.primary_admin_change', true)"));
  assert.strictEqual(L.BYPASS_SETTING, 'app.primary_admin_change');
  // escaping + fail-safe لو المتغير مش متضبط
  assert.ok(L.guardFunctionSql("o'x@y.test").includes("= 'o''x@y.test' THEN"));
  assert.throws(() => L.guardFunctionSql('a$b@y.test'));
  {
    const { spawnSync } = require('child_process');
    const env = { ...process.env };
    delete env.PRIMARY_ADMIN_EMAIL;
    const code =
      "const L=require('../primary_admin_lock');" +
      "let used=false;L.ensurePrimaryAdminLock({connect(){used=true;throw new Error('no')}}).then(()=>{" +
      "process.exit(used||L.isPrimaryEmail('')||L.isPrimaryEmail('x')?1:0)})";
    const r = spawnSync(process.execPath, ['-e', code], { cwd: __dirname, env, encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(r.stderr.includes('[primary-admin] PRIMARY_ADMIN_EMAIL not set'));
  }

  console.log('test-primary-admin-lock: ok');
})().catch((e) => { console.error(e); process.exit(1); });
