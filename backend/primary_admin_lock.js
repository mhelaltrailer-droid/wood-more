/**
 * حماية وإخفاء حساب المسؤول الرئيسي.
 *
 * 1) قفل على مستوى قاعدة البيانات (Postgres trigger على users): يمنع حذف الصف وأي تعديل
 *    على أي عمود غير (name, password) إلا لو الـ transaction فيها set_config('app.primary_admin_change','on', true).
 *    السيرفر يضبط هذا الإعداد فقط عندما يكون صاحب التوكن هو المسؤول الرئيسي نفسه ويعدّل صفّه هو (withPrimarySelfChange).
 * 2) إخفاء كامل: طبقة تنظيف لكل ردود الـ API لأي شخص غير المسؤول الرئيسي:
 *    - يُحذف من أي قائمة مستخدمين.
 *    - يُستبدل اسمه بـ «الإدارة» حيث يظهر كاتب/منفّذ/مسؤول في السجلات.
 *    - يُحجب بريده.
 */

const { PRIMARY_ADMIN_EMAIL, PRIMARY_ADMIN_EMAIL_SET } = require('./primary_admin');
const HIDDEN_LABEL = 'الإدارة';
const BYPASS_SETTING = 'app.primary_admin_change';
const LOG_PREFIX = '[primary-admin-lock]';

function normEmail(v) {
  return String(v == null ? '' : v).trim().toLowerCase();
}

function isPrimaryEmail(email) {
  return normEmail(email) === PRIMARY_ADMIN_EMAIL;
}

/** هل صاحب الطلب (من التوكن فقط) هو المسؤول الرئيسي؟ بدون توكن = ليس هو. */
function isPrimaryViewer(req) {
  const u = req && req.authUser;
  return !!u && isPrimaryEmail(u.emailNorm != null ? u.emailNorm : u.email);
}

// ——— 1) trigger ———

/** الإيميل يدخل الـ SQL كـ literal مُهرَّب (من متغير البيئة فقط، مش من مدخل مستخدم). */
function sqlLiteral(v) {
  return "'" + String(v).replace(/'/g, "''") + "'";
}

/** نص دالة الـ trigger لإيميل معيّن (مُهرَّب). بيرمي خطأ لو الإيميل فيه حروف مش آمنة داخل dollar-quoting. */
function guardFunctionSql(email) {
  if (email.includes('\\') || email.includes('$') || email.includes(String.fromCharCode(0))) {
    throw new Error('unsafe PRIMARY_ADMIN_EMAIL');
  }
  return GUARD_FUNCTION_TEMPLATE.replace('__PRIMARY_EMAIL__', () => sqlLiteral(email));
}

const GUARD_FUNCTION_TEMPLATE = `
CREATE OR REPLACE FUNCTION wm_primary_admin_guard() RETURNS trigger AS $fn$
BEGIN
  IF COALESCE(current_setting('app.primary_admin_change', true), '') = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF lower(btrim(OLD.email)) = __PRIMARY_EMAIL__ THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'primary admin account is locked: delete is not allowed'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- مسموح فقط: name و password. أي عمود آخر (email, role, أو أي عمود صلاحيات يُضاف لاحقاً) ممنوع.
    IF (to_jsonb(NEW) - 'name' - 'password') IS DISTINCT FROM (to_jsonb(OLD) - 'name' - 'password') THEN
      RAISE EXCEPTION 'primary admin account is locked: email, role and permissions cannot be changed'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$fn$ LANGUAGE plpgsql
`;

const DROP_TRIGGER_SQL = 'DROP TRIGGER IF EXISTS wm_primary_admin_guard_trg ON users';
const CREATE_TRIGGER_SQL =
  'CREATE TRIGGER wm_primary_admin_guard_trg BEFORE UPDATE OR DELETE ON users ' +
  'FOR EACH ROW EXECUTE FUNCTION wm_primary_admin_guard()';

/** Idempotent. */
async function ensurePrimaryAdminLock(pool) {
  if (!PRIMARY_ADMIN_EMAIL_SET) {
    // fail-safe: لا نمسّ الـ trigger الحالي (لا نحذفه ولا نستبدله بإيميل فاضي).
    console.error(LOG_PREFIX + ' PRIMARY_ADMIN_EMAIL not set — existing DB trigger left as-is');
    return;
  }
  let guardSql;
  try {
    guardSql = guardFunctionSql(PRIMARY_ADMIN_EMAIL);
  } catch (e) {
    console.error(LOG_PREFIX + ' ' + e.message + ' — existing DB trigger left as-is');
    return;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // يمنع سباق CREATE OR REPLACE بين instances تشتغل migrations في نفس الوقت.
    await client.query('SELECT pg_advisory_xact_lock(7340211)');
    await client.query(guardSql);
    await client.query(DROP_TRIGGER_SQL);
    await client.query(CREATE_TRIGGER_SQL);
    await client.query('COMMIT');
    console.log(LOG_PREFIX + ' ok');
  } catch (e) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {}
    console.warn(LOG_PREFIX + ' failed:', e && e.message ? e.message : e);
  } finally {
    client.release();
  }
}

