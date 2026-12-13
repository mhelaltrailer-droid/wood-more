/**
 * كلمات السر: bcrypt (bcryptjs، cost 10) + نسيت كلمة السر (إشعار داخل التطبيق فقط، بدون إيميل).
 * لا تُسجَّل أي كلمة سر في اللوج ولا تُرجَع في أي رد.
 */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const BCRYPT_COST = 10;
const BCRYPT_RE = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;
const MAX_PASSWORD_BYTES = 72; // حد bcrypt
const RESET_REQUEST_WINDOW_SQL = "INTERVAL '1 hour'";
const FORGOT_IP_MAX = 20;
const FORGOT_IP_WINDOW_MS = 60 * 60 * 1000;
const DEFAULT_PASSWORD = '0000';

// hash حقيقي لكلمة عشوائية — يُستخدم لتوحيد زمن الرد عند مستخدم غير موجود.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password-' + crypto.randomBytes(8).toString('hex'), BCRYPT_COST);

function isBcryptHash(v) {
  return typeof v === 'string' && BCRYPT_RE.test(v);
}

/** نفس منطق المقارنة القديم: (stored || '0000').trim() */
function effectivePlain(stored) {
  return String(stored || DEFAULT_PASSWORD).trim();
}

async function hashPassword(plain) {
  return bcrypt.hash(String(plain), BCRYPT_COST);
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a), 'utf8').digest();
  const hb = crypto.createHash('sha256').update(String(b), 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb);
}

/**
 * يتحقق من كلمة السر المدخلة (بعد trim) مقابل القيمة المخزنة.
 * { ok, rehash } — rehash=true لو المخزن كان plaintext وطابق (يجب تحويله لـ hash فوراً).
 */
async function verifyPassword(stored, plain) {
  const pwd = String(plain == null ? '' : plain);
  if (isBcryptHash(stored)) {
    try {
      return { ok: await bcrypt.compare(pwd, stored), rehash: false };
    } catch (_) {
      return { ok: false, rehash: false };
    }
  }
  const ok = safeEqual(effectivePlain(stored), pwd);
  return { ok, rehash: ok };
}

/** مقارنة وهمية لتقليل فرق الزمن بين مستخدم موجود وغير موجود. */
async function burnPasswordCheck(plain) {
  try {
    await bcrypt.compare(String(plain == null ? '' : plain), DUMMY_HASH);
  } catch (_) {}
}

/** يحوّل plaintext إلى hash لو القيمة لم تتغير (WHERE password = القديمة). best-effort. */
async function rehashPlaintext(db, userId, storedRaw, plain) {
  try {
    const h = await hashPassword(plain);
    await db.query('UPDATE users SET password = $1 WHERE id = $2 AND password = $3', [h, userId, storedRaw]);
    return true;
  } catch (e) {
    console.warn('[password-hash] rehash failed:', e && e.message ? e.message : e);
    return false;
  }
}

/** Migration idempotent: يعمل hash لكل users.password ليس bcrypt. لا يطبع كلمات سر. */
async function migratePasswords(db) {
  console.log('[password-hash] start');
  const r = await db.query(
    "SELECT id, password FROM users WHERE password IS NULL OR password !~ $1",
    ['^\\$2[aby]\\$[0-9]{2}\\$'],
  );
  let hashed = 0;
  let failed = 0;
  for (const row of r.rows) {
    try {
      const h = await hashPassword(effectivePlain(row.password));
      const u = await db.query('UPDATE users SET password = $1 WHERE id = $2 AND password IS NOT DISTINCT FROM $3', [
        h,
        row.id,
        row.password,
      ]);
      if (u.rowCount === undefined || u.rowCount > 0) hashed++;
    } catch (e) {
      failed++;
      console.warn('[password-hash] row failed id=' + row.id + ':', e && e.message ? e.message : e);
    }
  }
  console.log('[password-hash] hashed rows=' + hashed + (failed ? ' failed=' + failed : ''));
  console.log('[password-hash] done');
  return { hashed, failed };
}

async function ensurePasswordResetRequestsTable(db) {
  await db.query(
    'CREATE TABLE IF NOT EXISTS password_reset_requests (' +
      'id SERIAL PRIMARY KEY, ' +
      'user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, ' +
      'requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW())',
  );
  await db.query(
    'CREATE INDEX IF NOT EXISTS idx_password_reset_requests_user_time ON password_reset_requests(user_id, requested_at DESC)',
  );
  await db.query("DELETE FROM password_reset_requests WHERE requested_at < NOW() - INTERVAL '30 days'");
}

