/**
 * Token auth — جلسات مبهمة (opaque) مخزنة كـ SHA-256 فقط في user_sessions.
 * الهوية تُستنتج من Authorization: Bearer <token> وليس من requesterEmail / userId في الطلب.
 */
const crypto = require('crypto');

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 يوم
// فترة السماح للنسخ القديمة (بدون توكن). تُغيَّر عبر env LEGACY_AUTH_UNTIL (ISO date).
const DEFAULT_LEGACY_AUTH_UNTIL = '2026-12-27T00:00:00+02:00';
const LAST_USED_THROTTLE_MS = 5 * 60 * 1000;
const UPDATE_REQUIRED_MESSAGE = 'من فضلك حدّث التطبيق';

function legacyAuthUntil(env = process.env) {
  const raw = String((env && env.LEGACY_AUTH_UNTIL) || '').trim();
  if (raw) {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) return d;
    console.warn('[auth] invalid LEGACY_AUTH_UNTIL, using default');
  }
  return new Date(DEFAULT_LEGACY_AUTH_UNTIL);
}

function hashToken(raw) {
  return crypto.createHash('sha256').update(String(raw), 'utf8').digest('hex');
}

function generateToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function readBearer(req) {
  const h = String((req.headers && req.headers.authorization) || '').trim();
  const m = /^Bearer\s+(\S+)$/i.exec(h);
  return m ? m[1] : null;
}

async function ensureUserSessionsTable(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_sessions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL,
      last_used_at TIMESTAMPTZ,
      revoked_at TIMESTAMPTZ
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id)');
}

async function createSession(pool, userId) {
  const raw = generateToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await pool.query(
    'INSERT INTO user_sessions (user_id, token_hash, expires_at, last_used_at) VALUES ($1, $2, $3, NOW())',
    [userId, hashToken(raw), expiresAt.toISOString()],
  );
  return { token: raw, expiresAt };
}

async function revokeUserSessions(db, userId) {
  const id = parseInt(userId, 10);
  if (!Number.isInteger(id)) return;
  await db.query(
    'UPDATE user_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL',
    [id],
  );
}

async function revokeToken(pool, raw) {
  if (!raw) return;
  await pool.query(
    'UPDATE user_sessions SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL',
    [hashToken(raw)],
  );
}

/** مسارات تعمل بدون توكن دائماً (تسجيل الدخول، الصحة، وتحديث التطبيق للنسخ القديمة). */
function isPublicRoute(method, path) {
  const m = String(method || '').toUpperCase();
  const p = String(path || '');
  if (m === 'OPTIONS') return true;
  if (p === '/' || p === '/healthz') return true;
  if (m === 'POST' && p === '/auth/login') return true;
  if (m === 'POST' && p === '/auth/logout') return true;
  // نسيت كلمة السر: عام عمداً (المستخدم لا يقدر يسجّل دخول).
  if (m === 'POST' && p === '/auth/forgot-password') return true;
  if (m === 'GET' && p === '/system-lock') return true;
  // النسخ القديمة لازم تقدر تنزّل التحديث حتى بعد انتهاء فترة السماح.
  if ((m === 'GET' || m === 'HEAD') && p.startsWith('/app-release/')) return true;
  // QR verification for printed owner-invoice folders (no login).
  if (
    (m === 'GET' || m === 'HEAD') &&
    p.startsWith('/invoices-owner/public-verify/')
  ) {
    return true;
  }
  return false;
}

/** عمليات إدارية حساسة: تتطلب توكن فوراً بدون فترة سماح. */
function isSensitiveRoute(method, path) {
  const m = String(method || '').toUpperCase();
  const p = String(path || '');
  if (m === 'POST' && p === '/users') return true;
  if ((m === 'PUT' || m === 'PATCH' || m === 'DELETE') && /^\/users\/\d+\/?$/.test(p)) return true;
  if (m === 'PUT' && /^\/users\/\d+\/password\/?$/.test(p)) return true;
  if (m === 'PUT' && p === '/system-lock') return true;
  if ((m === 'GET' || m === 'PUT') && p === '/system-lock/config') return true;
  if (m === 'PUT' && p.startsWith('/home-icons-visibility/')) return true;
  return false;
}

// حقول "من أنا" التي كان العميل يرسلها — تُستبدل بهوية التوكن إن وُجدت.
const EMAIL_IDENTITY_FIELDS = ['requesterEmail'];
const ID_IDENTITY_FIELDS = ['requesterUserId', 'actorUserId', 'managerUserId', 'manager_user_id'];