/** يفعّل الـ bypass داخل transaction جارية فقط (transaction-local). */
async function enableBypassInTransaction(client) {
  await client.query('SELECT set_config($1, $2, true)', [BYPASS_SETTING, 'on']);
}

/**
 * ينفّذ fn(db) — لو صاحب التوكن هو المسؤول الرئيسي ويعدّل صفّه هو: داخل transaction
 * فيها الـ bypass. غير كده: fn(pool) عادي بدون bypass (الـ trigger يحمي).
 */
async function withPrimarySelfChange(pool, req, targetId, fn) {
  const tid = parseInt(targetId, 10);
  const self = isPrimaryViewer(req) && Number.isInteger(tid) && parseInt(req.authUser.id, 10) === tid;
  if (!self) return fn(pool);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await enableBypassInTransaction(client);
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {}
    throw e;
  } finally {
    client.release();
  }
}

// ——— 2) hiding ———

const INFO_TTL_MS = 60 * 1000;
const INFO_MISS_TTL_MS = 5 * 1000;

/** كاش لبيانات المسؤول الرئيسي (id, name). */
function createPrimaryInfoCache(pool, opts = {}) {
  const now = opts.now || (() => Date.now());
  let cached = null;
  let at = 0;
  let ttl = INFO_TTL_MS;
  return {
    async get() {
      if (cached && now() - at < ttl) return cached;
      try {
        const r = await pool.query(
          'SELECT id, name FROM users WHERE lower(trim(email)) = $1 ORDER BY id ASC LIMIT 1',
          [PRIMARY_ADMIN_EMAIL],
        );
        const row = r.rows[0];
        cached = row
          ? { id: parseInt(row.id, 10), name: String(row.name || '').trim(), email: PRIMARY_ADMIN_EMAIL }
          : { id: null, name: '', email: PRIMARY_ADMIN_EMAIL };
        ttl = row ? INFO_TTL_MS : INFO_MISS_TTL_MS;
      } catch (e) {
        console.warn(LOG_PREFIX + ' info lookup failed:', e && e.message ? e.message : e);
        // نكمل بالبريد فقط (الـ id والاسم من آخر كاش لو موجود).
        cached = cached || { id: null, name: '', email: PRIMARY_ADMIN_EMAIL };
        ttl = INFO_MISS_TTL_MS;
      }
      at = now();
      return cached;
    },
    invalidate() {
      cached = null;
    },
  };
}