/**
 * طلب نسيت كلمة السر. لا يرمي أبداً ولا يكشف وجود الحساب (المستدعي يرد دائماً بنفس الرد).
 * - طلب واحد لكل مستخدم كل ساعة (مسجّل في DB).
 * - إشعار داخل التطبيق للمسؤول الأساسي فقط.
 */
async function requestPasswordReset(db, identifier, opts = {}) {
  const primaryEmail = String(opts.primaryEmail || '').trim().toLowerCase();
  const id = String(identifier == null ? '' : identifier).trim().toLowerCase();
  if (!id || id.length > 320 || !primaryEmail) return { notified: false, reason: 'ignored' };
  let requestId = null;
  try {
    const u = await db.query('SELECT id, name, email FROM users WHERE LOWER(TRIM(email)) = $1 LIMIT 1', [id]);
    const user = u.rows[0];
    if (!user) return { notified: false, reason: 'no_user' };
    const ins = await db.query(
      'INSERT INTO password_reset_requests (user_id) SELECT $1::int ' +
        'WHERE NOT EXISTS (SELECT 1 FROM password_reset_requests WHERE user_id = $1::int ' +
        'AND requested_at > NOW() - ' + RESET_REQUEST_WINDOW_SQL + ') RETURNING id',
      [parseInt(user.id, 10)],
    );
    if (!ins.rows.length) return { notified: false, reason: 'rate_limited' };
    requestId = ins.rows[0].id;
    const a = await db.query('SELECT id, role FROM users WHERE LOWER(TRIM(email)) = $1 LIMIT 1', [primaryEmail]);
    const admin = a.rows[0];
    if (!admin) throw new Error('primary admin not found');
    const displayName = String(user.name || '').trim() || String(user.email || '').trim() || '—';
    await db.query(
      'INSERT INTO notifications (recipient_user_id, recipient_role, title, body, event_type, ' +
        'actor_user_id, actor_user_name, project_name, created_at, is_read) ' +
        'VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, FALSE)',
      [
        parseInt(admin.id, 10),
        String(admin.role || 'app_admin'),
        'طلب تغيير كلمة السر',
        displayName + ' ارسل طلب تغيير كلمة السر',
        'password_reset_request',
        parseInt(user.id, 10),
        displayName,
        null,
        (opts.now ? opts.now() : new Date()).toISOString(),
      ],
    );
    return { notified: true };
  } catch (e) {
    console.warn('[forgot-password] failed:', e && e.message ? e.message : e);
    if (requestId != null) {
      // لا نحرم المستخدم من ساعة كاملة لو الإشعار نفسه فشل.
      await db.query('DELETE FROM password_reset_requests WHERE id = $1', [requestId]).catch(() => {});
    }
    return { notified: false, reason: 'error' };
  }
}

/** حد بسيط لكل IP (in-memory): max طلبات كل window. */
function createIpLimiter({ max = FORGOT_IP_MAX, windowMs = FORGOT_IP_WINDOW_MS, now = () => Date.now() } = {}) {
  const hits = new Map();
  return {
    allow(ip) {
      const key = String(ip || 'unknown');
      const t = now();
      const arr = (hits.get(key) || []).filter((x) => t - x < windowMs);
      if (arr.length >= max) {
        hits.set(key, arr);
        return false;
      }
      arr.push(t);
      hits.set(key, arr);
      if (hits.size > 5000) {
        for (const [k, v] of hits) {
          if (!v.some((x) => t - x < windowMs)) hits.delete(k);
        }
      }
      return true;
    },
  };
}

/** عنوان العميل: Cloudflare ثم X-Forwarded-For ثم socket. */
function clientIp(req) {
  const h = (req && req.headers) || {};
  const cf = String(h['cf-connecting-ip'] || '').trim();
  if (cf) return cf;
  const xff = String(h['x-forwarded-for'] || '').split(',')[0].trim();
  if (xff) return xff;
  return String((req && req.socket && req.socket.remoteAddress) || 'unknown');
}

module.exports = {
  BCRYPT_COST,
  MAX_PASSWORD_BYTES,
  isBcryptHash,
  hashPassword,
  verifyPassword,
  burnPasswordCheck,
  rehashPlaintext,
  migratePasswords,
  ensurePasswordResetRequestsTable,
  requestPasswordReset,
  createIpLimiter,
  clientIp,
};
