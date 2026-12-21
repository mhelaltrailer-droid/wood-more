const crypto = require('crypto');
const { formatArDateTimeEgypt } = require('./egypt_local_time');
const { createIpLimiter, clientIp } = require('./passwords');
const {
  isR2Configured,
  stripBase64Payload,
  r2PutObject,
  r2GetObjectBuffer,
  r2DeleteObject,
} = require('./lib/r2');

const IO_PRIMARY_ADMIN_EMAIL = require('./primary_admin').PRIMARY_ADMIN_EMAIL;
/** منشئو Invoices (Owner) — بالبريد كما في قاعدة البيانات. */
const IO_CREATOR_EMAILS = new Set([
  'ah-amin',
  'qs-user',
  'ali',
]);
/** حد مؤقت حتى Object Storage للمرفقات الكبيرة. */
const IO_MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const IO_MAX_ATTACHMENTS = 4;
const IO_STORAGE_DB = 'db';
const IO_STORAGE_R2 = 'r2';

const IO_STATUS = {
  PENDING_QS: 'pending_qs',
  PENDING_TO: 'pending_technical_office',
  PENDING_PM: 'pending_projects_manager',
  PENDING_FINANCE: 'pending_finance',
  PENDING_OM: 'pending_operation_manager',
  RETURNED_CREATOR: 'returned_to_creator',
  APPROVED: 'approved',
};

/** ترتيب الاعتماد بعد Ah-amin: QS → المكتب الفني → Finance → Projects Manager → Operation Manager. */
const IO_FLOW = [
  { status: IO_STATUS.PENDING_QS, role: 'qs' },
  { status: IO_STATUS.PENDING_TO, role: 'technical_office' },
  { status: IO_STATUS.PENDING_FINANCE, role: 'finance' },
  { status: IO_STATUS.PENDING_PM, role: 'projects_manager' },
  { status: IO_STATUS.PENDING_OM, role: 'operation_manager' },
];

const ioFormatArDateTime = formatArDateTimeEgypt;