// مفاتيح اسم/معرّف المستخدم: نقارن "البادئة" (created_by_user_name ↔ created_by_user_id، actorName ↔ actorUserId …).
const NAME_KEY_RE = /^(.*?)_?(?:user_?)?(?:name)$/i;
const ID_KEY_RE = /^(.*?)_?(?:user_?)?(?:id)$/i;
const NAMEISH_RE = /(user_?name|actor_?name|assignee_?name|uploader_?name|owner_?name|engineer_?name|creator_?name|submitter_?name|sender_?name|by_?name|recipient_?name)$/i;
// مفتاح معرّف (…_id / …Id) وبادئته تدل على مستخدم (لا project_id ولا contractor_id).
const USER_ID_KEY_RE = /(?:_id|[a-z]Id)$/;
const USERISH_WORDS = 'user|actor|assignee|created_?by|updated_?by|confirmed_?by|added_?by|responded_?by|paid_?by|uploaded_?by|engineer|owner|uploader|submitter|creator|recipient|supervisor|manager|requester';
const USERISH_SNAKE_RE = new RegExp('(?:^|_)(?:' + USERISH_WORDS + ')', 'i');
// camelCase: يلزم حرف كبير بعد حرف صغير (…ContractorId لا يطابق Actor).
const USERISH_CAMEL_RE = /[a-z](?:User|Actor|Assignee|CreatedBy|UpdatedBy|ConfirmedBy|AddedBy|RespondedBy|PaidBy|UploadedBy|Engineer|Owner|Uploader|Submitter|Creator|Recipient|Supervisor|Manager|Requester)/;
function isUserishKey(k) {
  return USERISH_SNAKE_RE.test(k) || USERISH_CAMEL_RE.test(k);
}
const TEXT_KEYS = new Set(['title', 'body', 'message']);
const USER_ENTRY_KEYS = new Set([
  'id', 'name', 'email', 'role', 'userid', 'user_id', 'username', 'user_name',
  'useremail', 'user_email', 'displayname', 'display_name', 'label', 'phone',
]);

function prefixOf(key, re) {
  const m = re.exec(key);
  if (!m) return null;
  return m[1].replace(/_/g, '').toLowerCase();
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function makeNameReplacer(name) {
  const n = String(name || '').trim();
  if (n.length < 3) return null;
  const re = new RegExp('(?<![\\p{L}\\p{N}])' + escapeRe(n) + '(?![\\p{L}\\p{N}])', 'giu');
  return { re, multiWord: /\s/.test(n) && n.length >= 6 };
}

function isUserEntryOfPrimary(o, info) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
  const keys = Object.keys(o);
  let hit = false;
  for (const k of keys) {
    if (!USER_ENTRY_KEYS.has(k.toLowerCase())) return false;
    if (/email$/i.test(k) && isPrimaryEmail(o[k])) hit = true;
  }
  return hit;
}

/**
 * يُرجع نسخة منظّفة من البيانات لعارض ليس هو المسؤول الرئيسي. لا يعدّل المُدخل.
 * info = { id, name } للمسؤول الرئيسي.
 */