function applyAuthIdentity(req) {
  const u = req.authUser;
  if (!u) return;
  for (const src of [req.body, req.query]) {
    if (!src || typeof src !== 'object') continue;
    for (const f of EMAIL_IDENTITY_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(src, f)) src[f] = u.email;
    }
    for (const f of ID_IDENTITY_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(src, f)) src[f] = typeof src[f] === 'string' ? String(u.id) : u.id;
    }
  }
  // View as: الطالب دائماً هو صاحب التوكن.
  if (req.headers && req.headers['x-requester-user-id'] != null) {
    req.headers['x-requester-user-id'] = String(u.id);
  }
  if (req.viewAsRole) req.viewAsRequesterId = u.id;
}

/** معرّف المستخدم الطالب: من التوكن إن وُجد، وإلا القيمة المرسلة (المسار القديم). */
function callerUserId(req, raw) {
  if (req && req.authUser) return req.authUser.id;
  return parseInt(String(raw ?? ''), 10);
}

const _legacyLogAt = new Map();
function logLegacy(req) {
  const key = req.method + ' ' + req.path;
  const now = Date.now();
  const last = _legacyLogAt.get(key) || 0;
  if (now - last < 60 * 1000) return;
  _legacyLogAt.set(key, now);
  console.log('[auth-legacy] ' + key);
}

function createAuthMiddleware(pool, opts = {}) {
  const nowFn = opts.now || (() => new Date());
  const env = opts.env || process.env;
  return async function authMiddleware(req, res, next) {
    const method = String(req.method || '').toUpperCase();
    const path = String(req.path || '');
    const isPublic = isPublicRoute(method, path);
    const raw = readBearer(req);
    if (raw) {
      let row = null;
      try {
        const r = await pool.query(
          `SELECT s.id AS session_id, s.expires_at, s.revoked_at, s.last_used_at,
                  u.id, u.name, u.email, u.role
             FROM user_sessions s JOIN users u ON u.id = s.user_id
            WHERE s.token_hash = $1
            LIMIT 1`,
          [hashToken(raw)],
        );
        row = r.rows[0] || null;
      } catch (e) {
        console.warn('[auth] session lookup failed:', e && e.message ? e.message : e);
        return res.status(503).json({ error: 'auth_unavailable' });
      }
      let failure = null;
      if (!row || row.revoked_at) failure = 'token_invalid';
      else if (new Date(row.expires_at).getTime() <= nowFn().getTime()) failure = 'token_expired';
      if (failure) {
        // توكن قديم على مسار عام (مثل تسجيل الدخول): تجاهله.
        if (isPublic) return next();
        return res.status(401).json({ error: failure });
      }
      req.authUser = {
        id: parseInt(row.id, 10),
        name: row.name,
        // الإيميل قد يكون اسم مستخدم عادي (مثل shams) — يُحفظ كما هو في DB بدون أي تحقق صيغة.
        email: row.email == null ? '' : String(row.email),
        // للمقارنة فقط (نفس ما كان الكود يفعله بـ requesterEmail: trim + lower).
        emailNorm: String(row.email || '').trim().toLowerCase(),
        role: row.role,
      };
      req.authSessionId = row.session_id;
      req.authToken = raw;
      const lastUsed = row.last_used_at ? new Date(row.last_used_at).getTime() : 0;
      if (nowFn().getTime() - lastUsed > LAST_USED_THROTTLE_MS) {
        pool
          .query('UPDATE user_sessions SET last_used_at = NOW() WHERE id = $1', [row.session_id])
          .catch(() => {});
      }
      applyAuthIdentity(req);
      return next();
    }
    if (isPublic) return next();
    if (isSensitiveRoute(method, path)) {
      return res.status(401).json({ error: 'update_required', message: UPDATE_REQUIRED_MESSAGE });
    }
    if (nowFn().getTime() >= legacyAuthUntil(env).getTime()) {
      return res.status(401).json({ error: 'update_required', message: UPDATE_REQUIRED_MESSAGE });
    }
    logLegacy(req);
    return next();
  };
}

module.exports = {
  SESSION_TTL_MS,
  DEFAULT_LEGACY_AUTH_UNTIL,
  legacyAuthUntil,
  hashToken,
  generateToken,
  readBearer,
  ensureUserSessionsTable,
  createSession,
  revokeUserSessions,
  revokeToken,
  isPublicRoute,
  isSensitiveRoute,
  applyAuthIdentity,
  callerUserId,
  createAuthMiddleware,
};