async function ensureInvoicesOwnerTables(pool) {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS invoices_owner (
        id SERIAL PRIMARY KEY,
        project_id INTEGER REFERENCES projects(id),
        project_name TEXT NOT NULL DEFAULT '',
        notes TEXT,
        status TEXT NOT NULL DEFAULT 'pending_qs',
        created_by_user_id INTEGER NOT NULL REFERENCES users(id),
        created_by_user_name TEXT NOT NULL DEFAULT '',
        current_assignee_user_id INTEGER REFERENCES users(id),
        current_assignee_user_name TEXT,
        return_reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        approved_at TEXT
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS invoices_owner_attachments (
        id SERIAL PRIMARY KEY,
        invoice_id INTEGER NOT NULL REFERENCES invoices_owner(id) ON DELETE CASCADE,
        file_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        data_base64 TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        created_at TEXT NOT NULL
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS invoices_owner_actions (
        id SERIAL PRIMARY KEY,
        invoice_id INTEGER NOT NULL REFERENCES invoices_owner(id) ON DELETE CASCADE,
        actor_user_id INTEGER NOT NULL REFERENCES users(id),
        actor_user_name TEXT NOT NULL,
        action TEXT NOT NULL,
        comment TEXT,
        created_at TEXT NOT NULL
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS invoices_owner_notifications (
        id SERIAL PRIMARY KEY,
        recipient_user_id INTEGER NOT NULL REFERENCES users(id),
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        invoice_id INTEGER REFERENCES invoices_owner(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        is_read BOOLEAN NOT NULL DEFAULT FALSE,
        read_at TEXT
      )
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_invoices_owner_status_assignee
      ON invoices_owner (status, current_assignee_user_id)
    `).catch(() => {});
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_invoices_owner_creator_status
      ON invoices_owner (created_by_user_id, status)
    `).catch(() => {});
    try {
      await pool.query(
        `ALTER TABLE invoices_owner
         ADD COLUMN IF NOT EXISTS om_checklist_json TEXT`,
      );
      await pool.query(
        `ALTER TABLE invoices_owner
         ADD COLUMN IF NOT EXISTS extract_number TEXT`,
      );
      await pool.query(
        `ALTER TABLE invoices_owner
         ADD COLUMN IF NOT EXISTS extract_number_locked BOOLEAN NOT NULL DEFAULT FALSE`,
      );
      await pool.query(
        `ALTER TABLE invoices_owner
         ADD COLUMN IF NOT EXISTS sent_to_client BOOLEAN NOT NULL DEFAULT FALSE`,
      );
      await pool.query(
        `ALTER TABLE invoices_owner
         ADD COLUMN IF NOT EXISTS client_replied BOOLEAN NOT NULL DEFAULT FALSE`,
      );
      await pool.query(
        `ALTER TABLE invoices_owner
         ADD COLUMN IF NOT EXISTS collected BOOLEAN NOT NULL DEFAULT FALSE`,
      );
      await pool.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_owner_extract_number
         ON invoices_owner (extract_number)
         WHERE extract_number IS NOT NULL AND extract_number <> ''`,
      );
      await pool.query(
        `ALTER TABLE invoices_owner
         ADD COLUMN IF NOT EXISTS verify_token TEXT`,
      );
      await pool.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_owner_verify_token
         ON invoices_owner (verify_token)
         WHERE verify_token IS NOT NULL`,
      );
    } catch (e) {
      console.warn('ensureInvoicesOwnerTables om_checklist_json:', e.message);
    }
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS invoices_owner_monthly_checklist_projects (
          id SERIAL PRIMARY KEY,
          project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
          project_name TEXT NOT NULL DEFAULT '',
          is_other_project BOOLEAN NOT NULL DEFAULT FALSE,
          added_by_user_id INTEGER REFERENCES users(id),
          created_at TEXT NOT NULL
        )
      `);
      await pool.query(`
        ALTER TABLE invoices_owner_monthly_checklist_projects
          ALTER COLUMN project_id DROP NOT NULL
      `).catch(() => {});
      await pool.query(`
        ALTER TABLE invoices_owner_monthly_checklist_projects
          ADD COLUMN IF NOT EXISTS is_other_project BOOLEAN NOT NULL DEFAULT FALSE
      `);
      await pool.query(`
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = 'invoices_owner_monthly_checklist_projects_project_id_key'
          ) THEN
            ALTER TABLE invoices_owner_monthly_checklist_projects
              DROP CONSTRAINT invoices_owner_monthly_checklist_projects_project_id_key;
          END IF;
        END $$;
      `).catch(() => {});
      await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_io_mcp_project_id
        ON invoices_owner_monthly_checklist_projects (project_id)
        WHERE project_id IS NOT NULL
      `);
      await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_io_mcp_other_name
        ON invoices_owner_monthly_checklist_projects (lower(trim(project_name)))
        WHERE project_id IS NULL AND is_other_project = TRUE
      `);
    } catch (e) {
      console.warn(
        'ensureInvoicesOwnerTables monthly_checklist_projects:',
        e.message,
      );
    }
    try {
      await pool.query(`
        ALTER TABLE invoices_owner_attachments
          ADD COLUMN IF NOT EXISTS storage_backend TEXT NOT NULL DEFAULT 'db'
      `);
      await pool.query(`
        ALTER TABLE invoices_owner_attachments
          ADD COLUMN IF NOT EXISTS storage_key TEXT
      `);
      await pool.query(`
        ALTER TABLE invoices_owner_attachments
          ALTER COLUMN data_base64 DROP NOT NULL
      `);
    } catch (e) {
      console.warn('ensureInvoicesOwnerTables attachment storage cols:', e.message);
    }
    await ioBackfillManualProjectLinks(pool);
    await ioSyncMonthlyChecklistFromCurrentMonth(pool);
    console.log('ensureInvoicesOwnerTables: ok');
  } catch (e) {
    console.warn('ensureInvoicesOwnerTables:', e.message);
  }
}

/**
 * يربط مستخلصات «مشروع آخر» بمشروع الكتالوج عند تطابق أسماء معروفة.
 * آمن للتكرار (لا يغيّر إلا إذا project_id فارغ).
 */
async function ioBackfillManualProjectLinks(pool) {
  const mappings = [
    {
      catalogName: '(197) Mivida Gardens - inovvo',
      aliases: [
        '197- Mivida Gardens - inovvo',
        'Mivida Gardens - inovvo - 197',
      ],
    },
  ];
  try {
    for (const m of mappings) {
      const pr = await pool.query(
        `SELECT id, name FROM projects
         WHERE lower(trim(name)) = lower(trim($1))
         ORDER BY id ASC
         LIMIT 1`,
        [m.catalogName],
      );
      if (pr.rows.length === 0) continue;
      const projectId = parseInt(pr.rows[0].id, 10);
      const projectName = String(pr.rows[0].name || m.catalogName);
      const now = new Date().toISOString();
      const upd = await pool.query(
        `UPDATE invoices_owner
         SET project_id = $1, project_name = $2, updated_at = $3
         WHERE project_id IS NULL
           AND lower(trim(project_name)) = ANY($4::text[])
         RETURNING id`,
        [
          projectId,
          projectName,
          now,
          m.aliases.map((a) => a.trim().toLowerCase()),
        ],
      );
      if (upd.rows.length > 0) {
        console.log(
          'ioBackfillManualProjectLinks:',
          m.catalogName,
          '->',
          upd.rows.map((r) => r.id).join(','),
        );
      }
    }
  } catch (e) {
    console.warn('ioBackfillManualProjectLinks:', e.message);
  }
}

async function ioUpsertMonthlyChecklistEntry(
  pool,
  { projectId = null, projectName = '', userId = null, isOther = false },
) {
  const name = String(projectName || '').trim();
  if (!name && (projectId == null || Number.isNaN(projectId))) return null;
  const now = new Date().toISOString();

  if (projectId != null && !Number.isNaN(projectId) && !isOther) {
    const existing = await pool.query(
      `SELECT id FROM invoices_owner_monthly_checklist_projects
       WHERE project_id = $1
       LIMIT 1`,
      [projectId],
    );
    if (existing.rows.length > 0) {
      if (name) {
        await pool.query(
          `UPDATE invoices_owner_monthly_checklist_projects
           SET project_name = $1
           WHERE project_id = $2`,
          [name, projectId],
        );
      }
      return parseInt(existing.rows[0].id, 10);
    }
    const ins = await pool.query(
      `INSERT INTO invoices_owner_monthly_checklist_projects (
         project_id, project_name, is_other_project, added_by_user_id, created_at
       ) VALUES ($1, $2, FALSE, $3, $4)
       RETURNING id`,
      [projectId, name, userId, now],
    );
    return parseInt(ins.rows[0].id, 10);
  }

  if (!name) return null;
  const existingOther = await pool.query(
    `SELECT id FROM invoices_owner_monthly_checklist_projects
     WHERE project_id IS NULL
       AND is_other_project = TRUE
       AND lower(trim(project_name)) = lower(trim($1))
     LIMIT 1`,
    [name],
  );
  if (existingOther.rows.length > 0) {
    return parseInt(existingOther.rows[0].id, 10);
  }
  const insOther = await pool.query(
    `INSERT INTO invoices_owner_monthly_checklist_projects (
       project_id, project_name, is_other_project, added_by_user_id, created_at
     ) VALUES (NULL, $1, TRUE, $2, $3)
     RETURNING id`,
    [name, userId, now],
  );
  return parseInt(insOther.rows[0].id, 10);
}

async function ioSyncMonthlyChecklistForMonth(pool, bounds) {
  try {
    const inv = await pool.query(
      `SELECT DISTINCT ON (
          CASE
            WHEN project_id IS NOT NULL THEN 'id:' || project_id::text
            ELSE 'name:' || lower(trim(project_name))
          END
        )
        project_id, project_name, created_by_user_id
       FROM invoices_owner
       WHERE created_at >= $1
         AND created_at < $2
         AND trim(COALESCE(project_name, '')) <> ''
       ORDER BY
         CASE
           WHEN project_id IS NOT NULL THEN 'id:' || project_id::text
           ELSE 'name:' || lower(trim(project_name))
         END,
         id DESC`,
      [bounds.startIso, bounds.endIso],
    );
    for (const row of inv.rows) {
      const projectId =
        row.project_id != null ? parseInt(row.project_id, 10) : null;
      await ioUpsertMonthlyChecklistEntry(pool, {
        projectId: Number.isNaN(projectId) ? null : projectId,
        projectName: row.project_name || '',
        userId:
          row.created_by_user_id != null
            ? parseInt(row.created_by_user_id, 10)
            : null,
        isOther: projectId == null || Number.isNaN(projectId),
      });
    }
  } catch (e) {
    console.warn('ioSyncMonthlyChecklistForMonth:', e.message);
  }
}

async function ioSyncMonthlyChecklistFromCurrentMonth(pool) {
  await ioSyncMonthlyChecklistForMonth(
    pool,
    ioCurrentCalendarMonthBoundsEgypt(),
  );
}

async function ioRemoveChecklistIfNoCurrentMonthInvoice(pool, invoiceRow) {
  try {
    const bounds = ioCurrentCalendarMonthBoundsEgypt();
    const projectId =
      invoiceRow.project_id != null
        ? parseInt(invoiceRow.project_id, 10)
        : null;
    const projectName = String(invoiceRow.project_name || '').trim();
    const excludeId = parseInt(invoiceRow.id, 10);

    let remaining;
    if (projectId != null && !Number.isNaN(projectId)) {
      remaining = await pool.query(
        `SELECT id FROM invoices_owner
         WHERE project_id = $1
           AND id <> $2
           AND created_at >= $3
           AND created_at < $4
         LIMIT 1`,
        [projectId, excludeId, bounds.startIso, bounds.endIso],
      );
      if (remaining.rows.length > 0) return;
      await pool.query(
        `DELETE FROM invoices_owner_monthly_checklist_projects
         WHERE project_id = $1`,
        [projectId],
      );
      return;
    }

    if (!projectName) return;
    remaining = await pool.query(
      `SELECT id FROM invoices_owner
       WHERE project_id IS NULL
         AND lower(trim(project_name)) = lower(trim($1))
         AND id <> $2
         AND created_at >= $3
         AND created_at < $4
       LIMIT 1`,
      [projectName, excludeId, bounds.startIso, bounds.endIso],
    );
    if (remaining.rows.length > 0) return;
    await pool.query(
      `DELETE FROM invoices_owner_monthly_checklist_projects
       WHERE project_id IS NULL
         AND is_other_project = TRUE
         AND lower(trim(project_name)) = lower(trim($1))`,
      [projectName],
    );
  } catch (e) {
    console.warn('ioRemoveChecklistIfNoCurrentMonthInvoice:', e.message);
  }
}

async function ioEnsureOmChecklistColumn(pool) {
  await pool.query(
    `ALTER TABLE invoices_owner
     ADD COLUMN IF NOT EXISTS om_checklist_json TEXT`,
  );
}

const IO_OM_CHECKLIST_KEYS = [
  'prepare_progress',
  'review_progress',
  'prepare_invoice_ir_mir_ms',
  'review_invoice_execution',
  'finance_review',
  'final_approval',
];
const IO_OM_CHECKLIST_NOTE_MAX = 200;

function ioParseOmChecklistChecked(v) {
  return v === true || v === 1 || v === '1' || v === 'true';
}

function ioNormalizeOmChecklistNote(raw) {
  const note = String(raw ?? '').trim();
  if (note.length <= IO_OM_CHECKLIST_NOTE_MAX) return note;
  return note.slice(0, IO_OM_CHECKLIST_NOTE_MAX);
}

function ioNormalizeOmChecklist(raw) {
  const src =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? raw
      : {};
  const out = {};
  for (const key of IO_OM_CHECKLIST_KEYS) {
    const v = src[key];
    let checked = false;
    let note = '';
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      checked = ioParseOmChecklistChecked(v.checked ?? v.value);
      note = ioNormalizeOmChecklistNote(v.note ?? v.notes);
    } else {
      checked = ioParseOmChecklistChecked(v);
    }
    out[key] = { checked, note };
  }
  return out;
}

function ioParseOmChecklistJson(raw) {
  if (raw == null || raw === '') return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return ioNormalizeOmChecklist(raw);
  }
  try {
    const parsed = JSON.parse(String(raw));
    return ioNormalizeOmChecklist(parsed);
  } catch (_) {
    return {};
  }
}

function ioNormEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function ioIsCreatorEmail(email) {
  return IO_CREATOR_EMAILS.has(ioNormEmail(email));
}

function ioIsCreatorUser(user) {
  return !!user && ioIsCreatorEmail(user.email);
}

function ioIsAhAminCreator(user) {
  return !!user && ioNormEmail(user.email) === 'ah-amin';
}

/** أدوار خطوات الاعتماد (غير المنشئ Ah.Amin). */
function ioIsInvoicesOwnerFlowApprover(user) {
  if (!user) return false;
  const role = String(user.role || '').trim();
  return (
    role === 'qs' ||
    role === 'technical_office' ||
    role === 'projects_manager' ||
    role === 'finance' ||
    role === 'operation_manager'
  );
}

/** بعد الإنشاء/إعادة الإرسال: تخطي خطوة المنشئ والذهاب للتالي. */
async function ioResolveInitialStepAfterCreatorSubmit(pool, actor) {
  const email = ioNormEmail(actor.email);
  let status;
  if (email === 'ah-amin') {
    status = IO_STATUS.PENDING_QS;
  } else if (email === 'qs-user' || email === 'ali') {
    status = IO_STATUS.PENDING_TO;
  } else {
    return { error: 'forbidden' };
  }
  const assignee = await ioResolveAssigneeForStatus(pool, status, {
    created_by_user_id: actor.id,
  });
  if (!assignee || assignee.id == null) {
    return { error: 'assignee_not_configured' };
  }
  return {
    status,
    assigneeId: parseInt(assignee.id, 10),
    assigneeName: assignee.name || '',
  };
}

/** Ah.Amin يرى طلباته فقط؛ غيره يرى حسب صلاحياته. */
function ioCanViewInvoice(user, row) {
  if (!user || !row) return false;
  if (ioIsPrimaryAdmin(user)) return true;
  if (ioIsAhAminCreator(user)) {
    return parseInt(row.created_by_user_id, 10) === parseInt(user.id, 10);
  }
  return ioCanAccessModule(user);
}

function ioIsPrimaryAdmin(user) {
  if (!user) return false;
  if (user._viewAsActive) return false;
  return String(user.email || '').trim().toLowerCase() === IO_PRIMARY_ADMIN_EMAIL;
}

async function ioPrimaryAdminUserId(pool) {
  const r = await pool.query(
    `SELECT id FROM users WHERE lower(trim(email)) = $1 ORDER BY id ASC LIMIT 1`,
    [IO_PRIMARY_ADMIN_EMAIL],
  );
  return r.rows[0] ? parseInt(r.rows[0].id, 10) : null;
}

function ioActionVisibleOnInvoicePath(row, primaryAdminUserId) {
  if (String(row.action || '') === 'update_om_checklist') return false;
  if (
    primaryAdminUserId != null &&
    parseInt(row.actor_user_id, 10) === primaryAdminUserId
  ) {
    return false;
  }
  return true;
}

function ioIsOperationManager(user) {
  if (!user) return false;
  return String(user.role || '').trim() === 'operation_manager';
}

/** Monthly Checklist: مدير العمليات + المسؤول الأساسي. */
function ioCanManageMonthlyChecklist(user) {
  if (!user) return false;
  return ioIsPrimaryAdmin(user) || ioIsOperationManager(user);
}

/** حدود شهر ميلادي بتوقيت مصر (ISO UTC). */
function ioCalendarMonthBoundsEgypt(year, month) {
  const { EGYPT_UTC_OFFSET_MS } = require('./egypt_local_time');
  const y = parseInt(String(year), 10);
  const m = parseInt(String(month), 10);
  if (Number.isNaN(y) || Number.isNaN(m) || m < 1 || m > 12) {
    return null;
  }
  const startUtcMs = Date.UTC(y, m - 1, 1, 0, 0, 0, 0) - EGYPT_UTC_OFFSET_MS;
  const endUtcMs = Date.UTC(y, m, 1, 0, 0, 0, 0) - EGYPT_UTC_OFFSET_MS;
  return {
    year: y,
    month: m,
    startIso: new Date(startUtcMs).toISOString(),
    endIso: new Date(endUtcMs).toISOString(),
  };
}

/** حدود الشهر الميلادي الحالي بتوقيت مصر (ISO UTC). */
function ioCurrentCalendarMonthBoundsEgypt() {
  const { toEgyptWallClock } = require('./egypt_local_time');
  const wall = toEgyptWallClock(new Date().toISOString());
  if (!wall) {
    const now = new Date();
    return ioCalendarMonthBoundsEgypt(
      now.getUTCFullYear(),
      now.getUTCMonth() + 1,
    );
  }
  return ioCalendarMonthBoundsEgypt(wall.year, wall.month);
}

function ioParseMonthQuery(query) {
  const current = ioCurrentCalendarMonthBoundsEgypt();
  const yearRaw = query.year != null ? parseInt(String(query.year), 10) : NaN;
  const monthRaw =
    query.month != null ? parseInt(String(query.month), 10) : NaN;
  if (!Number.isNaN(yearRaw) && !Number.isNaN(monthRaw)) {
    const bounds = ioCalendarMonthBoundsEgypt(yearRaw, monthRaw);
    if (bounds) return bounds;
  }
  return current;
}

/** المزامنة التلقائية للقائمة تخص الشهر الحالي فقط، حتى لا يعيد الشهور السابقة إضافة مشروع اتحذف من القائمة. */
function ioIsCurrentCalendarMonth(bounds) {
  const current = ioCurrentCalendarMonthBoundsEgypt();
  return bounds.year === current.year && bounds.month === current.month;
}

/**
 * لو المشروع له أكتر من مستخلص في نفس الشهر، بطاقة القائمة تعرض المعتمد
 * صاحب رقم المستخلص (مثل final 04) مش أحدث مستخلص لسه من غير رقم.
 * المستخلصات الأخرى تفضل في الفواتير ولا تُحذف.
 */
function ioMonthlyChecklistInvoiceRank(row) {
  const approved = String(row.status || '') === IO_STATUS.APPROVED ? 1 : 0;
  const numbered = String(row.extract_number || '').trim() !== '' ? 1 : 0;
  const createdMs = row.created_at ? new Date(row.created_at).getTime() : 0;
  const id = parseInt(row.id, 10);
  return [approved, numbered, Number.isNaN(createdMs) ? 0 : createdMs, Number.isNaN(id) ? 0 : id];
}

function ioPickMonthlyChecklistInvoice(rows) {
  let best = null;
  let bestRank = null;
  for (const row of rows || []) {
    const rank = ioMonthlyChecklistInvoiceRank(row);
    if (!best) {
      best = row;
      bestRank = rank;
      continue;
    }
    for (let i = 0; i < rank.length; i += 1) {
      if (rank[i] === bestRank[i]) continue;
      if (rank[i] > bestRank[i]) {
        best = row;
        bestRank = rank;
      }
      break;
    }
  }
  return best;
}

function ioIndexChecklistInvoices(rows, keyFn) {
  const grouped = new Map();
  for (const row of rows || []) {
    const key = keyFn(row);
    if (key == null || key === '') continue;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(row);
  }
  const picked = new Map();
  for (const [key, group] of grouped) {
    const invoice = ioPickMonthlyChecklistInvoice(group);
    if (invoice) picked.set(key, invoice);
  }
  return picked;
}

/** تلوين اكتمال المراحل يبدأ من نوفمبر 2026 فقط وللأشهر المنتهية. */
function ioMonthCompletionColoring(bounds) {
  const current = ioCurrentCalendarMonthBoundsEgypt();
  const selectedKey = bounds.year * 100 + bounds.month;
  const currentKey = current.year * 100 + current.month;
  const featureStartKey = 2026 * 100 + 11;
  const monthEnded = selectedKey < currentKey;
  const applies = monthEnded && selectedKey >= featureStartKey;
  return {
    month_ended: monthEnded,
    completion_coloring_applies: applies,
  };
}

function ioAsBool(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

/** Generate a random 32-character verification token (URL-safe). */
function ioGenerateVerifyToken() {
  return crypto.randomBytes(24).toString('base64url');
}

/** Per-IP limits for unauthenticated QR verify endpoints. */
const ioPublicVerifyLimiter = createIpLimiter({
  max: 60,
  windowMs: 5 * 60 * 1000,
});
const ioPublicAttachmentLimiter = createIpLimiter({
  max: 30,
  windowMs: 5 * 60 * 1000,
});

/**
 * Public QR tokens are URL-safe base64url (currently 32 chars from 24 bytes).
 * Reject empty / clearly malformed values before hitting the DB.
 */
function ioIsWellFormedVerifyToken(token) {
  const t = String(token || '').trim();
  if (!t) return false;
  if (t.length < 16 || t.length > 128) return false;
  return /^[A-Za-z0-9_-]+$/.test(t);
}

/** path_actions for public visitors: no comments/notes. */
function ioPublicPathAction(a) {
  return {
    id: parseInt(a.id, 10),
    actor_user_id: parseInt(a.actor_user_id, 10),
    actor_user_name: a.actor_user_name,
    action: a.action,
    created_at: a.created_at,
  };
}

/** Attachment metadata only (no base64) — used after final approval. */
function ioPublicAttachmentMeta(a) {
  return {
    id: parseInt(a.id, 10),
    file_name: a.file_name,
    mime_type: a.mime_type,
    created_at: a.created_at,
  };
}

/** Ensure invoice has a verify_token; create if missing (lazy backfill). */
async function ioEnsureVerifyToken(pool, invoiceId) {
  const r = await pool.query(
    `SELECT verify_token FROM invoices_owner WHERE id = $1`,
    [invoiceId],
  );
  if (r.rows.length === 0) return null;
  const existing = r.rows[0].verify_token;
  if (existing && existing.trim() !== '') return existing;
  const token = ioGenerateVerifyToken();
  await pool.query(
    `UPDATE invoices_owner SET verify_token = $1 WHERE id = $2`,
    [token, invoiceId],
  );
  return token;
}

/** سجل التداول: المسؤول الأساسي + مدير العمليات + المكتب الفني. */
function ioCanViewActivityLog(user) {
  if (!user) return false;
  if (ioIsPrimaryAdmin(user) || ioIsOperationManager(user)) return true;
  return String(user.role || '').trim() === 'technical_office';
}

function ioCanAccessModule(user) {
  if (!user) return false;
  if (ioIsCreatorUser(user) || ioIsPrimaryAdmin(user)) return true;
  const role = String(user.role || '').trim();
  return (
    role === 'qs' ||
    role === 'technical_office' ||
    role === 'projects_manager' ||
    role === 'finance' ||
    role === 'operation_manager'
  );
}

function ioFlowIndexForStatus(status) {
  return IO_FLOW.findIndex((s) => s.status === status);
}

function ioRoleForStatus(status) {
  const step = IO_FLOW.find((s) => s.status === status);
  return step ? step.role : null;
}

async function ioGetUser(pool, userId, req) {
  if (req && req.authUser) userId = req.authUser.id; // هوية التوكن لها الأولوية
  const r = await pool.query('SELECT id, name, email, role FROM users WHERE id = $1', [userId]);
  const { applyViewAsToUser } = require('./view_as');
  return applyViewAsToUser(r.rows[0] || null, req);
}

async function ioGetUserByRole(pool, role) {
  const r = await pool.query(
    `SELECT id, name, email, role FROM users
     WHERE role = $1
     ORDER BY id ASC
     LIMIT 1`,
    [role],
  );
  return r.rows[0] || null;
}

async function ioResolveAssigneeForStatus(pool, status, row) {
  if (status === IO_STATUS.RETURNED_CREATOR) {
    return {
      id: parseInt(row.created_by_user_id, 10),
      name: row.created_by_user_name || '',
    };
  }
  if (status === IO_STATUS.APPROVED) {
    return { id: null, name: null };
  }
  const role = ioRoleForStatus(status);
  if (!role) return null;
  const user = await ioGetUserByRole(pool, role);
  if (!user) return null;
  return { id: parseInt(user.id, 10), name: user.name };
}

function ioChainRoleLabel(role) {
  switch (role) {
    case 'ah-amin':
      return 'Ah-amin';
    case 'qs':
      return 'QS';
    case 'technical_office':
      return 'المكتب الفني';
    case 'finance':
      return 'Finance';
    case 'projects_manager':
      return 'Projects Manager';
    case 'operation_manager':
      return 'Operation Manager';
    default:
      return role;
  }
}

function ioChainStep(role, status, user) {
  const name = user.name || '';
  return {
    role,
    status,
    userId: parseInt(user.id, 10),
    name,
    label: `${name} — ${ioChainRoleLabel(role)}`.trim(),
  };
}

async function ioLoadCirculationChain(pool) {
  const steps = [];
  const amin = await pool.query(
    `SELECT id, name FROM users WHERE LOWER(TRIM(email)) = 'ah-amin' LIMIT 1`,
  );
  if (amin.rows[0]) {
    steps.push(ioChainStep('ah-amin', IO_STATUS.RETURNED_CREATOR, amin.rows[0]));
  }
  for (const step of IO_FLOW) {
    const user = await ioGetUserByRole(pool, step.role);
    if (!user) continue;
    steps.push(ioChainStep(step.role, step.status, user));
  }
  return steps;
}

function ioParseToUserId(raw) {
  if (raw == null || raw === '') return null;
  const n = parseInt(String(raw), 10);
  return Number.isNaN(n) ? Number.NaN : n;
}

function ioStepFromUserId(chain, userId) {
  return chain.find((s) => s.userId === userId) || null;
}

function ioDefaultStepForApprove(chain, status) {
  const idx = ioFlowIndexForStatus(status);
  if (idx < 0 || idx >= IO_FLOW.length - 1) return null;
  const nextStatus = IO_FLOW[idx + 1].status;
  return chain.find((s) => s.status === nextStatus) || null;
}

function ioDefaultStepForReturn(chain, status) {
  const idx = ioFlowIndexForStatus(status);
  if (idx < 0) return null;
  if (idx === 0) return chain.find((s) => s.role === 'ah-amin') || null;
  const prevStatus = IO_FLOW[idx - 1].status;
  return chain.find((s) => s.status === prevStatus) || null;
}

function ioDefaultStepForCreator(chain, actor) {
  const email = ioNormEmail(actor && actor.email);
  if (email === 'ah-amin') return chain.find((s) => s.role === 'qs') || null;
  if (email === 'qs-user' || email === 'ali') {
    return chain.find((s) => s.role === 'technical_office') || null;
  }
  return null;
}

function ioRejectChainTarget(step, actorId, currentStatus) {
  if (!step) return 'recipient_not_in_chain';
  if (step.userId === actorId) return 'cannot_send_to_self';
  if (currentStatus && step.status === currentStatus) return 'same_step';
  return null;
}

async function ioResolveSubmitTarget(pool, actor, toUserIdRaw) {
  const chain = await ioLoadCirculationChain(pool);
  const requested = ioParseToUserId(toUserIdRaw);
  if (Number.isNaN(requested)) return { error: 'invalid_recipient' };
  let step;
  if (requested != null) {
    step = ioStepFromUserId(chain, requested);
    const err = ioRejectChainTarget(step, parseInt(actor.id, 10), null);
    if (err) return { error: err };
  } else {
    step = ioDefaultStepForCreator(chain, actor);
    if (!step) return { error: 'assignee_not_configured' };
  }
  return {
    status: step.status,
    assigneeId: step.userId,
    assigneeName: step.name,
  };
}

function ioCanActOnStatus(user, status, row) {
  if (!user || !row) return false;
  const userId = parseInt(user.id, 10);
  if (status === IO_STATUS.RETURNED_CREATOR) {
    return parseInt(row.created_by_user_id, 10) === userId && ioIsCreatorUser(user);
  }
  if (status === IO_STATUS.APPROVED) return false;
  const role = ioRoleForStatus(status);
  if (!role) return false;
  if (String(user.role || '').trim() !== role) return false;
  const assigneeId = row.current_assignee_user_id != null
    ? parseInt(row.current_assignee_user_id, 10)
    : null;
  if (assigneeId != null && assigneeId !== userId) {
    // أي مستخدم بنفس دور الخطوة يمكنه التصرف إن تطابق الدور.
  }
  return true;
}

function ioIsCurrentAssignee(user, row) {
  if (!user || !row) return false;
  const assigneeId = row.current_assignee_user_id != null
    ? parseInt(row.current_assignee_user_id, 10)
    : null;
  if (assigneeId == null || Number.isNaN(assigneeId)) return false;
  return assigneeId === parseInt(user.id, 10);
}

/** تعديل المرفقات: المسند إليه فقط قبل الاعتماد والتسليم للمرحلة التالية. */
function ioCanManageAttachmentsAsAssignee(user, row) {
  if (!user || !row) return false;
  const status = String(row.status || '').trim();
  if (status === IO_STATUS.APPROVED || status === IO_STATUS.RETURNED_CREATOR) {
    return false;
  }
  if (!ioIsCurrentAssignee(user, row)) return false;
  return ioCanActOnStatus(user, status, row);
}

/**
 * تنزيل المرفقات:
 * - قبل الاعتماد: المسند إليه فقط
 * - بعد الاعتماد النهائي: كل من يطلع على المستخلص (المتداولون)
 */
function ioCanDownloadAttachments(user, row) {
  if (!user || !row) return false;
  const status = String(row.status || '').trim();
  if (status === IO_STATUS.APPROVED) {
    return ioCanViewInvoice(user, row);
  }
  return ioCanManageAttachmentsAsAssignee(user, row);
}

function ioCanDeleteAttachment(user, row) {
  if (!user || !row) return false;
  if (ioIsPrimaryAdmin(user)) return true;
  return ioCanManageAttachmentsAsAssignee(user, row);
}

async function ioInsertAction(pool, fields) {
  const now = fields.createdAt || new Date().toISOString();
  await pool.query(
    `INSERT INTO invoices_owner_actions (
      invoice_id, actor_user_id, actor_user_name, action, comment, created_at
    ) VALUES ($1,$2,$3,$4,$5,$6)`,
    [
      fields.invoiceId,
      fields.actorUserId,
      fields.actorUserName,
      fields.action,
      fields.comment || null,
      now,
    ],
  );
}

async function ioNotifyUser(pool, runNotificationSafely, userId, fields) {
  if (userId == null || Number.isNaN(userId)) return;
  await runNotificationSafely('invoicesOwnerNotify', async () => {
    const now = new Date().toISOString();
    await pool.query(
      `INSERT INTO invoices_owner_notifications (
        recipient_user_id, title, body, invoice_id, created_at, is_read
      ) VALUES ($1,$2,$3,$4,$5,FALSE)`,
      [userId, fields.title, fields.body, fields.invoiceId ?? null, now],
    );
  });
}

function ioIsExtractLocked(row) {
  const v = row && row.extract_number_locked;
  return v === true || v === 't' || v === 'true' || v === 1 || v === '1';
}

function ioNormalizeExtractNumber(raw) {
  return String(raw ?? '').trim();
}

async function ioAssertExtractNumberAvailable(pool, value, invoiceId) {
  if (!value) return null;
  const r = await pool.query(
    `SELECT id FROM invoices_owner
     WHERE extract_number = $1 AND id <> $2
     LIMIT 1`,
    [value, invoiceId],
  );
  return r.rows.length > 0 ? 'extract_number_taken' : null;
}

/** عند مغادرة المكتب الفني: الاعتماد يطلب الرقم، والإرجاع يقبله اختيارياً ثم يُقفل. */
async function ioExtractNumberForLeave(pool, row, body, required) {
  if (String(row.status) !== IO_STATUS.PENDING_TO) {
    return {
      extractNumber: row.extract_number ? String(row.extract_number) : null,
      locked: ioIsExtractLocked(row),
      changed: false,
    };
  }
  const locked = ioIsExtractLocked(row);
  const existing = ioNormalizeExtractNumber(row.extract_number);
  if (locked) {
    if (required && !existing) return { error: 'extract_number_required' };
    return { extractNumber: existing || null, locked: true, changed: false };
  }
  const incoming = body.extractNumber ?? body.extract_number;
  const typed = incoming == null ? '' : ioNormalizeExtractNumber(incoming);
  const value = typed || existing;
  if (required && !value) return { error: 'extract_number_required' };
  if (!value) return { extractNumber: null, locked: false, changed: false };
  const taken = await ioAssertExtractNumberAvailable(pool, value, parseInt(row.id, 10));
  if (taken) return { error: taken };
  return { extractNumber: value, locked: true, changed: true };
}

function ioMapRow(row, attachments = [], actions = []) {
  return {
    id: parseInt(row.id, 10),
    project_id: row.project_id != null ? parseInt(row.project_id, 10) : null,
    project_name: row.project_name || '',
    notes: row.notes || '',
    status: row.status,
    created_by_user_id: parseInt(row.created_by_user_id, 10),
    created_by_user_name: row.created_by_user_name || '',
    current_assignee_user_id: row.current_assignee_user_id != null
      ? parseInt(row.current_assignee_user_id, 10)
      : null,
    current_assignee_user_name: row.current_assignee_user_name || null,
    return_reason: row.return_reason || null,
    extract_number: row.extract_number ? String(row.extract_number) : null,
    extract_number_locked: ioIsExtractLocked(row),
    sent_to_client: ioAsBool(row.sent_to_client),
    client_replied: ioAsBool(row.client_replied),
    collected: ioAsBool(row.collected),
    created_at: row.created_at,
    updated_at: row.updated_at,
    approved_at: row.approved_at || null,
    om_checklist: ioParseOmChecklistJson(row.om_checklist_json),
    verify_token: row.verify_token || null,
    attachments,
    actions,
  };
}

async function ioLoadDetail(pool, invoiceId, ensureToken = false) {
  const r = await pool.query('SELECT * FROM invoices_owner WHERE id = $1', [invoiceId]);
  if (r.rows.length === 0) return null;
  let row = r.rows[0];
  if (ensureToken && (!row.verify_token || row.verify_token.trim() === '')) {
    await ioEnsureVerifyToken(pool, invoiceId);
    const r2 = await pool.query('SELECT * FROM invoices_owner WHERE id = $1', [invoiceId]);
    if (r2.rows.length > 0) row = r2.rows[0];
  }
  const att = await pool.query(
    `SELECT id, file_name, mime_type, size_bytes, created_at
     FROM invoices_owner_attachments WHERE invoice_id = $1 ORDER BY id`,
    [invoiceId],
  );
  const act = await pool.query(
    `SELECT * FROM invoices_owner_actions WHERE invoice_id = $1 ORDER BY created_at ASC, id ASC`,
    [invoiceId],
  );
  const primaryAdminUserId = await ioPrimaryAdminUserId(pool);
  const pathActions = act.rows.filter((a) =>
    ioActionVisibleOnInvoicePath(a, primaryAdminUserId),
  );
  return ioMapRow(
    row,
    att.rows.map((a) => ({
      id: parseInt(a.id, 10),
      file_name: a.file_name,
      mime_type: a.mime_type,
      size_bytes: parseInt(a.size_bytes, 10),
      created_at: a.created_at,
    })),
    pathActions.map((a) => ({
      id: parseInt(a.id, 10),
      actor_user_id: parseInt(a.actor_user_id, 10),
      actor_user_name: a.actor_user_name,
      action: a.action,
      comment: a.comment,
      created_at: a.created_at,
    })),
  );
}

async function ioResolveProject(pool, body) {
  const projectIdRaw = body.projectId ?? body.project_id;
  const manualName = String(body.projectName ?? body.project_name ?? '').trim();
  const hasProjectId = projectIdRaw != null &&
    projectIdRaw !== '' &&
    projectIdRaw !== -1 &&
    projectIdRaw !== 'other';

  if (!hasProjectId) {
    if (!manualName) return { error: 'project_name_required' };
    return { project_id: null, project_name: manualName };
  }

  const projectId = parseInt(String(projectIdRaw), 10);
  if (Number.isNaN(projectId)) return { error: 'project_required' };
  const pr = await pool.query('SELECT id, name FROM projects WHERE id = $1', [projectId]);
  if (pr.rows.length === 0) return { error: 'project_not_found' };
  return {
    project_id: parseInt(pr.rows[0].id, 10),
    project_name: String(pr.rows[0].name || ''),
  };
}

function ioIsAllowedFile(mime, name) {
  const m = String(mime || '').toLowerCase();
  const n = String(name || '').toLowerCase();
  const isPdf = m === 'application/pdf' || n.endsWith('.pdf');
  const isExcel =
    m === 'application/vnd.ms-excel' ||
    m === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    m === 'application/vnd.ms-excel.sheet.macroenabled.12' ||
    n.endsWith('.xls') ||
    n.endsWith('.xlsx') ||
    n.endsWith('.xlsm');
  return isPdf || isExcel;
}

function ioValidateSingleAttachment(a) {
  const mime = String(a.mime_type ?? a.mimeType ?? '');
  const name = String(a.file_name ?? a.fileName ?? '');
  const size = parseInt(String(a.size_bytes ?? a.sizeBytes ?? '0'), 10);
  if (!ioIsAllowedFile(mime, name)) return { error: 'invalid_file_type' };
  if (size <= 0 || size > IO_MAX_ATTACHMENT_BYTES) return { error: 'file_too_large' };
  const data = String(a.data_base64 ?? a.dataBase64 ?? '').trim();
  if (!data) return { error: 'attachment_data_required' };
  return { ok: true, name, mime, size, data };
}

function ioValidateAttachments(attachments) {
  if (!Array.isArray(attachments)) return { error: 'invalid_attachments' };
  if (attachments.length === 0) return { error: 'attachments_required' };
  if (attachments.length > IO_MAX_ATTACHMENTS) return { error: 'too_many_attachments' };
  for (const a of attachments) {
    const check = ioValidateSingleAttachment(a);
    if (check.error) return check;
  }
  return { ok: true };
}

async function ioCountAttachments(pool, invoiceId) {
  const r = await pool.query(
    'SELECT COUNT(*)::int AS count FROM invoices_owner_attachments WHERE invoice_id = $1',
    [invoiceId],
  );
  return r.rows[0]?.count ?? 0;
}

function ioSafeFileSuffix(name) {
  const base = String(name || 'file').replace(/[^a-zA-Z0-9._-]+/g, '_');
  return base.slice(0, 80) || 'file';
}

function ioNewStorageKey(invoiceId, fileName) {
  return `invoices-owner/${invoiceId}/${crypto.randomUUID()}-${ioSafeFileSuffix(fileName)}`;
}

async function ioStoreAttachmentBlob({ invoiceId, name, mime, size, dataBase64 }) {
  const rawB64 = stripBase64Payload(dataBase64);
  if (isR2Configured()) {
    const key = ioNewStorageKey(invoiceId, name);
    const body = Buffer.from(rawB64, 'base64');
    await r2PutObject({ key, body, contentType: mime });
    return {
      storage_backend: IO_STORAGE_R2,
      storage_key: key,
      data_base64: null,
      size_bytes: size || body.length,
    };
  }
  return {
    storage_backend: IO_STORAGE_DB,
    storage_key: null,
    data_base64: rawB64,
    size_bytes: size,
  };
}

async function ioLoadAttachmentBase64(row) {
  const backend = String(row.storage_backend || IO_STORAGE_DB);
  if (backend === IO_STORAGE_R2 && row.storage_key) {
    const buf = await r2GetObjectBuffer(row.storage_key);
    return buf.toString('base64');
  }
  return stripBase64Payload(row.data_base64 || '');
}

async function ioInsertAttachments(pool, invoiceId, attachments, now) {
  for (const a of attachments) {
    const name = String(a.file_name ?? a.fileName ?? 'file');
    const mime = String(a.mime_type ?? a.mimeType ?? 'application/octet-stream');
    const size = parseInt(String(a.size_bytes ?? a.sizeBytes ?? '0'), 10);
    const stored = await ioStoreAttachmentBlob({
      invoiceId,
      name,
      mime,
      size,
      dataBase64: String(a.data_base64 ?? a.dataBase64 ?? ''),
    });
    await pool.query(
      `INSERT INTO invoices_owner_attachments (
        invoice_id, file_name, mime_type, data_base64, size_bytes, created_at,
        storage_backend, storage_key
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        invoiceId,
        name,
        mime,
        stored.data_base64,
        stored.size_bytes,
        now,
        stored.storage_backend,
        stored.storage_key,
      ],
    );
  }
}