function sanitizeForViewer(data, info) {
  const pid = info && Number.isInteger(info.id) ? info.id : null;
  const nameRep = makeNameReplacer(info && info.name);
  const pname = info && info.name ? String(info.name).trim().toLowerCase() : '';

  function cleanText(s, force) {
    if (!nameRep || typeof s !== 'string' || s.length > 5000) return s;
    if (!force && !nameRep.multiWord) return s;
    nameRep.re.lastIndex = 0;
    return s.replace(nameRep.re, HIDDEN_LABEL);
  }

  function walk(v, depth) {
    if (v == null || typeof v !== 'object' || depth > 14) return v;
    if (Array.isArray(v)) {
      const out = [];
      for (const el of v) {
        if (isUserEntryOfPrimary(el, info)) continue;
        out.push(walk(el, depth + 1));
      }
      return out;
    }
    if (v instanceof Date || Buffer.isBuffer(v)) return v;
    const keys = Object.keys(v);
    // أي مفتاح معرّف مستخدم يشير للمسؤول الرئيسي؟ نسجّل بادئته (created_by_user_id → createdby).
    const hitPrefixes = new Set();
    let emailHit = false;
    for (const k of keys) {
      const val = v[k];
      if (/email/i.test(k) && typeof val === 'string' && isPrimaryEmail(val)) emailHit = true;
      if (pid != null && USER_ID_KEY_RE.test(k) && isUserishKey(k)) {
        const n = typeof val === 'number' ? val : typeof val === 'string' && /^\d+$/.test(val) ? parseInt(val, 10) : NaN;
        if (n === pid) hitPrefixes.add(prefixOf(k, ID_KEY_RE));
      }
    }
    if (emailHit) hitPrefixes.add('');
    const referencesPrimary = hitPrefixes.size > 0;
    const out = {};
    for (const k of keys) {
      let val = v[k];
      if (typeof val === 'string') {
        if (/email/i.test(k) && isPrimaryEmail(val)) {
          val = '';
        } else if (NAME_KEY_RE.test(k) && hitPrefixes.has(prefixOf(k, NAME_KEY_RE)) && (k.toLowerCase() !== 'name' || emailHit || 'role' in v)) {
          val = HIDDEN_LABEL;
        } else if (pname && NAMEISH_RE.test(k) && val.trim().toLowerCase() === pname) {
          val = HIDDEN_LABEL;
        } else if (TEXT_KEYS.has(k)) {
          val = cleanText(val, referencesPrimary);
        }
        out[k] = val;
      } else {
        out[k] = walk(val, depth + 1);
      }
    }
    return out;
  }

  return walk(data, 0);
}

/** Middleware: ينظّف res.json لأي طالب ليس المسؤول الرئيسي ويضبط req.hiddenPrimaryUserId. */
function createHidingMiddleware(cache) {
  return async function primaryAdminHiding(req, res, next) {
    if (isPrimaryViewer(req)) return next();
    // تسجيل الدخول: الرد يخص من يسجّل دخوله نفسه (لا توكن بعد) — لا ننظّفه.
    const p0 = String(req.path || '');
    if (p0 === '/auth/login') return next();
    // health checks لا تلمس القاعدة (توفير Neon).
    if (p0 === '/' || p0 === '/healthz') return next();
    let info;
    try {
      info = await cache.get();
    } catch (_) {
      return next();
    }
    req.hiddenPrimaryUserId = info.id;
    const orig = res.json.bind(res);
    res.json = (body) => {
      let out = body;
      try {
        out = sanitizeForViewer(body, info);
      } catch (e) {
        console.warn(LOG_PREFIX + ' sanitize failed:', e && e.message ? e.message : e);
      }
      return orig(out);
    };
    next();
  };
}

// مسارات تحمل id مستخدم في الـ path: لو id هو المسؤول الرئيسي والطالب غيره → 404.
const PRIMARY_ID_PATH_RES = [
  /^\/users\/(\d+)(?:\/|$)/,
  /^\/attendance\/by-user\/(\d+)\/?$/,
  /^\/engineer-balance\/(\d+)\/?$/,
];

function createNotFoundGuard() {
  return function primaryAdminNotFoundGuard(req, res, next) {
    if (isPrimaryViewer(req) || req.hiddenPrimaryUserId == null) return next();
    const p = String(req.path || '');
    for (const re of PRIMARY_ID_PATH_RES) {
      const m = re.exec(p);
      if (m && parseInt(m[1], 10) === req.hiddenPrimaryUserId) {
        return res.status(404).json({ error: 'not found' });
      }
    }
    next();
  };
}

module.exports = {
  PRIMARY_ADMIN_EMAIL,
  HIDDEN_LABEL,
  BYPASS_SETTING,
  guardFunctionSql,
  DROP_TRIGGER_SQL,
  CREATE_TRIGGER_SQL,
  isPrimaryEmail,
  isPrimaryViewer,
  ensurePrimaryAdminLock,
  enableBypassInTransaction,
  withPrimarySelfChange,
  createPrimaryInfoCache,
  sanitizeForViewer,
  createHidingMiddleware,
  createNotFoundGuard,
};