async function ioDeleteAttachments(pool, invoiceId) {
  const existing = await pool.query(
    `SELECT storage_backend, storage_key FROM invoices_owner_attachments WHERE invoice_id = $1`,
    [invoiceId],
  );
  for (const row of existing.rows) {
    if (String(row.storage_backend) === IO_STORAGE_R2 && row.storage_key) {
      await r2DeleteObject(row.storage_key);
    }
  }
  await pool.query('DELETE FROM invoices_owner_attachments WHERE invoice_id = $1', [invoiceId]);
}

function ioNotificationBody(actorName, verb, projectName, whenIso) {
  const when = ioFormatArDateTime(whenIso);
  return `قام ${actorName} ب${verb} مستخلص «${projectName}» — يوم ${when}`;
}

function ioPendingStatusForRole(role) {
  const step = IO_FLOW.find((s) => s.role === role);
  return step ? step.status : null;
}

function registerInvoicesOwnerRoutes(app, pool, deps) {
  const { runNotificationSafely } = deps;

  app.get('/invoices-owner/verify/:token', async (req, res) => {
    try {
      const token = String(req.params.token || '').trim();
      const userId = parseInt(String(req.query.userId || ''), 10);
      if (!token) return res.status(400).json({ error: 'token required' });
      if (Number.isNaN(userId)) return res.status(400).json({ error: 'userId required' });
      const user = await ioGetUser(pool, userId, req);
      if (!user || !ioCanAccessModule(user)) {
        return res.status(403).json({ error: 'forbidden' });
      }
      const r = await pool.query(
        `SELECT id, project_id, project_name, extract_number, status, created_at, updated_at, approved_at
         FROM invoices_owner WHERE verify_token = $1`,
        [token],
      );
      if (r.rows.length === 0) {
        return res.status(404).json({ error: 'not found' });
      }
      const row = r.rows[0];
      const act = await pool.query(
        `SELECT * FROM invoices_owner_actions WHERE invoice_id = $1 ORDER BY created_at ASC, id ASC`,
        [row.id],
      );
      const primaryAdminUserId = await ioPrimaryAdminUserId(pool);
      const pathActions = act.rows.filter((a) =>
        ioActionVisibleOnInvoicePath(a, primaryAdminUserId),
      );
      const chain = await ioLoadCirculationChain(pool);
      let currentWaitingOn = null;
      if (String(row.status) !== IO_STATUS.APPROVED && String(row.status) !== IO_STATUS.RETURNED_CREATOR) {
        const step = chain.find((s) => s.status === row.status);
        if (step) currentWaitingOn = step.name;
      }
      const attachmentsCount = await ioCountAttachments(pool, row.id);
      res.json({
        id: parseInt(row.id, 10),
        project_id: row.project_id != null ? parseInt(row.project_id, 10) : null,
        project_name: row.project_name || '',
        attachments_count: attachmentsCount,
        extract_number: row.extract_number ? String(row.extract_number) : null,
        status: row.status,
        is_fully_approved: row.status === IO_STATUS.APPROVED,
        current_waiting_on: currentWaitingOn,
        created_at: row.created_at,
        updated_at: row.updated_at,
        approved_at: row.approved_at || null,
        path_actions: pathActions.map((a) => ({
          id: parseInt(a.id, 10),
          actor_user_id: parseInt(a.actor_user_id, 10),
          actor_user_name: a.actor_user_name,
          action: a.action,
          comment: a.comment,
          created_at: a.created_at,
        })),
      });
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  /**
   * Public QR verify (no login): visitor-safe fields only.
   * Attachments metadata is returned only when status === approved.
   */
  app.get('/invoices-owner/public-verify/:token', async (req, res) => {
    try {
      if (!ioPublicVerifyLimiter.allow(clientIp(req))) {
        return res.status(429).json({
          error: 'rate_limited',
          message: 'Too many requests. Please try again later.',
        });
      }
      const token = String(req.params.token || '').trim();
      if (!token) return res.status(400).json({ error: 'token required' });
      if (!ioIsWellFormedVerifyToken(token)) {
        return res.status(400).json({ error: 'invalid token' });
      }
      const r = await pool.query(
        `SELECT id, project_id, project_name, extract_number, status,
                created_at, approved_at
         FROM invoices_owner WHERE verify_token = $1`,
        [token],
      );
      if (r.rows.length === 0) {
        return res.status(404).json({ error: 'not found' });
      }
      const row = r.rows[0];
      const isFullyApproved = row.status === IO_STATUS.APPROVED;
      const act = await pool.query(
        `SELECT * FROM invoices_owner_actions WHERE invoice_id = $1 ORDER BY created_at ASC, id ASC`,
        [row.id],
      );
      const primaryAdminUserId = await ioPrimaryAdminUserId(pool);
      const pathActions = act.rows.filter((a) =>
        ioActionVisibleOnInvoicePath(a, primaryAdminUserId),
      );
      const chain = await ioLoadCirculationChain(pool);
      let currentWaitingOn = null;
      if (String(row.status) !== IO_STATUS.APPROVED && String(row.status) !== IO_STATUS.RETURNED_CREATOR) {
        const step = chain.find((s) => s.status === row.status);
        if (step) currentWaitingOn = step.name;
      }

      let attachments = [];
      if (isFullyApproved) {
        const att = await pool.query(
          `SELECT id, file_name, mime_type, created_at
           FROM invoices_owner_attachments WHERE invoice_id = $1 ORDER BY id`,
          [row.id],
        );
        attachments = att.rows.map(ioPublicAttachmentMeta);
      }

      res.json({
        project_id: row.project_id != null ? parseInt(row.project_id, 10) : null,
        project_name: row.project_name || '',
        extract_number: row.extract_number ? String(row.extract_number) : null,
        status: row.status,
        is_fully_approved: isFullyApproved,
        current_waiting_on: currentWaitingOn,
        created_at: row.created_at,
        approved_at: row.approved_at || null,
        path_actions: pathActions.map(ioPublicPathAction),
        attachments_available: isFullyApproved,
        attachments: isFullyApproved ? attachments : [],
      });
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  /**
   * Public attachment download keyed by verify_token.
   * Strict gate: only after final approval (status === approved).
   * Response shape matches the authenticated attachment endpoint.
   */
  app.get(
    '/invoices-owner/public-verify/:token/attachments/:attachmentId',
    async (req, res) => {
      try {
        if (!ioPublicAttachmentLimiter.allow(clientIp(req))) {
          return res.status(429).json({
            error: 'rate_limited',
            message: 'Too many requests. Please try again later.',
          });
        }
        const token = String(req.params.token || '').trim();
        const attachmentId = parseInt(String(req.params.attachmentId || ''), 10);
        if (!token) return res.status(400).json({ error: 'token required' });
        if (!ioIsWellFormedVerifyToken(token)) {
          return res.status(400).json({ error: 'invalid token' });
        }
        if (Number.isNaN(attachmentId)) {
          return res.status(400).json({ error: 'invalid' });
        }
        const rq = await pool.query(
          `SELECT id, status FROM invoices_owner WHERE verify_token = $1`,
          [token],
        );
        if (rq.rows.length === 0) {
          return res.status(404).json({ error: 'not found' });
        }
        const invoice = rq.rows[0];
        if (String(invoice.status) !== IO_STATUS.APPROVED) {
          return res.status(403).json({
            error: 'attachments_locked',
            message: 'Attachments are only available after final approval.',
          });
        }
        const r = await pool.query(
          `SELECT file_name, mime_type, data_base64, storage_backend, storage_key
           FROM invoices_owner_attachments
           WHERE id = $1 AND invoice_id = $2`,
          [attachmentId, invoice.id],
        );
        if (r.rows.length === 0) return res.status(404).json({ error: 'not found' });
        const dataBase64 = await ioLoadAttachmentBase64(r.rows[0]);
        if (!dataBase64) return res.status(404).json({ error: 'attachment_empty' });
        res.json({
          file_name: r.rows[0].file_name,
          mime_type: r.rows[0].mime_type,
          data_base64: dataBase64,
        });
      } catch (e) {
        res.status(500).json({ error: String(e.message) });
      }
    },
  );

  app.get('/invoices-owner/chain', async (req, res) => {
    try {
      const userId = parseInt(String(req.query.userId || ''), 10);
      if (Number.isNaN(userId)) return res.status(400).json({ error: 'userId required' });
      const user = await ioGetUser(pool, userId, req);
      if (!user) return res.status(404).json({ error: 'user not found' });
      if (!ioCanAccessModule(user)) return res.status(403).json({ error: 'forbidden' });
      const chain = await ioLoadCirculationChain(pool);
      const status = String(req.query.status || '').trim();
      const mode = String(req.query.mode || '').trim();
      let defaultApprove = null;
      let defaultReturn = null;
      if (mode === 'submit') {
        defaultApprove = ioDefaultStepForCreator(chain, user);
      } else if (status) {
        defaultApprove = ioDefaultStepForApprove(chain, status);
        defaultReturn = ioDefaultStepForReturn(chain, status);
      }
      res.json({
        members: chain.map((s) => ({
          user_id: s.userId,
          name: s.name,
          role: s.role,
          status: s.status,
          label: s.label,
        })),
        default_approve_user_id: defaultApprove ? defaultApprove.userId : null,
        default_return_user_id: defaultReturn ? defaultReturn.userId : null,
      });
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.get('/invoices-owner/pending-count', async (req, res) => {
    try {
      const userId = parseInt(String(req.query.userId || ''), 10);
      if (Number.isNaN(userId)) return res.status(400).json({ error: 'userId required' });
      const user = await ioGetUser(pool, userId, req);
      if (!user) return res.status(404).json({ error: 'user not found' });
      if (!ioCanAccessModule(user)) return res.json({ count: 0 });

      let count = 0;
      if (ioIsCreatorUser(user)) {
        const returned = await pool.query(
            `SELECT COUNT(*)::int AS count FROM invoices_owner
             WHERE status = $2
               AND (created_by_user_id = $1 OR current_assignee_user_id = $1)`,
            [userId, IO_STATUS.RETURNED_CREATOR],
          );
        count += returned.rows[0]?.count ?? 0;
      }
      if (ioIsPrimaryAdmin(user)) {
        return res.json({ count: 0 });
      }
      if (ioIsInvoicesOwnerFlowApprover(user)) {
        const status = ioPendingStatusForRole(String(user.role || ''));
        if (status) {
          const pending = await pool.query(
            `SELECT COUNT(*)::int AS count FROM invoices_owner WHERE status = $1`,
            [status],
          );
          count += pending.rows[0]?.count ?? 0;
        }
      }
      res.json({ count });
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.get('/invoices-owner/inbox', async (req, res) => {
    try {
      const userId = parseInt(String(req.query.userId || ''), 10);
      const tab = String(req.query.tab || 'pending').trim().toLowerCase();
      if (Number.isNaN(userId)) return res.status(400).json({ error: 'userId required' });
      const user = await ioGetUser(pool, userId, req);
      if (!user) return res.status(404).json({ error: 'user not found' });
      if (!ioCanAccessModule(user)) return res.status(403).json({ error: 'forbidden' });

      const role = String(user.role || '');
      let sql;
      let params;

      if (tab === 'pending') {
        if (ioIsAhAminCreator(user)) {
          return res.status(403).json({ error: 'forbidden' });
        }
        if (ioIsPrimaryAdmin(user)) {
          sql = `SELECT * FROM invoices_owner WHERE status <> $1`;
          params = [IO_STATUS.APPROVED];
        } else {
          const status = ioPendingStatusForRole(role);
          if (!status) return res.status(403).json({ error: 'forbidden' });
          sql = `SELECT * FROM invoices_owner WHERE status = $1`;
          params = [status];
        }
      } else if (tab === 'returned') {
        if (!ioIsCreatorUser(user)) return res.status(403).json({ error: 'forbidden' });
        sql = `SELECT * FROM invoices_owner
               WHERE status = $2
                 AND (created_by_user_id = $1 OR current_assignee_user_id = $1)`;
        params = [userId, IO_STATUS.RETURNED_CREATOR];
      } else if (tab === 'sent') {
        if (!ioIsCreatorUser(user)) return res.status(403).json({ error: 'forbidden' });
        sql = `SELECT * FROM invoices_owner
               WHERE created_by_user_id = $1
                 AND status NOT IN ($2, $3)`;
        params = [userId, IO_STATUS.RETURNED_CREATOR, IO_STATUS.APPROVED];
      } else if (tab === 'approved') {
        if (ioIsAhAminCreator(user)) {
          sql = `SELECT * FROM invoices_owner
                 WHERE status = $1 AND created_by_user_id = $2`;
          params = [IO_STATUS.APPROVED, userId];
        } else {
          sql = `SELECT * FROM invoices_owner WHERE status = $1`;
          params = [IO_STATUS.APPROVED];
        }
      } else if (tab === 'all') {
        sql = `SELECT * FROM invoices_owner WHERE 1=1`;
        params = [];
      } else {
        return res.status(400).json({ error: 'invalid tab' });
      }

      if (tab === 'approved') {
        sql += ' ORDER BY approved_at DESC NULLS LAST, updated_at DESC';
      } else {
        sql += ' ORDER BY updated_at DESC';
      }

      const r = params.length ? await pool.query(sql, params) : await pool.query(sql);
      res.json(r.rows.map((row) => ioMapRow(row)));
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.get('/invoices-owner/notifications', async (req, res) => {
    try {
      const userId = parseInt(String(req.query.userId || ''), 10);
      if (!Number.isInteger(userId)) return res.status(400).json({ error: 'userId required' });
      const user = await ioGetUser(pool, userId, req);
      if (!ioCanAccessModule(user)) return res.status(403).json({ error: 'forbidden' });
      const r = await pool.query(
        `SELECT n.* FROM invoices_owner_notifications n
         LEFT JOIN invoices_owner i ON i.id = n.invoice_id
         WHERE n.recipient_user_id = $1
           AND (
             $2::boolean = FALSE
             OR n.invoice_id IS NULL
             OR i.created_by_user_id = $3
           )
         ORDER BY n.created_at DESC`,
        [userId, ioIsAhAminCreator(user), userId],
      );
      res.json(
        r.rows.map((row) => ({
          id: parseInt(row.id, 10),
          recipient_user_id: parseInt(row.recipient_user_id, 10),
          title: row.title,
          body: row.body,
          invoice_id: row.invoice_id != null ? parseInt(row.invoice_id, 10) : null,
          created_at: row.created_at,
          is_read: row.is_read === true,
          read_at: row.read_at,
        })),
      );
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.get('/invoices-owner/notifications/unread-count', async (req, res) => {
    try {
      const userId = parseInt(String(req.query.userId || ''), 10);
      if (!Number.isInteger(userId)) return res.status(400).json({ error: 'userId required' });
      const user = await ioGetUser(pool, userId, req);
      if (!ioCanAccessModule(user)) return res.json({ count: 0 });
      const r = await pool.query(
        `SELECT COUNT(*)::int AS count
         FROM invoices_owner_notifications n
         LEFT JOIN invoices_owner i ON i.id = n.invoice_id
         WHERE n.recipient_user_id = $1 AND n.is_read = FALSE
           AND (
             $2::boolean = FALSE
             OR n.invoice_id IS NULL
             OR i.created_by_user_id = $3
           )`,
        [userId, ioIsAhAminCreator(user), userId],
      );
      res.json({ count: parseInt(r.rows[0]?.count || '0', 10) });
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.put('/invoices-owner/notifications/:id/read', async (req, res) => {
    try {
      const notificationId = parseInt(String(req.params.id || ''), 10);
      const userId = parseInt(String(req.body?.userId || req.query?.userId || ''), 10);
      if (!Number.isInteger(notificationId) || !Number.isInteger(userId)) {
        return res.status(400).json({ error: 'invalid' });
      }
      const user = await ioGetUser(pool, userId, req);
      if (!ioCanAccessModule(user)) return res.status(403).json({ error: 'forbidden' });
      await pool.query(
        `UPDATE invoices_owner_notifications
         SET is_read = TRUE, read_at = $1
         WHERE id = $2 AND recipient_user_id = $3`,
        [new Date().toISOString(), notificationId, userId],
      );
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.get('/invoices-owner/activity-log', async (req, res) => {
    try {
      const userId = parseInt(String(req.query.userId || ''), 10);
      if (Number.isNaN(userId)) return res.status(400).json({ error: 'userId required' });
      const user = await ioGetUser(pool, userId, req);
      if (!user) return res.status(404).json({ error: 'user not found' });
      if (!ioCanViewActivityLog(user)) return res.status(403).json({ error: 'forbidden' });

      const r = await pool.query(
        `SELECT a.id, a.invoice_id, a.actor_user_id, a.actor_user_name,
                a.action, a.comment, a.created_at,
                i.project_name, i.status AS invoice_status, i.extract_number
         FROM invoices_owner_actions a
         INNER JOIN invoices_owner i ON i.id = a.invoice_id
         ORDER BY a.created_at DESC, a.id DESC
         LIMIT 500`,
      );
      res.json(
        r.rows.map((row) => ({
          id: parseInt(row.id, 10),
          invoice_id: parseInt(row.invoice_id, 10),
          actor_user_id: parseInt(row.actor_user_id, 10),
          actor_user_name: row.actor_user_name,
          action: row.action,
          comment: row.comment || null,
          created_at: row.created_at,
          project_name: row.project_name || '',
          invoice_status: row.invoice_status || '',
          extract_number: row.extract_number ? String(row.extract_number) : null,
        })),
      );
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.get('/invoices-owner/monthly-checklist', async (req, res) => {
    try {
      const userId = parseInt(String(req.query.userId || ''), 10);
      if (Number.isNaN(userId)) {
        return res.status(400).json({ error: 'userId required' });
      }
      const user = await ioGetUser(pool, userId, req);
      if (!user || !ioCanManageMonthlyChecklist(user)) {
        return res.status(403).json({ error: 'forbidden' });
      }

      const bounds = ioParseMonthQuery(req.query || {});
      if (ioIsCurrentCalendarMonth(bounds)) {
        await ioSyncMonthlyChecklistForMonth(pool, bounds);
      }

      const monthKey = `${bounds.year}-${String(bounds.month).padStart(2, '0')}`;
      const coloring = ioMonthCompletionColoring(bounds);
      const projects = await pool.query(
        `SELECT c.id AS checklist_id, c.project_id, c.is_other_project,
                CASE
                  WHEN c.project_id IS NOT NULL
                    THEN COALESCE(NULLIF(p.name, ''), c.project_name)
                  ELSE c.project_name
                END AS project_name
         FROM invoices_owner_monthly_checklist_projects c
         LEFT JOIN projects p ON p.id = c.project_id
         ORDER BY project_name ASC, c.id ASC`,
      );

      const projectIds = projects.rows
        .map((r) => (r.project_id != null ? parseInt(r.project_id, 10) : null))
        .filter((id) => id != null && !Number.isNaN(id));

      const invoiceByProjectId = new Map();
      if (projectIds.length > 0) {
        const inv = await pool.query(
          `SELECT id, project_id, project_name, status, extract_number,
              sent_to_client, client_replied, collected, created_at
           FROM invoices_owner
           WHERE project_id = ANY($1::int[])
             AND created_at >= $2
             AND created_at < $3`,
          [projectIds, bounds.startIso, bounds.endIso],
        );
        for (const [projectId, row] of ioIndexChecklistInvoices(inv.rows, (row) => {
          const projectId = parseInt(row.project_id, 10);
          return Number.isNaN(projectId) ? null : projectId;
        })) {
          invoiceByProjectId.set(projectId, row);
        }
      }

      const otherNames = projects.rows
        .filter((r) => r.project_id == null || ioAsBool(r.is_other_project))
        .map((r) => String(r.project_name || '').trim().toLowerCase())
        .filter((n) => n);
      const invoiceByOtherName = new Map();
      if (otherNames.length > 0) {
        const invOther = await pool.query(
          `SELECT id, project_id, project_name, status, extract_number,
              sent_to_client, client_replied, collected, created_at
           FROM invoices_owner
           WHERE project_id IS NULL
             AND lower(trim(project_name)) = ANY($1::text[])
             AND created_at >= $2
             AND created_at < $3`,
          [otherNames, bounds.startIso, bounds.endIso],
        );
        for (const [name, row] of ioIndexChecklistInvoices(invOther.rows, (row) =>
          String(row.project_name || '').trim().toLowerCase(),
        )) {
          invoiceByOtherName.set(name, row);
        }
      }

      res.json({
        month: monthKey,
        year: bounds.year,
        month_number: bounds.month,
        month_ended: coloring.month_ended,
        completion_coloring_applies: coloring.completion_coloring_applies,
        items: projects.rows.map((p) => {
          const checklistId = parseInt(p.checklist_id, 10);
          const projectId =
            p.project_id != null ? parseInt(p.project_id, 10) : null;
          const isOther =
            ioAsBool(p.is_other_project) ||
            projectId == null ||
            Number.isNaN(projectId);
          const inv = !isOther && projectId != null
            ? invoiceByProjectId.get(projectId) || null
            : invoiceByOtherName.get(
                String(p.project_name || '').trim().toLowerCase(),
              ) || null;
          const hasExtract = !!inv;
          const status = inv ? String(inv.status || '') : '';
          const started = hasExtract;
          const omApproved = hasExtract && status === IO_STATUS.APPROVED;
          const sentToClient = hasExtract ? ioAsBool(inv.sent_to_client) : false;
          const clientReplied = hasExtract
            ? ioAsBool(inv.client_replied)
            : false;
          const collected = hasExtract ? ioAsBool(inv.collected) : false;
          const allStagesComplete =
            started &&
            omApproved &&
            sentToClient &&
            clientReplied &&
            collected;
          return {
            checklist_id: checklistId,
            project_id:
              projectId != null && !Number.isNaN(projectId) ? projectId : null,
            project_name: p.project_name || '',
            is_other_project: isOther,
            has_extract_this_month: hasExtract,
            invoice_id: inv ? parseInt(inv.id, 10) : null,
            extract_number: inv && inv.extract_number
              ? String(inv.extract_number)
              : null,
            invoice_status: status || null,
            started,
            om_approved: omApproved,
            sent_to_client: sentToClient,
            client_replied: clientReplied,
            collected,
            all_stages_complete: allStagesComplete,
          };
        }),
      });
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.post('/invoices-owner/monthly-checklist/projects', async (req, res) => {
    try {
      const b = req.body || {};
      const userId = parseInt(String(b.userId ?? b.user_id ?? ''), 10);
      const projectId = parseInt(String(b.projectId ?? b.project_id ?? ''), 10);
      if (Number.isNaN(userId) || Number.isNaN(projectId)) {
        return res.status(400).json({ error: 'invalid' });
      }
      const user = await ioGetUser(pool, userId, req);
      if (!user || !ioCanManageMonthlyChecklist(user)) {
        return res.status(403).json({ error: 'forbidden' });
      }

      const pr = await pool.query(
        'SELECT id, name FROM projects WHERE id = $1',
        [projectId],
      );
      if (pr.rows.length === 0) {
        return res.status(404).json({ error: 'project_not_found' });
      }

      const checklistId = await ioUpsertMonthlyChecklistEntry(pool, {
        projectId,
        projectName: String(pr.rows[0].name || ''),
        userId,
        isOther: false,
      });
      if (checklistId == null) {
        return res.status(409).json({ error: 'already_added' });
      }
      res.json({ ok: true, project_id: projectId, checklist_id: checklistId });
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.delete(
    '/invoices-owner/monthly-checklist/projects/:projectId',
    async (req, res) => {
      try {
        const projectId = parseInt(String(req.params.projectId || ''), 10);
        const userId = parseInt(
          String(req.query.userId || req.body?.userId || ''),
          10,
        );
        if (Number.isNaN(projectId) || Number.isNaN(userId)) {
          return res.status(400).json({ error: 'invalid' });
        }
        const user = await ioGetUser(pool, userId, req);
        if (!user || !ioCanManageMonthlyChecklist(user)) {
          return res.status(403).json({ error: 'forbidden' });
        }
        const del = await pool.query(
          `DELETE FROM invoices_owner_monthly_checklist_projects
           WHERE project_id = $1
           RETURNING project_id`,
          [projectId],
        );
        if (del.rows.length === 0) {
          return res.status(404).json({ error: 'not found' });
        }
        res.json({ ok: true });
      } catch (e) {
        res.status(500).json({ error: String(e.message) });
      }
    },
  );

  app.delete(
    '/invoices-owner/monthly-checklist/entries/:checklistId',
    async (req, res) => {
      try {
        const checklistId = parseInt(String(req.params.checklistId || ''), 10);
        const userId = parseInt(
          String(req.query.userId || req.body?.userId || ''),
          10,
        );
        if (Number.isNaN(checklistId) || Number.isNaN(userId)) {
          return res.status(400).json({ error: 'invalid' });
        }
        const user = await ioGetUser(pool, userId, req);
        if (!user || !ioCanManageMonthlyChecklist(user)) {
          return res.status(403).json({ error: 'forbidden' });
        }
        const del = await pool.query(
          `DELETE FROM invoices_owner_monthly_checklist_projects
           WHERE id = $1
           RETURNING id`,
          [checklistId],
        );
        if (del.rows.length === 0) {
          return res.status(404).json({ error: 'not found' });
        }
        res.json({ ok: true });
      } catch (e) {
        res.status(500).json({ error: String(e.message) });
      }
    },
  );

  app.get('/invoices-owner/:id', async (req, res) => {
    try {
      const id = parseInt(String(req.params.id || ''), 10);
      const userId = parseInt(String(req.query.userId || ''), 10);
      if (Number.isNaN(id)) return res.status(400).json({ error: 'invalid id' });
      const detail = await ioLoadDetail(pool, id, true);
      if (!detail) return res.status(404).json({ error: 'not found' });
      if (!Number.isNaN(userId)) {
        const user = await ioGetUser(pool, userId, req);
        const rq = await pool.query('SELECT * FROM invoices_owner WHERE id = $1', [id]);
        if (!user || !ioCanViewInvoice(user, rq.rows[0])) {
          return res.status(403).json({ error: 'forbidden' });
        }
      }
      res.json(detail);
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.get('/invoices-owner/:id/attachments/:attachmentId', async (req, res) => {
    try {
      const invoiceId = parseInt(String(req.params.id || ''), 10);
      const attachmentId = parseInt(String(req.params.attachmentId || ''), 10);
      const userId = parseInt(String(req.query.userId || ''), 10);
      if (Number.isNaN(invoiceId) || Number.isNaN(attachmentId) || Number.isNaN(userId)) {
        return res.status(400).json({ error: 'invalid' });
      }
      const actor = await ioGetUser(pool, userId, req);
      const rq = await pool.query('SELECT * FROM invoices_owner WHERE id = $1', [invoiceId]);
      if (rq.rows.length === 0) return res.status(404).json({ error: 'not found' });
      if (!ioCanDownloadAttachments(actor, rq.rows[0])) {
        return res.status(403).json({ error: 'forbidden' });
      }
      const r = await pool.query(
        `SELECT file_name, mime_type, data_base64, storage_backend, storage_key
         FROM invoices_owner_attachments
         WHERE id = $1 AND invoice_id = $2`,
        [attachmentId, invoiceId],
      );
      if (r.rows.length === 0) return res.status(404).json({ error: 'not found' });
      const dataBase64 = await ioLoadAttachmentBase64(r.rows[0]);
      if (!dataBase64) return res.status(404).json({ error: 'attachment_empty' });
      res.json({
        file_name: r.rows[0].file_name,
        mime_type: r.rows[0].mime_type,
        data_base64: dataBase64,
      });
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.post('/invoices-owner/:id/attachments', async (req, res) => {
    try {
      const invoiceId = parseInt(String(req.params.id || ''), 10);
      const b = req.body || {};
      const userId = parseInt(String(b.userId ?? b.user_id ?? ''), 10);
      if (Number.isNaN(invoiceId) || Number.isNaN(userId)) {
        return res.status(400).json({ error: 'invalid' });
      }
      const actor = await ioGetUser(pool, userId, req);
      const rq = await pool.query('SELECT * FROM invoices_owner WHERE id = $1', [invoiceId]);
      if (rq.rows.length === 0) return res.status(404).json({ error: 'not found' });
      if (!ioCanManageAttachmentsAsAssignee(actor, rq.rows[0])) {
        return res.status(403).json({ error: 'forbidden' });
      }
      const attCheck = ioValidateSingleAttachment(b);
      if (attCheck.error) return res.status(400).json({ error: attCheck.error });
      const count = await ioCountAttachments(pool, invoiceId);
      if (count >= IO_MAX_ATTACHMENTS) {
        return res.status(400).json({ error: 'too_many_attachments' });
      }
      const now = new Date().toISOString();
      const stored = await ioStoreAttachmentBlob({
        invoiceId,
        name: attCheck.name,
        mime: attCheck.mime,
        size: attCheck.size,
        dataBase64: attCheck.data,
      });
      await pool.query(
        `INSERT INTO invoices_owner_attachments (
          invoice_id, file_name, mime_type, data_base64, size_bytes, created_at,
          storage_backend, storage_key
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          invoiceId,
          attCheck.name,
          attCheck.mime,
          stored.data_base64,
          stored.size_bytes,
          now,
          stored.storage_backend,
          stored.storage_key,
        ],
      );
      await pool.query(
        `UPDATE invoices_owner SET updated_at = $1 WHERE id = $2`,
        [now, invoiceId],
      );
      await ioInsertAction(pool, {
        invoiceId,
        actorUserId: userId,
        actorUserName: actor.name,
        action: 'add_attachment',
        comment: attCheck.name,
        createdAt: now,
      });
      res.json(await ioLoadDetail(pool, invoiceId));
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.post('/invoices-owner/:id/attachments/:attachmentId/replace', async (req, res) => {
    try {
      const invoiceId = parseInt(String(req.params.id || ''), 10);
      const attachmentId = parseInt(String(req.params.attachmentId || ''), 10);
      const b = req.body || {};
      const userId = parseInt(String(b.userId ?? b.user_id ?? ''), 10);
      if (Number.isNaN(invoiceId) || Number.isNaN(attachmentId) || Number.isNaN(userId)) {
        return res.status(400).json({ error: 'invalid' });
      }
      const actor = await ioGetUser(pool, userId, req);
      const rq = await pool.query('SELECT * FROM invoices_owner WHERE id = $1', [invoiceId]);
      if (rq.rows.length === 0) return res.status(404).json({ error: 'not found' });
      if (!ioCanManageAttachmentsAsAssignee(actor, rq.rows[0])) {
        return res.status(403).json({ error: 'forbidden' });
      }
      const existing = await pool.query(
        `SELECT id, file_name, storage_backend, storage_key FROM invoices_owner_attachments
         WHERE id = $1 AND invoice_id = $2`,
        [attachmentId, invoiceId],
      );
      if (existing.rows.length === 0) return res.status(404).json({ error: 'not found' });
      const old = existing.rows[0];
      const oldName = String(old.file_name || '');
      const attCheck = ioValidateSingleAttachment(b);
      if (attCheck.error) return res.status(400).json({ error: attCheck.error });
      const now = new Date().toISOString();
      if (String(old.storage_backend) === IO_STORAGE_R2 && old.storage_key) {
        await r2DeleteObject(old.storage_key);
      }
      await pool.query(
        `DELETE FROM invoices_owner_attachments WHERE id = $1 AND invoice_id = $2`,
        [attachmentId, invoiceId],
      );
      const stored = await ioStoreAttachmentBlob({
        invoiceId,
        name: attCheck.name,
        mime: attCheck.mime,
        size: attCheck.size,
        dataBase64: attCheck.data,
      });
      await pool.query(
        `INSERT INTO invoices_owner_attachments (
          invoice_id, file_name, mime_type, data_base64, size_bytes, created_at,
          storage_backend, storage_key
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          invoiceId,
          attCheck.name,
          attCheck.mime,
          stored.data_base64,
          stored.size_bytes,
          now,
          stored.storage_backend,
          stored.storage_key,
        ],
      );
      await pool.query(
        `UPDATE invoices_owner SET updated_at = $1 WHERE id = $2`,
        [now, invoiceId],
      );
      await ioInsertAction(pool, {
        invoiceId,
        actorUserId: userId,
        actorUserName: actor.name,
        action: 'replace_attachment',
        comment: `${oldName} → ${attCheck.name}`,
        createdAt: now,
      });
      res.json(await ioLoadDetail(pool, invoiceId));
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.post('/invoices-owner', async (req, res) => {
    try {
      const b = req.body || {};
      const userId = parseInt(String(b.userId ?? b.user_id ?? ''), 10);
      if (Number.isNaN(userId)) return res.status(400).json({ error: 'userId required' });
      const actor = await ioGetUser(pool, userId, req);
      if (!actor || !ioIsCreatorUser(actor)) {
        return res.status(403).json({ error: 'forbidden' });
      }

      const initialStep = await ioResolveSubmitTarget(
        pool,
        actor,
        b.toUserId ?? b.to_user_id,
      );
      if (initialStep.error) {
        const code = initialStep.error === 'forbidden' ? 403 : 400;
        return res.status(code).json({ error: initialStep.error });
      }

      const project = await ioResolveProject(pool, b);
      if (project.error) return res.status(400).json({ error: project.error });
      const notes = b.notes != null ? String(b.notes).trim() : '';
      const attachments = Array.isArray(b.attachments) ? b.attachments : [];
      const attCheck = ioValidateAttachments(attachments);
      if (attCheck.error) return res.status(400).json({ error: attCheck.error });

      const now = new Date().toISOString();
      const ins = await pool.query(
        `INSERT INTO invoices_owner (
          project_id, project_name, notes, status,
          created_by_user_id, created_by_user_name,
          current_assignee_user_id, current_assignee_user_name,
          created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) RETURNING id`,
        [
          project.project_id,
          project.project_name,
          notes || null,
          initialStep.status,
          userId,
          actor.name,
          initialStep.assigneeId,
          initialStep.assigneeName,
          now,
        ],
      );
      const invoiceId = parseInt(ins.rows[0].id, 10);
      await ioInsertAttachments(pool, invoiceId, attachments, now);
      await ioInsertAction(pool, {
        invoiceId,
        actorUserId: userId,
        actorUserName: actor.name,
        action: 'created',
        comment: notes || null,
        createdAt: now,
      });
      await ioUpsertMonthlyChecklistEntry(pool, {
        projectId: project.project_id,
        projectName: project.project_name,
        userId,
        isOther: project.project_id == null,
      });

      const title = 'Invoices (Owner) — طلب جديد';
      const body = ioNotificationBody(actor.name, 'رفع', project.project_name, now);
      await ioNotifyUser(pool, runNotificationSafely, initialStep.assigneeId, {
        title,
        body,
        invoiceId,
      });

      res.status(201).json(await ioLoadDetail(pool, invoiceId));
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.put('/invoices-owner/:id', async (req, res) => {
    try {
      const id = parseInt(String(req.params.id || ''), 10);
      const b = req.body || {};
      const userId = parseInt(String(b.userId ?? b.user_id ?? ''), 10);
      if (Number.isNaN(id) || Number.isNaN(userId)) return res.status(400).json({ error: 'invalid' });

      const rq = await pool.query('SELECT * FROM invoices_owner WHERE id = $1', [id]);
      if (rq.rows.length === 0) return res.status(404).json({ error: 'not found' });
      const row = rq.rows[0];
      const isCreator = parseInt(row.created_by_user_id, 10) === userId;
      const assigneeId = row.current_assignee_user_id != null
        ? parseInt(row.current_assignee_user_id, 10)
        : null;
      if (!isCreator && assigneeId !== userId) {
        return res.status(403).json({ error: 'forbidden' });
      }
      if (String(row.status) !== IO_STATUS.RETURNED_CREATOR) {
        return res.status(400).json({ error: 'not_editable' });
      }

      const actor = await ioGetUser(pool, userId, req);
      if (!actor || !ioIsCreatorUser(actor)) {
        return res.status(403).json({ error: 'forbidden' });
      }
      const initialStep = await ioResolveSubmitTarget(
        pool,
        actor,
        b.toUserId ?? b.to_user_id,
      );
      if (initialStep.error) {
        const code = initialStep.error === 'forbidden' ? 403 : 400;
        return res.status(code).json({ error: initialStep.error });
      }

      const project = await ioResolveProject(pool, b);
      if (project.error) return res.status(400).json({ error: project.error });
      const notes = b.notes != null ? String(b.notes).trim() : '';
      const attachments = Array.isArray(b.attachments) ? b.attachments : [];
      const attCheck = ioValidateAttachments(attachments);
      if (attCheck.error) return res.status(400).json({ error: attCheck.error });

      const now = new Date().toISOString();
      await pool.query(
        `UPDATE invoices_owner SET project_id=$1, project_name=$2, notes=$3,
         status=$4, return_reason=NULL,
         current_assignee_user_id=$5, current_assignee_user_name=$6,
         updated_at=$7 WHERE id=$8`,
        [
          project.project_id,
          project.project_name,
          notes || null,
          initialStep.status,
          initialStep.assigneeId,
          initialStep.assigneeName,
          now,
          id,
        ],
      );
      await ioDeleteAttachments(pool, id);
      await ioInsertAttachments(pool, id, attachments, now);
      await ioInsertAction(pool, {
        invoiceId: id,
        actorUserId: userId,
        actorUserName: actor.name,
        action: 'resubmit',
        comment: notes || null,
        createdAt: now,
      });
      await ioUpsertMonthlyChecklistEntry(pool, {
        projectId: project.project_id,
        projectName: project.project_name,
        userId,
        isOther: project.project_id == null,
      });

      const title = 'Invoices (Owner) — إعادة إرسال';
      const body = ioNotificationBody(actor.name, 'إعادة إرسال', project.project_name, now);
      await ioNotifyUser(pool, runNotificationSafely, initialStep.assigneeId, {
        title,
        body,
        invoiceId: id,
      });

      res.json(await ioLoadDetail(pool, id));
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.put('/invoices-owner/:id/extract-number', async (req, res) => {
    try {
      const id = parseInt(String(req.params.id || ''), 10);
      const b = req.body || {};
      const userId = parseInt(String(b.userId ?? b.user_id ?? ''), 10);
      const value = ioNormalizeExtractNumber(b.extractNumber ?? b.extract_number);
      if (Number.isNaN(id) || Number.isNaN(userId) || !value) {
        return res.status(400).json({ error: 'invalid' });
      }
      const actor = await ioGetUser(pool, userId, req);
      if (!ioIsPrimaryAdmin(actor)) return res.status(403).json({ error: 'forbidden' });
      const rq = await pool.query('SELECT * FROM invoices_owner WHERE id = $1', [id]);
      if (rq.rows.length === 0) return res.status(404).json({ error: 'not found' });
      const taken = await ioAssertExtractNumberAvailable(pool, value, id);
      if (taken) return res.status(400).json({ error: taken });
      const now = new Date().toISOString();
      await pool.query(
        `UPDATE invoices_owner
         SET extract_number=$1, extract_number_locked=TRUE, updated_at=$2
         WHERE id=$3`,
        [value, now, id],
      );
      await ioInsertAction(pool, {
        invoiceId: id,
        actorUserId: userId,
        actorUserName: actor.name,
        action: 'extract_number',
        comment: value,
        createdAt: now,
      });
      res.json(await ioLoadDetail(pool, id));
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.post('/invoices-owner/:id/approve', async (req, res) => {
    try {
      const id = parseInt(String(req.params.id || ''), 10);
      const b = req.body || {};
      const userId = parseInt(String(b.userId ?? b.user_id ?? ''), 10);
      const approveNotes = String(b.notes ?? b.comment ?? '').trim();
      if (Number.isNaN(id) || Number.isNaN(userId)) return res.status(400).json({ error: 'invalid' });

      const rq = await pool.query('SELECT * FROM invoices_owner WHERE id = $1', [id]);
      if (rq.rows.length === 0) return res.status(404).json({ error: 'not found' });
      const row = rq.rows[0];
      const actor = await ioGetUser(pool, userId, req);
      if (!ioCanActOnStatus(actor, row.status, row)) {
        return res.status(403).json({ error: 'forbidden' });
      }
      if (String(row.status) === IO_STATUS.RETURNED_CREATOR) {
        return res.status(400).json({ error: 'use_resubmit' });
      }
      if (String(row.status) === IO_STATUS.APPROVED) {
        return res.status(400).json({ error: 'already_approved' });
      }

      const idx = ioFlowIndexForStatus(row.status);
      if (idx < 0) return res.status(400).json({ error: 'invalid_status' });

      const now = new Date().toISOString();
      let nextStatus;
      let assigneeId = null;
      let assigneeName = null;
      let approvedAt = null;
      let omChecklistJson = null;
      const chain = await ioLoadCirculationChain(pool);
      const requestedTo = ioParseToUserId(b.toUserId ?? b.to_user_id);
      if (Number.isNaN(requestedTo)) {
        return res.status(400).json({ error: 'invalid_recipient' });
      }

      const extractLeave = await ioExtractNumberForLeave(
        pool,
        row,
        b,
        String(row.status) === IO_STATUS.PENDING_TO,
      );
      if (extractLeave.error) {
        return res.status(400).json({ error: extractLeave.error });
      }

      if (idx === IO_FLOW.length - 1) {
        nextStatus = IO_STATUS.APPROVED;
        approvedAt = now;
        // قائمة مراجعة OM تُحفظ فقط مع الاعتماد النهائي.
        omChecklistJson = JSON.stringify(
          ioNormalizeOmChecklist(b.omChecklist ?? b.om_checklist ?? {}),
        );
      } else {
        let step;
        if (requestedTo != null) {
          step = ioStepFromUserId(chain, requestedTo);
          const err = ioRejectChainTarget(step, userId, String(row.status));
          if (err) return res.status(400).json({ error: err });
        } else {
          step = ioDefaultStepForApprove(chain, row.status);
          if (!step) return res.status(400).json({ error: 'next_assignee_not_configured' });
        }
        nextStatus = step.status;
        assigneeId = step.userId;
        assigneeName = step.name;
      }

      if (omChecklistJson != null) {
        await ioEnsureOmChecklistColumn(pool);
        await pool.query(
          `UPDATE invoices_owner SET
           status=$1, return_reason=NULL,
           current_assignee_user_id=$2, current_assignee_user_name=$3,
           approved_at=COALESCE($4, approved_at), updated_at=$5,
           om_checklist_json=$6, extract_number=$7, extract_number_locked=$8
           WHERE id=$9`,
          [
            nextStatus,
            assigneeId,
            assigneeName,
            approvedAt,
            now,
            omChecklistJson,
            extractLeave.extractNumber,
            extractLeave.locked,
            id,
          ],
        );
      } else {
        await pool.query(
          `UPDATE invoices_owner SET
           status=$1, return_reason=NULL,
           current_assignee_user_id=$2, current_assignee_user_name=$3,
           approved_at=COALESCE($4, approved_at), updated_at=$5,
           extract_number=$6, extract_number_locked=$7
           WHERE id=$8`,
          [
            nextStatus,
            assigneeId,
            assigneeName,
            approvedAt,
            now,
            extractLeave.extractNumber,
            extractLeave.locked,
            id,
          ],
        );
      }
      await ioInsertAction(pool, {
        invoiceId: id,
        actorUserId: userId,
        actorUserName: actor.name,
        action: 'approve',
        comment: approveNotes || null,
        createdAt: now,
      });

      const title = nextStatus === IO_STATUS.APPROVED
        ? 'Invoices (Owner) — معتمد'
        : 'Invoices (Owner) — بانتظار اعتمادكم';
      const body = ioNotificationBody(
        actor.name,
        nextStatus === IO_STATUS.APPROVED ? 'اعتماد' : 'اعتماد وإحالة',
        row.project_name,
        now,
      );
      if (assigneeId != null) {
        await ioNotifyUser(pool, runNotificationSafely, assigneeId, {
          title,
          body,
          invoiceId: id,
        });
      } else {
        await ioNotifyUser(pool, runNotificationSafely, parseInt(row.created_by_user_id, 10), {
          title,
          body,
          invoiceId: id,
        });
      }

      res.json(await ioLoadDetail(pool, id));
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.post('/invoices-owner/:id/return', async (req, res) => {
    try {
      const id = parseInt(String(req.params.id || ''), 10);
      const b = req.body || {};
      const userId = parseInt(String(b.userId ?? b.user_id ?? ''), 10);
      const reason = String(b.reason ?? b.comment ?? '').trim();
      if (Number.isNaN(id) || Number.isNaN(userId)) return res.status(400).json({ error: 'invalid' });
      if (!reason) return res.status(400).json({ error: 'reason_required' });

      const rq = await pool.query('SELECT * FROM invoices_owner WHERE id = $1', [id]);
      if (rq.rows.length === 0) return res.status(404).json({ error: 'not found' });
      const row = rq.rows[0];
      const actor = await ioGetUser(pool, userId, req);
      if (!ioCanActOnStatus(actor, row.status, row)) {
        return res.status(403).json({ error: 'forbidden' });
      }
      if (String(row.status) === IO_STATUS.RETURNED_CREATOR ||
          String(row.status) === IO_STATUS.APPROVED) {
        return res.status(400).json({ error: 'cannot_return' });
      }

      const idx = ioFlowIndexForStatus(row.status);
      if (idx < 0) return res.status(400).json({ error: 'invalid_status' });

      const chain = await ioLoadCirculationChain(pool);
      const requestedTo = ioParseToUserId(b.toUserId ?? b.to_user_id);
      if (Number.isNaN(requestedTo)) {
        return res.status(400).json({ error: 'invalid_recipient' });
      }
      let step;
      if (requestedTo != null) {
        step = ioStepFromUserId(chain, requestedTo);
        const err = ioRejectChainTarget(step, userId, String(row.status));
        if (err) return res.status(400).json({ error: err });
      } else {
        step = ioDefaultStepForReturn(chain, row.status);
        if (!step) return res.status(400).json({ error: 'prev_assignee_not_configured' });
      }
      const prevStatus = step.status;
      const assignee = { id: step.userId, name: step.name };
      const extractLeave = await ioExtractNumberForLeave(pool, row, b, false);
      if (extractLeave.error) {
        return res.status(400).json({ error: extractLeave.error });
      }

      const now = new Date().toISOString();
      await pool.query(
        `UPDATE invoices_owner SET
         status=$1, return_reason=$2,
         current_assignee_user_id=$3, current_assignee_user_name=$4,
         updated_at=$5, extract_number=$6, extract_number_locked=$7
         WHERE id=$8`,
        [
          prevStatus,
          reason,
          assignee.id,
          assignee.name,
          now,
          extractLeave.extractNumber,
          extractLeave.locked,
          id,
        ],
      );
      await ioInsertAction(pool, {
        invoiceId: id,
        actorUserId: userId,
        actorUserName: actor.name,
        action: 'return',
        comment: reason,
        createdAt: now,
      });

      const title = 'Invoices (Owner) — إعادة + مراجعة';
      const body = `${ioNotificationBody(actor.name, 'إعادة', row.project_name, now)}\nالسبب: ${reason}`;
      await ioNotifyUser(pool, runNotificationSafely, assignee.id, {
        title,
        body,
        invoiceId: id,
      });

      res.json(await ioLoadDetail(pool, id));
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.put('/invoices-owner/:id/om-checklist', async (req, res) => {
    try {
      const id = parseInt(String(req.params.id || ''), 10);
      const b = req.body || {};
      const userId = parseInt(String(b.userId ?? b.user_id ?? ''), 10);
      if (Number.isNaN(id) || Number.isNaN(userId)) {
        return res.status(400).json({ error: 'invalid' });
      }

      const actor = await ioGetUser(pool, userId, req);
      if (!ioIsPrimaryAdmin(actor)) {
        return res.status(403).json({ error: 'forbidden' });
      }

      const rq = await pool.query('SELECT * FROM invoices_owner WHERE id = $1', [id]);
      if (rq.rows.length === 0) return res.status(404).json({ error: 'not found' });
      if (String(rq.rows[0].status) !== IO_STATUS.APPROVED) {
        return res.status(400).json({ error: 'not_approved' });
      }

      await ioEnsureOmChecklistColumn(pool);
      const omChecklistJson = JSON.stringify(
        ioNormalizeOmChecklist(b.omChecklist ?? b.om_checklist ?? {}),
      );
      const now = new Date().toISOString();
      await pool.query(
        `UPDATE invoices_owner SET om_checklist_json=$1, updated_at=$2 WHERE id=$3`,
        [omChecklistJson, now, id],
      );

      res.json(await ioLoadDetail(pool, id));
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.put('/invoices-owner/:id/link-project', async (req, res) => {
    try {
      const id = parseInt(String(req.params.id || ''), 10);
      const b = req.body || {};
      const userId = parseInt(String(b.userId ?? b.user_id ?? ''), 10);
      const projectId = parseInt(String(b.projectId ?? b.project_id ?? ''), 10);
      if (Number.isNaN(id) || Number.isNaN(userId) || Number.isNaN(projectId)) {
        return res.status(400).json({ error: 'invalid' });
      }

      const actor = await ioGetUser(pool, userId, req);
      if (!actor || !ioIsPrimaryAdmin(actor)) {
        return res.status(403).json({ error: 'forbidden' });
      }

      const rq = await pool.query('SELECT id FROM invoices_owner WHERE id = $1', [id]);
      if (rq.rows.length === 0) return res.status(404).json({ error: 'not found' });

      const pr = await pool.query(
        'SELECT id, name FROM projects WHERE id = $1',
        [projectId],
      );
      if (pr.rows.length === 0) {
        return res.status(404).json({ error: 'project_not_found' });
      }

      const now = new Date().toISOString();
      await pool.query(
        `UPDATE invoices_owner
         SET project_id = $1, project_name = $2, updated_at = $3
         WHERE id = $4`,
        [projectId, String(pr.rows[0].name || ''), now, id],
      );

      res.json(await ioLoadDetail(pool, id));
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.put('/invoices-owner/:id/client-flags', async (req, res) => {
    try {
      const id = parseInt(String(req.params.id || ''), 10);
      const b = req.body || {};
      const userId = parseInt(String(b.userId ?? b.user_id ?? ''), 10);
      if (Number.isNaN(id) || Number.isNaN(userId)) {
        return res.status(400).json({ error: 'invalid' });
      }

      const actor = await ioGetUser(pool, userId, req);
      if (!actor || !ioCanManageMonthlyChecklist(actor)) {
        return res.status(403).json({ error: 'forbidden' });
      }

      const rq = await pool.query('SELECT * FROM invoices_owner WHERE id = $1', [id]);
      if (rq.rows.length === 0) return res.status(404).json({ error: 'not found' });
      const row = rq.rows[0];

      const hasSentKey =
        Object.prototype.hasOwnProperty.call(b, 'sentToClient') ||
        Object.prototype.hasOwnProperty.call(b, 'sent_to_client');
      const hasRepliedKey =
        Object.prototype.hasOwnProperty.call(b, 'clientReplied') ||
        Object.prototype.hasOwnProperty.call(b, 'client_replied');
      const hasCollectedKey =
        Object.prototype.hasOwnProperty.call(b, 'collected');
      if (!hasSentKey && !hasRepliedKey && !hasCollectedKey) {
        return res.status(400).json({ error: 'no_flags' });
      }

      let nextSent = ioAsBool(row.sent_to_client);
      let nextReplied = ioAsBool(row.client_replied);
      let nextCollected = ioAsBool(row.collected);
      if (hasSentKey) {
        nextSent = ioAsBool(b.sentToClient ?? b.sent_to_client);
      }
      if (hasRepliedKey) {
        nextReplied = ioAsBool(b.clientReplied ?? b.client_replied);
      }
      if (hasCollectedKey) {
        nextCollected = ioAsBool(b.collected);
      }
      if (!nextSent) {
        nextReplied = false;
        nextCollected = false;
      }
      if (!nextReplied) nextCollected = false;
      if (nextReplied && !nextSent) {
        return res.status(400).json({ error: 'sent_required' });
      }
      if (nextCollected && !nextReplied) {
        return res.status(400).json({ error: 'client_replied_required' });
      }

      const now = new Date().toISOString();
      await pool.query(
        `UPDATE invoices_owner
         SET sent_to_client=$1, client_replied=$2, collected=$3, updated_at=$4
         WHERE id=$5`,
        [nextSent, nextReplied, nextCollected, now, id],
      );

      res.json(await ioLoadDetail(pool, id));
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.delete('/invoices-owner/:id/attachments/:attachmentId', async (req, res) => {
    try {
      const invoiceId = parseInt(String(req.params.id || ''), 10);
      const attachmentId = parseInt(String(req.params.attachmentId || ''), 10);
      const userId = parseInt(String(req.query.userId || req.body?.userId || ''), 10);
      if (Number.isNaN(invoiceId) || Number.isNaN(attachmentId) || Number.isNaN(userId)) {
        return res.status(400).json({ error: 'invalid' });
      }
      const actor = await ioGetUser(pool, userId, req);
      const rq = await pool.query('SELECT * FROM invoices_owner WHERE id = $1', [invoiceId]);
      if (rq.rows.length === 0) return res.status(404).json({ error: 'not found' });
      if (!ioCanDeleteAttachment(actor, rq.rows[0])) {
        return res.status(403).json({ error: 'forbidden' });
      }

      const existing = await pool.query(
        `SELECT id, file_name, storage_backend, storage_key FROM invoices_owner_attachments
         WHERE id = $1 AND invoice_id = $2`,
        [attachmentId, invoiceId],
      );
      if (existing.rows.length === 0) return res.status(404).json({ error: 'not found' });
      const old = existing.rows[0];
      if (String(old.storage_backend) === IO_STORAGE_R2 && old.storage_key) {
        await r2DeleteObject(old.storage_key);
      }
      const del = await pool.query(
        `DELETE FROM invoices_owner_attachments
         WHERE id = $1 AND invoice_id = $2
         RETURNING id, file_name`,
        [attachmentId, invoiceId],
      );
      if (del.rows.length === 0) return res.status(404).json({ error: 'not found' });

      const now = new Date().toISOString();
      const deletedName = String(del.rows[0].file_name || '');
      await pool.query(
        `UPDATE invoices_owner SET updated_at = $1 WHERE id = $2`,
        [now, invoiceId],
      );
      await ioInsertAction(pool, {
        invoiceId,
        actorUserId: userId,
        actorUserName: actor.name,
        action: 'delete_attachment',
        comment: deletedName,
        createdAt: now,
      });

      res.json(await ioLoadDetail(pool, invoiceId));
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });

  app.delete('/invoices-owner/:id', async (req, res) => {
    try {
      const id = parseInt(String(req.params.id || ''), 10);
      const userId = parseInt(String(req.query.userId || req.body?.userId || ''), 10);
      if (Number.isNaN(id) || Number.isNaN(userId)) {
        return res.status(400).json({ error: 'invalid' });
      }
      const actor = await ioGetUser(pool, userId, req);
      if (!ioIsPrimaryAdmin(actor)) return res.status(403).json({ error: 'forbidden' });

      const rq = await pool.query(
        'SELECT id, project_id, project_name, created_at FROM invoices_owner WHERE id = $1',
        [id],
      );
      if (rq.rows.length === 0) return res.status(404).json({ error: 'not found' });
      const deletedRow = rq.rows[0];

      await pool.query('DELETE FROM invoices_owner WHERE id = $1', [id]);
      await ioRemoveChecklistIfNoCurrentMonthInvoice(pool, deletedRow);
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ error: String(e.message) });
    }
  });
}

module.exports = {
  ensureInvoicesOwnerTables,
  registerInvoicesOwnerRoutes,
  IO_CREATOR_EMAILS,
  IO_PRIMARY_ADMIN_EMAIL,
  IO_STATUS,
  IO_MAX_ATTACHMENTS,
  IO_MAX_ATTACHMENT_BYTES,
  ioCanManageAttachmentsAsAssignee,
  ioCanDownloadAttachments,
  ioCanDeleteAttachment,
  ioIsCurrentAssignee,
  ioPickMonthlyChecklistInvoice,
  ioIsWellFormedVerifyToken,
  ioPublicPathAction,
  ioPublicAttachmentMeta,
};
