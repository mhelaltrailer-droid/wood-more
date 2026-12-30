require('dotenv').config();
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { formatArDateTimeEgypt } = require('./egypt_local_time');
const {
  isR2Configured,
  stripBase64Payload,
  r2PutObject,
  r2GetObjectBuffer,
  r2DeleteObject,
} = require('./lib/r2');
const {
  storeInlineBlob,
  loadInlineBlobToDataUrl,
  storeInlineBlobList,
  deleteInlineBlobListIfR2,
  parseR2Ref,
} = require('./lib/inline_blob_storage');
const { splitSqlChunks } = require('./scripts/lib/xlsx_project_locations');
const {
  ensureShopDrawingTables,
  registerShopDrawingRoutes,
} = require('./shop_drawing');
const {
  ensureInvoicesOwnerTables,
  registerInvoicesOwnerRoutes,
} = require('./invoices_owner');
const {
  ensureExpenseStatementsTable,
  registerExpenseStatementsRoutes,
} = require('./expense_statements');
const { registerAttachmentRoutes } = require('./attachments');
const {
  registerWithdrawalFilesReportRoutes,
} = require('./withdrawal_files_reports');
const {
  ensureMeetingsTables,
  registerMeetingsRoutes,
} = require('./meetings');
const {
  ensureContInvoicesTables,
  registerContInvoicesRoutes,
} = require('./cont_invoices');
const {
  ensureInvoiceStructureTables,
  registerInvoiceStructureRoutes,
} = require('./invoice_structure');
const {
  registerContProgressRoutes,
} = require('./cont_progress');
const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
const { noiseGuard } = require('./noise_guard');
const {
  attachViewAsHeaders,
  applyViewAsToUser,
  primaryAdminPowersActive,
} = require('./view_as');
const {
  ensureUserSessionsTable,
  createSession,
  revokeUserSessions,
  revokeToken,
  callerUserId,
  createAuthMiddleware,
} = require('./auth_tokens');
const {
  normalizeSystemLockConfig,
  isUserLocked: isUserSystemLocked,
} = require('./system_lock');
const {
  ensurePrimaryAdminLock,
  enableBypassInTransaction,
  withPrimarySelfChange,
  createPrimaryInfoCache,
  createHidingMiddleware,
  createNotFoundGuard,
  isPrimaryViewer,
} = require('./primary_admin_lock');
const {
  hashPassword,
  verifyPassword,
  burnPasswordCheck,
  rehashPlaintext,
  migratePasswords,
  ensurePasswordResetRequestsTable,
  requestPasswordReset,
  createIpLimiter,
  clientIp,
  MAX_PASSWORD_BYTES,
} = require('./passwords');

const app = express();
app.use(cors());
app.use(express.json({ limit: '120mb' }));
// احجب بوتات/ماسحات مبكراً — بدون لمس Neon.
app.use(noiseGuard);
app.use(attachViewAsHeaders);
const PRIMARY_APP_ADMIN_EMAIL = require('./primary_admin').PRIMARY_ADMIN_EMAIL;
const SEM_LIKE_ROLES = ['site_engineer_manager', 'projects_manager'];
function isSemLikeRole(role) {
  return SEM_LIKE_ROLES.includes(String(role || '').trim());
}

async function dropActivityLogsTable() {
  try {
    await pool.query('DROP TABLE IF EXISTS activity_logs CASCADE');
    const orders = await pool.query(
      'SELECT user_id, icon_order_json FROM user_home_icon_orders',
    );
    for (const row of orders.rows) {
      let arr = [];
      try {
        arr = JSON.parse(String(row.icon_order_json || '[]'));
      } catch (_) {
        continue;
      }
      if (!Array.isArray(arr)) continue;
      const next = arr.filter((id) => id !== 'activity_logs');
      if (next.length === arr.length) continue;
      await pool.query(
        'UPDATE user_home_icon_orders SET icon_order_json = $2 WHERE user_id = $1',
        [row.user_id, JSON.stringify(next)],
      );
    }
    console.log('dropActivityLogsTable: ok');
  } catch (e) {
    console.warn('dropActivityLogsTable:', e && e.message ? e.message : e);
  }
}

async function ensureExecutedPlansTable() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS executed_plans (
        id SERIAL PRIMARY KEY,
        source_plan_id INTEGER REFERENCES detailed_reports(id) ON DELETE SET NULL,
        user_id INTEGER NOT NULL REFERENCES users(id),
        user_name TEXT NOT NULL,
        project_id INTEGER REFERENCES projects(id),
        project_name TEXT,
        plan_date TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('confirmed', 'confirmed_edited', 'postponed')),
        modification_summary TEXT,
        postpone_reason_key TEXT,
        postpone_reason_label TEXT,
        postpone_custom_reason TEXT,
        postpone_notes TEXT,
        postpone_reopen_date TEXT,
        plan_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      )
    `);
    await pool.query(`ALTER TABLE executed_plans ADD COLUMN IF NOT EXISTS postpone_reason_key TEXT`).catch(() => {});
    await pool.query(`ALTER TABLE executed_plans ADD COLUMN IF NOT EXISTS postpone_reason_label TEXT`).catch(() => {});
    await pool.query(`ALTER TABLE executed_plans ADD COLUMN IF NOT EXISTS postpone_custom_reason TEXT`).catch(() => {});
    await pool.query(`ALTER TABLE executed_plans ADD COLUMN IF NOT EXISTS postpone_notes TEXT`).catch(() => {});
    await pool.query(`ALTER TABLE executed_plans ADD COLUMN IF NOT EXISTS postpone_reopen_date TEXT`).catch(() => {});
    await pool.query(`ALTER TABLE executed_plans ADD COLUMN IF NOT EXISTS engineer_fine_target TEXT`).catch(() => {});
    await pool.query(`ALTER TABLE executed_plans ADD COLUMN IF NOT EXISTS sem_fine_target TEXT`).catch(() => {});
    await pool.query(`ALTER TABLE executed_plans ADD COLUMN IF NOT EXISTS sem_fine_amount TEXT`).catch(() => {});
    await pool.query(`ALTER TABLE executed_plans ADD COLUMN IF NOT EXISTS sem_no_fine_reason TEXT`).catch(() => {});
    await pool.query(`ALTER TABLE executed_plans ADD COLUMN IF NOT EXISTS sem_resolved_at TEXT`).catch(() => {});
    await pool.query(`ALTER TABLE executed_plans ADD COLUMN IF NOT EXISTS sem_resolved_by_user_id INTEGER`).catch(() => {});
    await pool.query('CREATE INDEX IF NOT EXISTS idx_executed_plans_plan_date ON executed_plans(plan_date)').catch(() => {});
    await pool.query('CREATE INDEX IF NOT EXISTS idx_executed_plans_user_id ON executed_plans(user_id)').catch(() => {});
    console.log('ensureExecutedPlansTable: ok');
  } catch (e) {
    console.warn('ensureExecutedPlansTable:', e.message);
  }
}

async function ensurePostponeReasonsTable() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS postpone_reasons (
        id SERIAL PRIMARY KEY,
        reason_key TEXT UNIQUE NOT NULL,
        label TEXT NOT NULL,
        requires_custom BOOLEAN NOT NULL DEFAULT FALSE,
        is_system BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TEXT NOT NULL
      )
    `);
    const defaults = [
      ['site_not_ready', 'عدم جاهزية موقع العمل', false],
      ['weather', 'ظروف جوية', false],
      ['contractor_absent', 'عدم حضور المقاول', false],
      ['other', 'أخرى', true],
    ];
    for (const [key, label, requiresCustom] of defaults) {
      await pool.query(
        `INSERT INTO postpone_reasons (reason_key, label, requires_custom, is_system, created_at)
         VALUES ($1,$2,$3,TRUE,$4)
         ON CONFLICT (reason_key) DO UPDATE SET label = EXCLUDED.label, requires_custom = EXCLUDED.requires_custom, is_system = TRUE`,
        [key, label, requiresCustom, new Date().toISOString()]
      );
    }
    await pool.query(
      `DELETE FROM postpone_reasons
       WHERE is_system = TRUE
         AND reason_key NOT IN ('site_not_ready', 'weather', 'contractor_absent', 'other')`
    );
    console.log('ensurePostponeReasonsTable: ok');
  } catch (e) {
    console.warn('ensurePostponeReasonsTable:', e.message);
  }
}

async function ensureNotificationsTable() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS notifications (
        id SERIAL PRIMARY KEY,
        recipient_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        recipient_role TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        event_type TEXT NOT NULL,
        actor_user_id INTEGER,
        actor_user_name TEXT,
        project_name TEXT,
        created_at TEXT NOT NULL,
        is_read BOOLEAN NOT NULL DEFAULT FALSE,
        read_at TEXT,
        withdrawal_request_id INTEGER,
        action_taken_at TEXT,
        attachment_source TEXT,
        attachment_record_id INTEGER,
        attachment_count INTEGER
      )
    `);
    await pool.query('CREATE INDEX IF NOT EXISTS idx_notifications_recipient_created ON notifications(recipient_user_id, created_at DESC)').catch(() => {});
    await pool.query('CREATE INDEX IF NOT EXISTS idx_notifications_recipient_unread ON notifications(recipient_user_id, is_read)').catch(() => {});
    await pool.query('ALTER TABLE notifications ADD COLUMN IF NOT EXISTS withdrawal_request_id INTEGER').catch(() => {});
    await pool.query('ALTER TABLE notifications ADD COLUMN IF NOT EXISTS action_taken_at TEXT').catch(() => {});
    await pool.query('ALTER TABLE notifications ADD COLUMN IF NOT EXISTS attachment_source TEXT').catch(() => {});
    await pool.query('ALTER TABLE notifications ADD COLUMN IF NOT EXISTS attachment_record_id INTEGER').catch(() => {});
    await pool.query('ALTER TABLE notifications ADD COLUMN IF NOT EXISTS attachment_count INTEGER').catch(() => {});
    console.log('ensureNotificationsTable: ok');
  } catch (e) {
    console.warn('ensureNotificationsTable:', e.message);
  }
}

const APP_RELEASE_MAX_BYTES = 100 * 1024 * 1024;
const APP_RELEASE_CHUNK_BYTES = 4 * 1024 * 1024;

async function notifyAppReleaseUpload(pool, { releaseId, versionLabel, fileName, sizeBytes, requesterEmail }) {
  const uploader = await pool.query(
    'SELECT id, name FROM users WHERE LOWER(TRIM(email)) = $1',
    [requesterEmail],
  );
  const uploaderId = uploader.rows.length ? parseInt(uploader.rows[0].id, 10) : null;
  const uploaderName = uploader.rows.length ? uploader.rows[0].name : requesterEmail;
  await notifyFileUpload(pool, uploaderId, uploaderName, {
    title: 'رفع نسخة تطبيق جديدة',
    body:
      `قام "${uploaderName}" برفع نسخة "${versionLabel}" (${fileName})\n` +
      `الحجم: ${Math.round(sizeBytes / (1024 * 1024))} ميجا — التنزيل من شاشة إصدارات التطبيق`,
    eventType: 'app_release_upload',
    attachmentSource: 'app_release',
    attachmentRecordId: releaseId,
    attachmentCount: 1,
  });
}

async function fetchLatestAppReleaseMeta() {
  const r = await pool.query(
    `SELECT id, version_label, file_name, size_bytes
     FROM app_releases
     ORDER BY version_code DESC, id DESC
     LIMIT 1`,
  );
  return r.rows.length > 0 ? r.rows[0] : null;
}

function parseAppVersionCode(versionLabel) {
  const digits = String(versionLabel || '').match(/\d+/g);
  if (!digits || digits.length === 0) return 0;
  const n = parseInt(digits.join(''), 10);
  return Number.isFinite(n) ? n : 0;
}

async function ensureAppReleaseTables() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS app_releases (
        id SERIAL PRIMARY KEY,
        version_label TEXT NOT NULL,
        version_code INTEGER NOT NULL,
        file_name TEXT NOT NULL,
        file_data TEXT NOT NULL,
        size_bytes BIGINT NOT NULL,
        uploaded_by_email TEXT NOT NULL,
        created_at TEXT NOT NULL
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS app_release_downloads (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        release_id INTEGER NOT NULL REFERENCES app_releases(id) ON DELETE CASCADE,
        downloaded_at TEXT NOT NULL,
        PRIMARY KEY (user_id, release_id)
      )
    `);
    await pool.query(
      'CREATE INDEX IF NOT EXISTS idx_app_release_downloads_release ON app_release_downloads(release_id)',
    ).catch(() => {});
    await pool.query(`
      CREATE TABLE IF NOT EXISTS app_release_upload_chunks (
        upload_id TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        chunk_data TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (upload_id, chunk_index)
      )
    `);
    console.log('ensureAppReleaseTables: ok');
  } catch (e) {
    console.warn('ensureAppReleaseTables:', e.message);
  }
}

async function ensureShopDarwingNotificationsTable() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS shop_darwing_notifications (
        id SERIAL PRIMARY KEY,
        recipient_user_id INTEGER NOT NULL REFERENCES users(id),
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        shop_drawing_id INTEGER,
        created_at TEXT NOT NULL,
        is_read BOOLEAN NOT NULL DEFAULT FALSE,
        read_at TEXT
      )
    `);
    await pool.query(
      'CREATE INDEX IF NOT EXISTS idx_shop_darwing_notifications_recipient_created ON shop_darwing_notifications(recipient_user_id, created_at DESC)',
    ).catch(() => {});
    await pool.query(
      'CREATE INDEX IF NOT EXISTS idx_shop_darwing_notifications_recipient_unread ON shop_darwing_notifications(recipient_user_id, is_read)',
    ).catch(() => {});
    console.log('ensureShopDarwingNotificationsTable: ok');
  } catch (e) {
    console.warn('ensureShopDarwingNotificationsTable:', e.message);
  }
}

const REPORTS_SYS_PRIMARY_ADMIN_EMAIL = PRIMARY_APP_ADMIN_EMAIL;
const REPORTS_SYS_MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const REPORTS_SYS_TYPES = ['تقرير معاينة', 'تقرير إثبات حالة', 'تقرير تلفيات', 'تقرير عطلة', 'استلام /معاينة خامات'];

async function ensureReportsSysTables() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS reports_sys (
        id SERIAL PRIMARY KEY,
        report_name TEXT NOT NULL,
        report_type TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        notes TEXT,
        status TEXT NOT NULL DEFAULT 'draft',
        created_by_user_id INTEGER NOT NULL REFERENCES users(id),
        created_by_user_name TEXT NOT NULL DEFAULT '',
        current_assignee_user_id INTEGER REFERENCES users(id),
        current_assignee_user_name TEXT,
        source_report_id INTEGER REFERENCES reports_sys(id),
        rejection_reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        archived_at TEXT,
        rejected_at TEXT
      )
    `);
    await pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_reports_sys_name_lower
      ON reports_sys (LOWER(TRIM(report_name)))
    `).catch(() => {});
    await pool.query(`
      CREATE TABLE IF NOT EXISTS reports_sys_attachments (
        id SERIAL PRIMARY KEY,
        report_id INTEGER NOT NULL REFERENCES reports_sys(id) ON DELETE CASCADE,
        file_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        data_base64 TEXT,
        size_bytes INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        storage_backend TEXT NOT NULL DEFAULT 'db',
        storage_key TEXT
      )
    `);
    try {
      await pool.query(`
        ALTER TABLE reports_sys_attachments
          ADD COLUMN IF NOT EXISTS storage_backend TEXT NOT NULL DEFAULT 'db'
      `);
      await pool.query(`
        ALTER TABLE reports_sys_attachments
          ADD COLUMN IF NOT EXISTS storage_key TEXT
      `);
      await pool.query(`
        ALTER TABLE reports_sys_attachments
          ALTER COLUMN data_base64 DROP NOT NULL
      `);
    } catch (e) {
      console.warn('ensureReportsSysTables attachment storage cols:', e.message);
    }
    await pool.query(`
      CREATE TABLE IF NOT EXISTS reports_sys_actions (
        id SERIAL PRIMARY KEY,
        report_id INTEGER NOT NULL REFERENCES reports_sys(id) ON DELETE CASCADE,
        actor_user_id INTEGER NOT NULL REFERENCES users(id),
        actor_user_name TEXT NOT NULL,
        action TEXT NOT NULL,
        comment TEXT,
        from_user_id INTEGER,
        to_user_id INTEGER,
        to_user_name TEXT,
        created_at TEXT NOT NULL
      )
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_reports_sys_assignee_status
      ON reports_sys (current_assignee_user_id, status)
    `).catch(() => {});
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_reports_sys_creator
      ON reports_sys (created_by_user_id, status)
    `).catch(() => {});
    await pool.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name = 'reports_sys' AND column_name = 'project_id'
        ) THEN
          ALTER TABLE reports_sys ADD COLUMN project_id INTEGER REFERENCES projects(id);
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name = 'reports_sys' AND column_name = 'project_name'
        ) THEN
          ALTER TABLE reports_sys ADD COLUMN project_name TEXT NOT NULL DEFAULT '';
        END IF;
      END $$
    `).catch(() => {});
    console.log('ensureReportsSysTables: ok');
  } catch (e) {
    console.warn('ensureReportsSysTables:', e.message);
  }
}

async function reportsSysStoreAttachmentBlob({
  reportId,
  fileName,
  mimeType,
  sizeBytes,
  dataBase64,
}) {
  const rawB64 = stripBase64Payload(dataBase64);
  const body = Buffer.from(rawB64, 'base64');
  if (isR2Configured()) {
    const key = `reports-sys/${reportId}/${crypto.randomUUID()}-${attachmentSafeFileSuffix(fileName)}`;
    await r2PutObject({
      key,
      body,
      contentType: mimeType || 'application/octet-stream',
    });
    return {
      storage_backend: 'r2',
      storage_key: key,
      data_base64: null,
      size_bytes: sizeBytes || body.length,
    };
  }
  return {
    storage_backend: 'db',
    storage_key: null,
    data_base64: rawB64,
    size_bytes: sizeBytes || body.length,
  };
}

async function reportsSysLoadAttachmentBase64(row) {
  if (String(row.storage_backend || 'db') === 'r2' && row.storage_key) {
    const buf = await r2GetObjectBuffer(row.storage_key);
    return buf.toString('base64');
  }
  return stripBase64Payload(row.data_base64 || '');
}

async function reportsSysDeleteAttachments(pool, reportId) {
  const existing = await pool.query(
    `SELECT storage_backend, storage_key FROM reports_sys_attachments WHERE report_id = $1`,
    [reportId],
  );
  for (const row of existing.rows) {
    await deleteAttachmentR2Object(row);
  }
  await pool.query('DELETE FROM reports_sys_attachments WHERE report_id = $1', [
    reportId,
  ]);
}

async function reportsSysInsertAttachment(pool, reportId, att, now) {
  const fileName = String(att.fileName ?? att.file_name ?? 'file').trim();
  const mimeType = String(
    att.mimeType ?? att.mime_type ?? 'application/octet-stream',
  );
  const dataBase64 = String(att.dataBase64 ?? att.data_base64 ?? '');
  const sizeBytes = parseInt(String(att.sizeBytes ?? att.size_bytes ?? '0'), 10);
  if (!dataBase64) return false;
  if (sizeBytes > REPORTS_SYS_MAX_ATTACHMENT_BYTES) {
    const err = new Error('attachment_too_large');
    err.code = 'attachment_too_large';
    throw err;
  }
  const stored = await reportsSysStoreAttachmentBlob({
    reportId,
    fileName,
    mimeType,
    sizeBytes,
    dataBase64,
  });
  await pool.query(
    `INSERT INTO reports_sys_attachments (
      report_id, file_name, mime_type, data_base64, size_bytes, created_at,
      storage_backend, storage_key
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      reportId,
      fileName,
      mimeType,
      stored.data_base64,
      stored.size_bytes,
      now,
      stored.storage_backend,
      stored.storage_key,
    ],
  );
  return true;
}

async function reportsSysNotifyPrimaryAdmin(pool, fields) {
  await runNotificationSafely('reportsSysNotifyPrimaryAdmin', async () => {
    const r = await pool.query(
      `SELECT id, role FROM users WHERE LOWER(TRIM(email)) = $1 LIMIT 1`,
      [REPORTS_SYS_PRIMARY_ADMIN_EMAIL.toLowerCase()],
    );
    if (r.rows.length === 0) return;
    const admin = r.rows[0];
    const now = new Date().toISOString();
    await pool.query(
      `INSERT INTO notifications (
        recipient_user_id, recipient_role, title, body, event_type,
        actor_user_id, actor_user_name, project_name, created_at, is_read
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, FALSE)`,
      [
        parseInt(admin.id, 10),
        String(admin.role || 'app_admin'),
        fields.title,
        fields.body,
        fields.eventType ?? fields.event_type ?? 'reports_sys',
        fields.actorUserId ?? fields.actor_user_id ?? null,
        fields.actorUserName ?? fields.actor_user_name ?? null,
        fields.reportName ?? fields.report_name ?? null,
        now,
      ],
    );
  });
}

async function reportsSysNotifyUser(pool, userId, fields) {
  await runNotificationSafely('reportsSysNotifyUser', async () => {
    const u = await pool.query('SELECT id, role FROM users WHERE id = $1', [userId]);
    if (u.rows.length === 0) return;
    const row = u.rows[0];
    const now = new Date().toISOString();
    await pool.query(
      `INSERT INTO notifications (
        recipient_user_id, recipient_role, title, body, event_type,
        actor_user_id, actor_user_name, project_name, created_at, is_read
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, FALSE)`,
      [
        parseInt(userId, 10),
        String(row.role || 'site_engineer'),
        fields.title,
        fields.body,
        fields.eventType ?? fields.event_type ?? 'reports_sys',
        fields.actorUserId ?? fields.actor_user_id ?? null,
        fields.actorUserName ?? fields.actor_user_name ?? null,
        fields.reportName ?? fields.report_name ?? null,
        now,
      ],
    );
  });
}

function reportsSysMapRow(row, attachments = [], actions = [], reviewers = []) {
  return {
    id: parseInt(row.id, 10),
    report_name: row.report_name,
    report_type: row.report_type,
    summary: row.summary || '',
    notes: row.notes || '',
    status: row.status,
    created_by_user_id: parseInt(row.created_by_user_id, 10),
    created_by_user_name: row.created_by_user_name || '',
    current_assignee_user_id: row.current_assignee_user_id != null
      ? parseInt(row.current_assignee_user_id, 10)
      : null,
    current_assignee_user_name: row.current_assignee_user_name || null,
    source_report_id: row.source_report_id != null ? parseInt(row.source_report_id, 10) : null,
    project_id: row.project_id != null ? parseInt(row.project_id, 10) : null,
    project_name: row.project_name || '',
    rejection_reason: row.rejection_reason || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    archived_at: row.archived_at || null,
    rejected_at: row.rejected_at || null,
    attachments,
    actions,
    reviewers,
  };
}

async function reportsSysLoadDetail(pool, reportId) {
  const r = await pool.query('SELECT * FROM reports_sys WHERE id = $1', [reportId]);
  if (r.rows.length === 0) return null;
  const row = r.rows[0];
  const att = await pool.query(
    `SELECT id, file_name, mime_type, size_bytes, created_at
     FROM reports_sys_attachments WHERE report_id = $1 ORDER BY id`,
    [reportId],
  );
  const act = await pool.query(
    `SELECT * FROM reports_sys_actions WHERE report_id = $1 ORDER BY created_at ASC, id ASC`,
    [reportId],
  );
  const reviewers = act.rows
    .filter((a) => ['forward', 'archive', 'submit', 'resubmit'].includes(String(a.action)))
    .map((a) => ({
      user_id: parseInt(a.actor_user_id, 10),
      user_name: a.actor_user_name,
      reviewed_at: a.created_at,
      action: a.action,
    }));
  const attachments = att.rows.map((a) => ({
    id: parseInt(a.id, 10),
    file_name: a.file_name,
    mime_type: a.mime_type,
    size_bytes: parseInt(a.size_bytes, 10),
    created_at: a.created_at,
  }));
  const actions = act.rows.map((a) => ({
    id: parseInt(a.id, 10),
    actor_user_id: parseInt(a.actor_user_id, 10),
    actor_user_name: a.actor_user_name,
    action: a.action,
    comment: a.comment || null,
    from_user_id: a.from_user_id != null ? parseInt(a.from_user_id, 10) : null,
    to_user_id: a.to_user_id != null ? parseInt(a.to_user_id, 10) : null,
    to_user_name: a.to_user_name || null,
    created_at: a.created_at,
  }));
  return reportsSysMapRow(row, attachments, actions, reviewers);
}

async function reportsSysResolveProject(pool, body, fallbackRow = null) {
  const rawId = body?.projectId ?? body?.project_id;
  const rawName = body?.projectName ?? body?.project_name
    ?? body?.customProjectName ?? body?.custom_project_name;
  const isOther = rawId == null
    || String(rawId).trim() === ''
    || String(rawId).trim() === '-1'
    || String(rawId).trim().toLowerCase() === 'other';
  if (isOther) {
    const name = String(rawName ?? fallbackRow?.project_name ?? '').trim();
    if (!name) return { error: 'project_name_required' };
    return { project_id: null, project_name: name };
  }
  const projectId = parseInt(String(rawId), 10);
  if (Number.isNaN(projectId)) return { error: 'invalid_project' };
  const pr = await pool.query('SELECT id, name FROM projects WHERE id = $1', [projectId]);
  if (pr.rows.length === 0) return { error: 'project_not_found' };
  return {
    project_id: projectId,
    project_name: String(pr.rows[0].name || '').trim(),
  };
}

async function reportsSysInsertAction(pool, fields) {
  const now = new Date().toISOString();
  await pool.query(
    `INSERT INTO reports_sys_actions (
      report_id, actor_user_id, actor_user_name, action, comment,
      from_user_id, to_user_id, to_user_name, created_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      fields.reportId,
      fields.actorUserId,
      fields.actorUserName,
      fields.action,
      fields.comment || null,
      fields.fromUserId ?? null,
      fields.toUserId ?? null,
      fields.toUserName ?? null,
      now,
    ],
  );
  return now;
}

function reportsSysAssigneeActedAfterLastSend(actions) {
  const list = Array.isArray(actions) ? actions : [];
  const outbound = new Set(['submit', 'resubmit', 'creator_edit_resubmit']);
  const reviewer = new Set(['forward', 'return', 'reject', 'archive']);
  let lastSend = -1;
  for (let i = 0; i < list.length; i++) {
    if (outbound.has(String(list[i].action || ''))) lastSend = i;
  }
  if (lastSend < 0) return true;
  for (let i = lastSend + 1; i < list.length; i++) {
    if (reviewer.has(String(list[i].action || ''))) return true;
  }
  return false;
}

async function reportsSysLoadActions(pool, reportId) {
  const act = await pool.query(
    `SELECT action FROM reports_sys_actions WHERE report_id = $1 ORDER BY created_at ASC, id ASC`,
    [reportId],
  );
  return act.rows;
}

function reportsSysCanViewActivityLog(role, email) {
  const r = String(role || '').trim();
  const e = String(email || '').trim().toLowerCase();
  return r === 'operation_manager'
    || (r === 'app_admin' && e === REPORTS_SYS_PRIMARY_ADMIN_EMAIL.toLowerCase());
}

function reportsSysHasFullAccess(role) {
  const r = String(role || '').trim();
  return r === 'app_admin'
    || r === 'sub_admin'
    || r === 'operation_manager'
    || isSemLikeRole(r)
    || r === 'general_supervisor'
    || r === 'document_controller';
}

async function reportsSysCanArchive(role, email) {
  return reportsSysHasFullAccess(role);
}

function reportsSysAppendTextSearch(sql, params, q) {
  const term = String(q || '').trim().toLowerCase();
  if (!term) return { sql, params };
  const like = `%${term}%`;
  const idx = params.length + 1;
  return {
    sql: `${sql} AND (
      LOWER(report_name) LIKE $${idx}
      OR LOWER(COALESCE(project_name, '')) LIKE $${idx}
      OR LOWER(summary) LIKE $${idx}
    )`,
    params: [...params, like],
  };
}

async function ensureWithdrawalRequestsTable() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS withdrawal_requests (
        id SERIAL PRIMARY KEY,
        project_id INTEGER NOT NULL REFERENCES projects(id),
        location_id INTEGER NOT NULL REFERENCES project_locations(id),
        phase TEXT NOT NULL DEFAULT 'first_fix',
        engineer_user_id INTEGER NOT NULL REFERENCES users(id),
        engineer_user_name TEXT NOT NULL,
        location_path_label TEXT NOT NULL DEFAULT '',
        sem_status TEXT NOT NULL DEFAULT 'pending',
        om_status TEXT NOT NULL DEFAULT 'pending',
        sem_reason TEXT,
        om_reason TEXT,
        sem_responded_at TEXT,
        om_responded_at TEXT,
        overall_status TEXT NOT NULL DEFAULT 'pending',
        fulfilled_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    await pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_withdrawal_req_active_unique
      ON withdrawal_requests (location_id, phase)
      WHERE fulfilled_at IS NULL AND overall_status IN ('pending', 'approved')
    `).catch(() => {});
    console.log('ensureWithdrawalRequestsTable: ok');
  } catch (e) {
    console.warn('ensureWithdrawalRequestsTable:', e.message);
  }
}

const withdrawalFormatSubmittedAt = formatArDateTimeEgypt;

function wrBuildSemNewRequestBody(engName, projectName, pathLabel, requestId, createdAtIso) {
  return (
    `طلب من "${engName}" — مشروع "${projectName}" — موقع: ${pathLabel || '—'}\n` +
    `رقم الطلب: ${requestId}\n` +
    `تاريخ ووقت الإرسال: ${withdrawalFormatSubmittedAt(createdAtIso)}`
  );
}

function wrBuildOmRequestBody(engName, projectName, pathLabel, requestId, createdAtIso, semApprovedAtIso) {
  return (
    `قام المهندس "${engName}"\n` +
    `بطلب سحب — مشروع "${projectName}" — موقع: ${pathLabel || '—'}\n` +
    `رقم الطلب: ${requestId}\n` +
    `تاريخ ووقت الإرسال: ${withdrawalFormatSubmittedAt(createdAtIso)}\n\n` +
    `وافق مدير المشروعات على الطلب — ${withdrawalFormatSubmittedAt(semApprovedAtIso)}`
  );
}

const WITHDRAWAL_PERMIT_MIN_IMAGES = 1;
const WITHDRAWAL_PERMIT_MAX_IMAGES = 2;

/// يتحقق من أذن صرف/تسليم مرفق مع سحب الخامات ويعيد مصفوفة الصور، أو null إن كان غير صالح.
/// الواجهة تفرض هذا الشرط منذ البداية، وهذا يمنع تجاوزه بطلب مباشر إلى الخادم.
function withdrawalParsePermitImages(raw) {
  let list = raw;
  if (typeof list === 'string') {
    const s = list.trim();
    if (!s) return null;
    try {
      list = JSON.parse(s);
    } catch (_) {
      return null;
    }
  }
  if (!Array.isArray(list)) return null;
  const images = list
    .map((v) => String(v ?? '').trim())
    .filter((v) => v.startsWith('data:'));
  if (
    images.length < WITHDRAWAL_PERMIT_MIN_IMAGES ||
    images.length > WITHDRAWAL_PERMIT_MAX_IMAGES ||
    images.length !== list.length
  ) {
    return null;
  }
  return images;
}

/// مصفوفة أذن الصرف المخزّنة: data URL قديم أو مرجع R2 JSON.
function withdrawalParseStoredPermitArray(raw) {
  if (raw == null) return [];
  const list = Array.isArray(raw)
    ? raw
    : (() => {
        const s = String(raw).trim();
        if (!s) return [];
        try {
          const parsed = JSON.parse(s);
          return Array.isArray(parsed) ? parsed : [];
        } catch (_) {
          return [];
        }
      })();
  return list
    .map((v) => (v && typeof v === 'object' ? JSON.stringify(v) : String(v ?? '').trim()))
    .filter(Boolean);
}

async function withdrawalExpandPermitImagesJson(raw) {
  const items = withdrawalParseStoredPermitArray(raw);
  if (items.length === 0) return '[]';
  const urls = [];
  for (const item of items) {
    try {
      const dataUrl = await loadInlineBlobToDataUrl(item);
      if (dataUrl) urls.push(dataUrl);
    } catch (e) {
      console.warn('withdrawalExpandPermitImagesJson:', e && e.message ? e.message : e);
    }
  }
  return JSON.stringify(urls);
}

async function withdrawalRowToJson(row) {
  return {
    id: parseInt(row.id),
    location_id: parseInt(row.location_id),
    phase: row.phase || 'first_fix',
    user_id: parseInt(row.user_id),
    user_name: row.user_name,
    created_at: row.created_at,
    disbursement_permit_images_json: await withdrawalExpandPermitImagesJson(
      row.disbursement_permit_images_json,
    ),
    delivery_permit_images_json: await withdrawalExpandPermitImagesJson(
      row.delivery_permit_images_json,
    ),
  };
}

async function withdrawalDeletePermitBlobs(row) {
  if (!row) return;
  await deleteInlineBlobListIfR2(
    withdrawalParseStoredPermitArray(row.disbursement_permit_images_json),
  );
  await deleteInlineBlobListIfR2(
    withdrawalParseStoredPermitArray(row.delivery_permit_images_json),
  );
}

async function withdrawalInsertNotificationsForRoles(pool, roles, fields) {
  const title = fields.title;
  const body = fields.body;
  const eventType = fields.eventType ?? fields.event_type;
  const actorUserId = fields.actorUserId ?? fields.actor_user_id ?? null;
  const actorUserName = fields.actorUserName ?? fields.actor_user_name ?? null;
  const projectName = fields.projectName ?? fields.project_name ?? null;
  const withdrawalRequestId = fields.withdrawalRequestId ?? fields.withdrawal_request_id ?? null;
  const actionTakenAt = fields.actionTakenAt ?? fields.action_taken_at ?? null;
  const attachmentSource = fields.attachmentSource ?? fields.attachment_source ?? null;
  const attachmentRecordId = fields.attachmentRecordId ?? fields.attachment_record_id ?? null;
  const attachmentCount = fields.attachmentCount ?? fields.attachment_count ?? null;
  const now = new Date().toISOString();
  const muteAttendanceWorkPlan = isAttendanceOrWorkPlanEventType(eventType);
  const muteAttendanceTodayTomorrow = isAttendanceOrTodayTomorrowPlanEventType(eventType);
  await pool.query(
    `INSERT INTO notifications (
      recipient_user_id, recipient_role, title, body, event_type,
      actor_user_id, actor_user_name, project_name, created_at, is_read,
      withdrawal_request_id, action_taken_at,
      attachment_source, attachment_record_id, attachment_count
    )
    SELECT id, role, $1, $2, $3, $4, $5, $6, $7, FALSE, $8, $9, $10, $11, $12
    FROM users
    WHERE role = ANY($13::text[])
      AND NOT (
        $14::boolean
        AND LOWER(TRIM(email)) = ANY($15::text[])
      )
      AND NOT (
        $16::boolean
        AND LOWER(TRIM(email)) = ANY($17::text[])
      )`,
    [
      title, body, eventType, actorUserId, actorUserName, projectName, now,
      withdrawalRequestId, actionTakenAt,
      attachmentSource, attachmentRecordId, attachmentCount,
      roles,
      muteAttendanceWorkPlan,
      mutedAttendanceWorkPlanEmailsLower(),
      muteAttendanceTodayTomorrow,
      mutedAttendanceTodayTomorrowPlanEmailsLower(),
    ]
  );
}

async function wrAppendAndMarkActionTaken(pool, { withdrawalRequestId, recipientRole, appendLine }) {
  const now = new Date().toISOString();
  const r = await pool.query(
    `SELECT id, body FROM notifications
     WHERE withdrawal_request_id = $1 AND recipient_role = $2 AND action_taken_at IS NULL`,
    [withdrawalRequestId, recipientRole]
  );
  for (const row of r.rows) {
    const newBody = `${row.body}\n${appendLine}`;
    await pool.query(
      'UPDATE notifications SET body = $1, action_taken_at = $2 WHERE id = $3',
      [newBody, now, row.id]
    );
  }
}

async function wrAppendToWithdrawalNotification(pool, { withdrawalRequestId, recipientRole, appendLine }) {
  const r = await pool.query(
    `SELECT id, body FROM notifications
     WHERE withdrawal_request_id = $1 AND recipient_role = $2`,
    [withdrawalRequestId, recipientRole]
  );
  for (const row of r.rows) {
    await pool.query('UPDATE notifications SET body = $1 WHERE id = $2', [`${row.body}\n${appendLine}`, row.id]);
  }
}

async function withdrawalNotifyEngineer(pool, engineerUserId, fields) {
  const u = await pool.query('SELECT role FROM users WHERE id = $1', [engineerUserId]);
  const role = u.rows.length ? String(u.rows[0].role || 'site_engineer') : 'site_engineer';
  const title = fields.title;
  const body = fields.body;
  const eventType = fields.eventType ?? fields.event_type;
  const actorUserId = fields.actorUserId ?? fields.actor_user_id ?? null;
  const actorUserName = fields.actorUserName ?? fields.actor_user_name ?? null;
  const projectName = fields.projectName ?? fields.project_name ?? null;
  const withdrawalRequestId = fields.withdrawalRequestId ?? fields.withdrawal_request_id ?? null;
  const now = new Date().toISOString();
  await pool.query(
    `INSERT INTO notifications (
      recipient_user_id, recipient_role, title, body, event_type,
      actor_user_id, actor_user_name, project_name, created_at, is_read,
      withdrawal_request_id, action_taken_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, FALSE, $10, $11)`,
    [
      engineerUserId,
      role,
      title,
      body,
      eventType,
      actorUserId,
      actorUserName,
      projectName,
      now,
      withdrawalRequestId,
      // إشعار المهندس ليس بانتظار قرار منه، فيُختم فوراً ليبقى قابلاً للحذف.
      withdrawalRequestId != null ? now : null,
    ]
  );
}

async function notifyAppAdmins(pool, fields) {
  await runNotificationSafely('notifyAppAdmins', async () => {
    await withdrawalInsertNotificationsForRoles(pool, ['app_admin'], fields);
  });
}

async function fetchUserRole(pool, userId, req) {
  const id = parseInt(userId, 10);
  if (Number.isNaN(id)) return null;
  const r = await pool.query('SELECT id, email, role FROM users WHERE id = $1', [id]);
  if (!r.rows.length) return null;
  const user = applyViewAsToUser(r.rows[0], req);
  return String(user.role || '');
}

function formatDateYmd(value) {
  if (!value) return '';
  const s = String(value);
  return s.length >= 10 ? s.slice(0, 10) : s;
}

function serverLocalDateYmd(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function classifyPlanDay(reportDatetime) {
  const d = formatDateYmd(reportDatetime);
  const today = serverLocalDateYmd();
  const tomorrowDate = new Date();
  tomorrowDate.setDate(tomorrowDate.getDate() + 1);
  const tomorrow = serverLocalDateYmd(tomorrowDate);
  if (d === tomorrow) return 'tomorrow';
  if (d === today) return 'today';
  return 'other';
}

async function runNotificationSafely(label, fn) {
  try {
    await fn();
  } catch (e) {
    console.warn(`${label}:`, e.message);
  }
}

/// مستقبلو إشعارات رفع الملفات: مسؤول التطبيق ومدير العمليات ومدير المشروعات.
const FILE_UPLOAD_NOTIFY_ROLES = ['app_admin', 'operation_manager', 'site_engineer_manager', 'projects_manager'];

/// لا يستقبلون إشعارات الحضور/الانصراف وكل إشعارات خطط العمل (بريد محدد).
/// على الإنتاج الحساب مخزَّن كـ email=abdelrhman؛ محليًا قد يكون العنوان الكامل.
const MUTE_ATTENDANCE_WORK_PLAN_EMAILS = [
  'abdelrhmanellaithy828@gmail.com',
  'abdelrhman',
];

/// لا يستقبلون إشعارات الحضور/الانصراف وخطط اليوم/الغد فقط (Shams / Operation Manager).
/// قرار الغرامة بعد التأجيل يبقى واصلًا.
/// على الإنتاج الحساب مخزَّن كـ email=shams؛ محليًا قد يكون العنوان الكامل.
const MUTE_ATTENDANCE_TODAY_TOMORROW_PLAN_EMAILS = [
  'islam.shams2050@gmail.com',
  'shams',
];

function isAttendanceEventType(eventType) {
  const t = String(eventType || '').trim().toLowerCase();
  if (!t) return false;
  return t.startsWith('attendance') || t.includes('attendance');
}

function isTodayOrTomorrowWorkPlanEventType(eventType) {
  const t = String(eventType || '').trim().toLowerCase();
  if (!t) return false;
  return t.includes('today_work_plan') || t.includes('tomorrow_work_plan');
}

function isAttendanceOrTodayTomorrowPlanEventType(eventType) {
  return isAttendanceEventType(eventType) || isTodayOrTomorrowWorkPlanEventType(eventType);
}

function isAttendanceOrWorkPlanEventType(eventType) {
  const t = String(eventType || '').trim().toLowerCase();
  if (!t) return false;
  return (
    isAttendanceEventType(eventType) ||
    t.startsWith('work_plan') ||
    t.includes('work_plan') ||
    isTodayOrTomorrowWorkPlanEventType(eventType)
  );
}

function mutedAttendanceWorkPlanEmailsLower() {
  return MUTE_ATTENDANCE_WORK_PLAN_EMAILS.map((e) =>
    String(e || '').trim().toLowerCase(),
  ).filter(Boolean);
}

function mutedAttendanceTodayTomorrowPlanEmailsLower() {
  return MUTE_ATTENDANCE_TODAY_TOMORROW_PLAN_EMAILS.map((e) =>
    String(e || '').trim().toLowerCase(),
  ).filter(Boolean);
}

function mutedAttendanceInsertEmailsLower() {
  return [
    ...mutedAttendanceWorkPlanEmailsLower(),
    ...mutedAttendanceTodayTomorrowPlanEmailsLower(),
  ];
}

async function shouldHideAttendanceTodayTomorrowForUserId(pool, userId) {
  const r = await pool.query('SELECT email FROM users WHERE id = $1', [userId]);
  const email = String(r.rows[0]?.email || '').trim().toLowerCase();
  return mutedAttendanceTodayTomorrowPlanEmailsLower().includes(email);
}

function sqlHideAttendanceTodayTomorrow({ paramOffset = 1 } = {}) {
  return {
    sql:
      ` AND NOT (` +
      `$${paramOffset}::boolean AND (` +
      `event_type ILIKE '%attendance%' OR event_type ILIKE '%today_work_plan%' OR event_type ILIKE '%tomorrow_work_plan%'` +
      `)` +
      `)`,
    paramsFromFlag: (hide) => [!!hide],
  };
}

/// إشعار موحّد لأي رفع ملف في التطبيق. `attachmentSource` + `attachmentRecordId`
/// هما ما يسمح للواجهة بفتح المرفقات مباشرة من الإشعار عبر /attachments.
async function notifyFileUpload(pool, userId, userName, details) {
  await runNotificationSafely('notifyFileUpload', async () => {
    await withdrawalInsertNotificationsForRoles(pool, FILE_UPLOAD_NOTIFY_ROLES, {
      title: details.title || 'رفع ملف',
      body: details.body,
      eventType: details.eventType ?? details.event_type,
      actorUserId: userId ?? null,
      actorUserName: userName ?? null,
      projectName: details.projectName ?? details.project_name ?? null,
      attachmentSource: details.attachmentSource ?? null,
      attachmentRecordId: details.attachmentRecordId ?? null,
      attachmentCount: details.attachmentCount ?? null,
    });
  });
}

/// إشعار رفع صورة مرجعية من شاشات الإدارة (وحدات / خامات مباني / Cutlists).
/// هذه الشاشات لم تكن ترسل هوية الرافع، فيُستخرج الاسم من userId عند غيابه.
async function notifyAssetImageUpload(pool, body, { source, recordId, label, itemName }) {
  const rawUserId = body?.userId ?? body?.user_id;
  const userId = rawUserId != null ? parseInt(String(rawUserId), 10) : null;
  let userName = String(body?.userName ?? body?.user_name ?? '').trim();
  if (!userName && Number.isInteger(userId)) {
    const r = await pool.query('SELECT name FROM users WHERE id = $1', [userId]);
    userName = r.rows.length ? String(r.rows[0].name || '') : '';
  }
  const actor = userName || 'أحد المستخدمين';
  const target = String(itemName || '').trim();
  await notifyFileUpload(pool, Number.isInteger(userId) ? userId : null, userName || null, {
    title: `رفع ${label}`,
    body:
      `قام "${actor}" برفع ${label}${target ? ` لـ "${target}"` : ''}\n` +
      `رقم السجل: ${recordId}`,
    eventType: 'asset_image_upload',
    attachmentSource: source,
    attachmentRecordId: recordId,
    attachmentCount: 1,
  });
}

async function notifyAppAdminsIfSiteEngineer(pool, userId, fields) {
  const role = await fetchUserRole(pool, userId);
  if (role !== 'site_engineer') return;
  await notifyAppAdmins(pool, fields);
}

/// أسماء مرفقات داخلية يستخدمها التقرير المفصل لحفظ نصوص، لا تُحسب كملفات مرفوعة.
const DETAILED_REPORT_METADATA_ATTACHMENT_NAMES = new Set([
  '__executed_today_summary__',
  '__manual_work_locations__',
]);

/// خطة العمل لم تعد تقبل صور/ملفات مستخدم (حتى من عميل قديم).
/// يُبقى فقط مرفقات الـ metadata الداخلية داخل attachments_json.
function sanitizeDetailedReportAttachments(attachments) {
  if (!Array.isArray(attachments)) return [];
  return attachments.filter(
    (a) =>
      a &&
      typeof a === 'object' &&
      DETAILED_REPORT_METADATA_ATTACHMENT_NAMES.has(String(a.name ?? '')),
  );
}

function attachmentsJsonForDetailedReport(attachments) {
  const kept = sanitizeDetailedReportAttachments(attachments);
  return kept.length > 0 ? JSON.stringify(kept) : null;
}

async function notifyAppAdminsWorkPlanSaved(pool, {
  userId,
  userName,
  projectName,
  reportDatetime,
  isUpdate = false,
  noWorkPlan = false,
  summary = null,
}) {
  const role = await fetchUserRole(pool, userId);
  const canNotify =
    role === 'site_engineer' ||
    (noWorkPlan && role === 'general_supervisor');
  if (!canNotify) return;
  const proj = String(projectName || '').trim() || 'غير محدد';
  if (noWorkPlan) {
    const reason = String(summary || '').trim() || 'بدون توضيح';
    await notifyAppAdmins(pool, {
      title: 'تنبيه — لا توجد خطة عمل للغد',
      body:
        `قام "${userName}" بعدم وجود خطة عمل للغد\n` +
        `السبب: ${reason}\n` +
        `المشروع: "${proj}"\n` +
        `تاريخ الخطة: ${formatDateYmd(reportDatetime)}`,
      eventType: 'tomorrow_work_plan_none',
      actorUserId: userId,
      actorUserName: userName,
      projectName: projectName || null,
    });
    return;
  }
  if (role !== 'site_engineer') return;
  const dayKind = classifyPlanDay(reportDatetime);
  let planLabel;
  let eventType;
  if (dayKind === 'tomorrow') {
    planLabel = 'خطة عمل الغد';
    eventType = isUpdate ? 'tomorrow_work_plan_updated' : 'tomorrow_work_plan_created';
  } else if (dayKind === 'today') {
    planLabel = 'خطة عمل اليوم';
    eventType = isUpdate ? 'today_work_plan_updated' : 'today_work_plan_saved';
  } else {
    planLabel = `خطة عمل (${formatDateYmd(reportDatetime)})`;
    eventType = isUpdate ? 'work_plan_updated' : 'work_plan_saved';
  }
  const action = isUpdate ? 'عدّل' : 'حفظ';
  await notifyAppAdmins(pool, {
    title: `تنبيه — ${planLabel}`,
    body:
      `قام "${userName}" ب${action} ${planLabel} بمشروع "${proj}"\n` +
      `تاريخ الخطة: ${formatDateYmd(reportDatetime)}`,
    eventType,
    actorUserId: userId,
    actorUserName: userName,
    projectName: projectName || null,
  });
  // مرفقات ملفات خطة العمل أُلغيت — لا إشعار work_plan_attachment حتى لو أرسل عميل قديم ملفات.
}

const MS_SD_MAX_FILE_BYTES = 5 * 1024 * 1024;

function _estimateBase64PayloadBytes(dataUrl) {
  let b64 = String(dataUrl || '').trim();
  if (!b64) return 0;
  if (b64.startsWith('data:')) {
    const idx = b64.indexOf(',');
    if (idx >= 0) b64 = b64.slice(idx + 1);
  }
  return Math.floor((b64.length * 3) / 4);
}

function _normalizeMsSdFileData(fileMime, fileData) {
  let mime = String(fileMime || '').trim();
  let data = String(fileData || '').trim();
  if (!data) return { mime, data };
  if (!data.startsWith('data:')) {
    data = `data:${mime || 'application/octet-stream'};base64,${data}`;
  } else if (!mime) {
    const m = /^data:([^;]+);/i.exec(data);
    if (m) mime = m[1];
  }
  return { mime, data };
}

function _isPrimaryAppAdminEmail(email, req) {
  return primaryAdminPowersActive(email, req);
}

async function ensureMsSdTables() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS ms_sd_records (
        id SERIAL PRIMARY KEY,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        user_name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('ms', 'sd')),
        record_name TEXT NOT NULL,
        notes TEXT,
        created_at TEXT NOT NULL
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS ms_sd_attachments (
        id SERIAL PRIMARY KEY,
        record_id INTEGER NOT NULL REFERENCES ms_sd_records(id) ON DELETE CASCADE,
        file_name TEXT NOT NULL,
        file_mime TEXT NOT NULL,
        file_data TEXT NOT NULL,
        created_at TEXT NOT NULL
      )
    `);
    await pool.query(
      'CREATE INDEX IF NOT EXISTS idx_ms_sd_records_project_kind ON ms_sd_records(project_id, kind)',
    ).catch(() => {});
    await pool.query(
      'CREATE INDEX IF NOT EXISTS idx_ms_sd_attachments_record_id ON ms_sd_attachments(record_id)',
    ).catch(() => {});
    await pool.query(`
      ALTER TABLE ms_sd_attachments
        ADD COLUMN IF NOT EXISTS storage_backend TEXT NOT NULL DEFAULT 'db'
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE ms_sd_attachments
        ADD COLUMN IF NOT EXISTS storage_key TEXT
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE ms_sd_attachments
        ADD COLUMN IF NOT EXISTS size_bytes BIGINT
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE ms_sd_attachments
        ALTER COLUMN file_data DROP NOT NULL
    `).catch(() => {});
    console.log('ensureMsSdTables: ok');
  } catch (e) {
    console.warn('ensureMsSdTables:', e.message);
  }
}

async function ensureMosItpTables() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS mos_itp_records (
        id SERIAL PRIMARY KEY,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        user_name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('mos', 'itp')),
        record_name TEXT NOT NULL,
        notes TEXT,
        created_at TEXT NOT NULL
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS mos_itp_attachments (
        id SERIAL PRIMARY KEY,
        record_id INTEGER NOT NULL REFERENCES mos_itp_records(id) ON DELETE CASCADE,
        file_name TEXT NOT NULL,
        file_mime TEXT NOT NULL,
        file_data TEXT NOT NULL,
        created_at TEXT NOT NULL
      )
    `);
    await pool.query(
      'CREATE INDEX IF NOT EXISTS idx_mos_itp_records_project_kind ON mos_itp_records(project_id, kind)',
    ).catch(() => {});
    await pool.query(
      'CREATE INDEX IF NOT EXISTS idx_mos_itp_attachments_record_id ON mos_itp_attachments(record_id)',
    ).catch(() => {});
    await pool.query(`
      ALTER TABLE mos_itp_attachments
        ADD COLUMN IF NOT EXISTS storage_backend TEXT NOT NULL DEFAULT 'db'
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE mos_itp_attachments
        ADD COLUMN IF NOT EXISTS storage_key TEXT
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE mos_itp_attachments
        ADD COLUMN IF NOT EXISTS size_bytes BIGINT
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE mos_itp_attachments
        ALTER COLUMN file_data DROP NOT NULL
    `).catch(() => {});
    console.log('ensureMosItpTables: ok');
  } catch (e) {
    console.warn('ensureMosItpTables:', e.message);
  }
}

async function ensureIrMirUploadsTable() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS ir_mir_uploads (
        id SERIAL PRIMARY KEY,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        user_name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('mir', 'ir')),
        mir_name TEXT,
        location_id INTEGER REFERENCES project_locations(id) ON DELETE CASCADE,
        phase TEXT,
        file_name TEXT NOT NULL,
        file_mime TEXT NOT NULL,
        file_data TEXT NOT NULL,
        notes TEXT,
        created_at TEXT NOT NULL
      )
    `);
    await pool.query(
      'CREATE INDEX IF NOT EXISTS idx_ir_mir_project_kind ON ir_mir_uploads(project_id, kind)',
    ).catch(() => {});
    await pool.query(
      'CREATE INDEX IF NOT EXISTS idx_ir_mir_location_phase ON ir_mir_uploads(location_id, phase)',
    ).catch(() => {});
    await pool.query(`
      ALTER TABLE ir_mir_uploads
        ADD COLUMN IF NOT EXISTS storage_backend TEXT NOT NULL DEFAULT 'db'
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE ir_mir_uploads
        ADD COLUMN IF NOT EXISTS storage_key TEXT
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE ir_mir_uploads
        ADD COLUMN IF NOT EXISTS size_bytes BIGINT
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE ir_mir_uploads
        ALTER COLUMN file_data DROP NOT NULL
    `).catch(() => {});
    console.log('ensureIrMirUploadsTable: ok');
  } catch (e) {
    console.warn('ensureIrMirUploadsTable:', e.message);
  }
}

function attachmentSafeFileSuffix(name) {
  const base = String(name || 'file').replace(/[^a-zA-Z0-9._-]+/g, '_');
  return base.slice(0, 80) || 'file';
}

async function storeModuleAttachmentBlob({
  keyPrefix,
  ownerId,
  fileName,
  fileMime,
  fileData,
}) {
  const rawB64 = stripBase64Payload(fileData);
  const body = Buffer.from(rawB64, 'base64');
  if (isR2Configured()) {
    const key = `${keyPrefix}/${ownerId}/${crypto.randomUUID()}-${attachmentSafeFileSuffix(fileName)}`;
    await r2PutObject({
      key,
      body,
      contentType: fileMime || 'application/octet-stream',
    });
    return {
      storage_backend: 'r2',
      storage_key: key,
      file_data: null,
      size_bytes: body.length,
    };
  }
  const asDataUrl = String(fileData || '').trim().startsWith('data:')
    ? String(fileData).trim()
    : `data:${fileMime || 'application/octet-stream'};base64,${rawB64}`;
  return {
    storage_backend: 'db',
    storage_key: null,
    file_data: asDataUrl,
    size_bytes: body.length,
  };
}

async function irMirStoreFileBlob({ projectId, fileName, fileMime, fileData }) {
  return storeModuleAttachmentBlob({
    keyPrefix: 'ir-mir',
    ownerId: projectId,
    fileName,
    fileMime,
    fileData,
  });
}

async function loadAttachmentFileDataUrl(row) {
  const backend = String(row.storage_backend || 'db');
  const mime = String(row.file_mime || 'application/octet-stream');
  if (backend === 'r2' && row.storage_key) {
    const buf = await r2GetObjectBuffer(row.storage_key);
    return `data:${mime};base64,${buf.toString('base64')}`;
  }
  const raw = String(row.file_data || '').trim();
  if (!raw) return '';
  if (raw.startsWith('data:')) return raw;
  return `data:${mime};base64,${stripBase64Payload(raw)}`;
}

async function irMirLoadFileDataUrl(row) {
  return loadAttachmentFileDataUrl(row);
}

function attachmentSizeBytesSql(alias = '') {
  const p = alias ? `${alias}.` : '';
  return `COALESCE(
    ${p}size_bytes,
    CASE
      WHEN ${p}file_data IS NULL OR length(${p}file_data) = 0 THEN 0
      ELSE (length(${p}file_data) * 3 / 4)::bigint
    END
  )`;
}

function irMirSizeBytesSql(alias = '') {
  return attachmentSizeBytesSql(alias);
}

async function deleteAttachmentR2Object(row) {
  if (String(row?.storage_backend || '') === 'r2' && row.storage_key) {
    await r2DeleteObject(row.storage_key);
  }
}

async function purgeChildAttachmentsR2(pool, childTable, recordId) {
  const r = await pool.query(
    `SELECT storage_backend, storage_key FROM ${childTable} WHERE record_id = $1`,
    [recordId],
  );
  for (const row of r.rows) {
    await deleteAttachmentR2Object(row);
  }
}


function _extractUserContext(req) {
  if (req.authUser) {
    return { userId: req.authUser.id, userName: req.authUser.name || null, userEmail: req.authUser.emailNorm };
  }
  const body = req.body || {};
  const query = req.query || {};
  const userIdRaw = body.userId ?? body.user_id ?? query.userId ?? query.user_id;
  const userName = body.userName ?? body.user_name ?? query.userName ?? query.user_name ?? null;
  let userEmail =
    body.userEmail ??
    body.user_email ??
    query.userEmail ??
    query.user_email ??
    body.email ??
    query.email ??
    query.requesterEmail ??
    null;
  const userId = userIdRaw != null && String(userIdRaw).trim() !== '' ? parseInt(userIdRaw, 10) : null;
  if (!userEmail && req.path === '/auth/login' && body.email) {
    userEmail = body.email;
  }
  return {
    userId: Number.isNaN(userId) ? null : userId,
    userName: userName != null ? String(userName).trim() : null,
    userEmail: userEmail != null ? String(userEmail).trim().toLowerCase() : null,
  };
}

function _planKindFromReportDatetime(raw) {
  if (!raw) return { kind: 'today', label: 'خطة عمل اليوم' };
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return { kind: 'today', label: 'خطة عمل اليوم' };
  const plan = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (plan.getTime() === tomorrow.getTime()) {
    return { kind: 'tomorrow', label: 'خطة عمل الغد' };
  }
  if (plan.getTime() > tomorrow.getTime()) {
    return { kind: 'future', label: 'خطة عمل لاحقة' };
  }
  return { kind: 'today', label: 'خطة عمل اليوم' };
}

function _planSaveAction(body) {
  const { kind } = _planKindFromReportDatetime(body?.reportDatetime ?? body?.planDate);
  if (kind === 'tomorrow') {
    return { type: 'plan_save_tomorrow', label: 'تسجيل خطة عمل الغد' };
  }
  if (kind === 'future') {
    return { type: 'plan_save_future', label: 'تسجيل خطة عمل لاحقة' };
  }
  return { type: 'plan_save_today', label: 'حفظ خطة عمل اليوم' };
}

function _planUpdateAction(body) {
  const { kind } = _planKindFromReportDatetime(body?.reportDatetime ?? body?.planDate);
  if (kind === 'tomorrow') {
    return { type: 'plan_update_tomorrow', label: 'تعديل خطة عمل الغد' };
  }
  if (kind === 'future') {
    return { type: 'plan_update_future', label: 'تعديل خطة عمل لاحقة' };
  }
  return { type: 'plan_update_today', label: 'تعديل خطة عمل اليوم' };
}

async function _resolveActivityUserContext(req) {
  const ctx = _extractUserContext(req);
  let userId = ctx.userId;
  let userName = ctx.userName;
  let userEmail = ctx.userEmail;

  async function applyRow(row) {
    if (!row) return;
    userId = userId ?? parseInt(row.id, 10);
    if (!userName) userName = String(row.name || '').trim() || null;
    if (!userEmail) userEmail = String(row.email || '').trim().toLowerCase() || null;
  }

  if (userId != null && (!userName || !userEmail)) {
    const r = await pool.query('SELECT id, name, email FROM users WHERE id = $1 LIMIT 1', [userId]);
    await applyRow(r.rows[0]);
  }
  if ((!userName || !userId) && userEmail) {
    const r = await pool.query(
      'SELECT id, name, email FROM users WHERE LOWER(TRIM(email)) = $1 LIMIT 1',
      [userEmail]
    );
    await applyRow(r.rows[0]);
  }

  return {
    userId: userId != null && !Number.isNaN(userId) ? userId : null,
    userName: userName || null,
    userEmail: userEmail || null,
  };
}

async function _enrichActivityLogRow(row) {
  let userName = row.user_name != null ? String(row.user_name).trim() : '';
  let userEmail = row.user_email != null ? String(row.user_email).trim().toLowerCase() : '';
  const userId = row.user_id != null ? parseInt(row.user_id, 10) : null;

  async function applyUser(u) {
    if (!u) return;
    if (!userName) userName = String(u.name || '').trim();
    if (!userEmail) userEmail = String(u.email || '').trim().toLowerCase();
  }

  if (userId != null && (!userName || !userEmail)) {
    const r = await pool.query('SELECT name, email FROM users WHERE id = $1 LIMIT 1', [userId]);
    await applyUser(r.rows[0]);
  }
  if (!userName && userEmail) {
    const r = await pool.query(
      'SELECT name, email FROM users WHERE LOWER(TRIM(email)) = $1 LIMIT 1',
      [userEmail]
    );
    await applyUser(r.rows[0]);
  }

  return {
    ...row,
    user_name: userName || null,
    user_email: userEmail || null,
  };
}

// Clients poll these badge/config endpoints every few seconds, so logging them added ~30k
// rows/day with no audit value. Only GET is skipped: PUT /system-lock stays audited.
const ACTIVITY_LOG_SKIPPED_GET_PATHS = new Set([
  '/',
  '/healthz',
  '/system-lock',
  '/home-icons-visibility',
  '/notifications/unread-count',
  '/reports-sys/pending-count',
  '/shop-drawing/pending-count',
  '/shop-drawing/module-notifications/unread-count',
  '/shop-darwing-notification/unread-count',
  '/meetings-notifications/unread-count',
  '/withdrawal-requests/action-count',
  '/app-release/latest',
]);

function _shouldSkipActivityLog(req) {
  if (req.path === '/activity-logs') return true;
  if (String(req.method || '').toUpperCase() !== 'GET') return false;
  return ACTIVITY_LOG_SKIPPED_GET_PATHS.has(req.path);
}

async function _insertActivityLog() {}

function _resolveActivityAction(method, path, body) {
  const m = String(method || '').toUpperCase();
  const p = String(path || '');
  const b = body || {};
  if (m === 'POST' && p === '/auth/login') return { type: 'login', label: 'تسجيل دخول' };
  if (p.startsWith('/attendance') && m === 'POST') {
    const t = String(b.type || '');
    if (t === 'check_in') return { type: 'attendance_check_in', label: 'تسجيل حضور' };
    if (t === 'check_out') return { type: 'attendance_check_out', label: 'تسجيل انصراف' };
    return { type: 'attendance_record', label: 'تسجيل حضور/انصراف' };
  }
  if (p.startsWith('/executed-plans') && m === 'POST') {
    const status = String(b.status || '');
    if (status === 'confirmed') return { type: 'plan_execute', label: 'تنفيذ خطة عمل' };
    if (status === 'confirmed_edited') return { type: 'plan_execute_edited', label: 'تعديل وتنفيذ خطة عمل' };
    if (status === 'postponed') return { type: 'plan_postpone', label: 'تأجيل خطة عمل' };
    return { type: 'plan_execute', label: 'تنفيذ خطة عمل' };
  }
  if (p.startsWith('/detailed-reports') && m === 'GET') return { type: 'detailed_report_view', label: 'عرض تقرير مفصل' };
  if (p.startsWith('/detailed-reports') && m === 'POST') return _planSaveAction(b);
  if (p.startsWith('/detailed-reports') && m === 'PUT') return _planUpdateAction(b);
  if (p.startsWith('/detailed-reports') && m === 'DELETE') return { type: 'detailed_report_delete', label: 'حذف تقرير مفصل' };
  if (p.startsWith('/custody/') && m === 'DELETE') return { type: 'custody_balance_delete', label: 'حذف حركة رصيد من السجل' };
  if (p.startsWith('/expense-statements/') && m === 'DELETE') return { type: 'expense_statement_delete', label: 'حذف بيان صرف' };
  if (p.startsWith('/users') && m === 'POST') return { type: 'user_create', label: 'إنشاء مستخدم' };
  if (p.startsWith('/users') && m === 'PUT') return { type: 'user_update', label: 'تعديل مستخدم' };
  if (p.startsWith('/users') && m === 'DELETE') return { type: 'user_delete', label: 'حذف مستخدم' };
  if (p.startsWith('/projects') && m === 'POST') return { type: 'project_create', label: 'إنشاء مشروع' };
  if (p.startsWith('/projects') && m === 'PUT') return { type: 'project_update', label: 'تعديل مشروع' };
  if (p.startsWith('/projects') && m === 'DELETE') return { type: 'project_delete', label: 'حذف مشروع' };
  if (p === '/activity-logs' && m === 'GET') return { type: 'activity_log_view', label: 'عرض سجل الحركة' };
  if (p.startsWith('/reports-sys') && m === 'POST' && /\/submit$/.test(p)) {
    return { type: 'reports_sys_submit', label: 'إرسال/إعادة إرسال تقرير Reports-SYS' };
  }
  if (p.startsWith('/reports-sys') && m === 'PUT') {
    return { type: 'reports_sys_update', label: 'تعديل تقرير Reports-SYS' };
  }
  if (p.startsWith('/reports-sys') && m === 'POST' && /\/respond$/.test(p)) {
    return { type: 'reports_sys_respond', label: 'إجراء على تقرير Reports-SYS' };
  }
  if (p === '/reports-sys' && m === 'POST') {
    return { type: 'reports_sys_create', label: 'إنشاء تقرير Reports-SYS' };
  }
  return { type: 'other', label: 'حركة أخرى' };
}

app.get('/', (req, res) => {
  res.json({ ok: true, message: 'Wood & More API', docs: 'Use POST /auth/login for login, /users, /projects, etc.' });
});

app.get('/healthz', (_req, res) => {
  res.status(200).json({ ok: true });
});

// Support Neon / any cloud PostgreSQL: set DATABASE_URL (with ?sslmode=require).
// Or use PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD for local/other.
function normalizeDatabaseUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    u.searchParams.delete('channel_binding');
    // Neon pooler rejects startup options like search_path; never inject them here.
    u.searchParams.delete('options');
    return u.toString();
  } catch (_) {
    return s
      .replace(/([?&])channel_binding=[^&]*/gi, '$1')
      .replace(/([?&])options=[^&]*/gi, '$1')
      .replace(/\?&/, '?')
      .replace(/[?&]$/, '');
  }
}

const databaseUrlRaw = process.env.DATABASE_URL;
const forceLocalDb =
  String(process.env.FORCE_LOCAL_DB || '').trim() === '1' ||
  String(process.env.WOOD_MORE_USE_LOCAL_DB || '').trim() === '1';
if (forceLocalDb && databaseUrlRaw) {
  console.warn(
    'FORCE_LOCAL_DB=1: ignoring DATABASE_URL — using local PG* settings (saves Neon CU-hours).',
  );
}
const databaseUrl = forceLocalDb ? '' : normalizeDatabaseUrl(databaseUrlRaw);
// Pool tuned for Neon Scale to Zero:
// - close idle clients quickly so the compute can suspend
// - small max fits Free-plan connection limits
// - longer connect timeout tolerates cold start after suspend
const poolConfig = databaseUrl
  ? {
      connectionString: databaseUrl,
      ssl: databaseUrl.includes('sslmode=require') || databaseUrl.includes('neon.tech')
        ? { rejectUnauthorized: false }
        : false,
      max: 5,
      min: 0,
      idleTimeoutMillis: 20_000,
      connectionTimeoutMillis: 20_000,
    }
  : {
      host: process.env.PGHOST || 'localhost',
      port: parseInt(process.env.PGPORT || '5432', 10),
      database: process.env.PGDATABASE || 'wood_more',
      user: process.env.PGUSER || 'wood_more',
      password: process.env.PGPASSWORD || 'wood_more',
      max: 5,
      min: 0,
      idleTimeoutMillis: 20_000,
      connectionTimeoutMillis: 10_000,
    };
const pool = new Pool(poolConfig);

// Neon pooler may start with an empty search_path and rejects search_path in
// URL startup options. Set it on every client checkout (pool.query uses connect).
const rawPoolConnect = pool.connect.bind(pool);
pool.connect = function patchedConnect(callback) {
  if (typeof callback === 'function') {
    return rawPoolConnect((err, client, done) => {
      if (err) return callback(err);
      client.query('SET search_path TO public', (setErr) => {
        if (setErr) {
          done();
          return callback(setErr);
        }
        return callback(null, client, done);
      });
    });
  }
  return rawPoolConnect().then(async (client) => {
    try {
      await client.query('SET search_path TO public');
      return client;
    } catch (setErr) {
      client.release(setErr);
      throw setErr;
    }
  });
};

// After Neon suspends, idle sockets may error; let the pool replace them on next query.
pool.on('error', (err) => {
  console.warn('pg pool error (will reconnect on next query):', err.message);
});

async function shutdownPool(signal) {
  console.log(`${signal}: closing pg pool…`);
  try {
    await pool.end();
  } catch (e) {
    console.warn('pg pool end:', e.message);
  }
  process.exit(0);
}
process.once('SIGTERM', () => {
  void shutdownPool('SIGTERM');
});
process.once('SIGINT', () => {
  void shutdownPool('SIGINT');
});

// لا تشغّل migrations عند كل cold start من بوت/health.
// تُنفَّذ مرة واحدة عند أول طلب API حقيقي فقط.
let _dbReadyPromise = null;
async function ensureDbReady() {
  if (!_dbReadyPromise) {
    _dbReadyPromise = runStartupMigrations().catch((e) => {
      _dbReadyPromise = null;
      throw e;
    });
  }
  await _dbReadyPromise;
}

app.use(async (req, res, next) => {
  const p = String(req.path || '');
  if (p === '/healthz' || p === '/') return next();
  try {
    await ensureDbReady();
    next();
  } catch (e) {
    console.warn('ensureDbReady failed:', e && e.message ? e.message : e);
    res.status(503).json({ error: 'database_unavailable' });
  }
});

// Token auth: يحدد req.authUser من Authorization: Bearer (بعد جاهزية الـ DB).
app.use(createAuthMiddleware(pool));

// إخفاء المسؤول الرئيسي عن أي شخص غيره: تنظيف كل ردود JSON + 404 على مسارات id الخاصة به.
const primaryAdminInfoCache = createPrimaryInfoCache(pool);
app.use(createHidingMiddleware(primaryAdminInfoCache));
app.use(createNotFoundGuard());

// One-time migration: add password column if missing (e.g. Docker volume created before it existed)
async function ensurePasswordColumn() {
  try {
    await pool.query(`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS password TEXT NOT NULL DEFAULT '0000'
    `);
  } catch (e) {
    console.warn('ensurePasswordColumn:', e.message);
  }
}

async function ensureSystemLockTable() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )
    `);
    await pool.query(
      `INSERT INTO app_settings (key, value) VALUES ('system_locked', '0') ON CONFLICT (key) DO NOTHING`
    );
  } catch (e) {
    console.warn('ensureSystemLockTable:', e.message);
  }
}

function isMissingRelationError(e) {
  return e && (e.code === '42P01' || String(e.message || '').includes('does not exist'));
}

async function readSystemLockConfig() {
  try {
    const r = await pool.query(
      `SELECT key, value FROM app_settings WHERE key IN ('system_locked', 'system_lock_config')`,
    );
    const values = Object.fromEntries(r.rows.map((row) => [row.key, row.value]));
    const legacyLocked = String(values.system_locked || '0').trim() === '1';
    return normalizeSystemLockConfig(values.system_lock_config, legacyLocked);
  } catch (e) {
    if (isMissingRelationError(e)) {
      await ensureSystemLockTable();
      return normalizeSystemLockConfig(null, false);
    }
    console.warn('readSystemLockConfig:', e.message);
    return normalizeSystemLockConfig(null, false);
  }
}

async function saveSystemLockConfig(config) {
  const normalized = normalizeSystemLockConfig(config, false);
  await ensureSystemLockTable();
  await pool.query(
    `INSERT INTO app_settings (key, value) VALUES ('system_lock_config', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [JSON.stringify(normalized)],
  );
  // Legacy flag mirrors only the old all-users lock. Selective locks are
  // evaluated per authenticated user by GET /system-lock.
  await pool.query(
    `INSERT INTO app_settings (key, value) VALUES ('system_locked', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [normalized.enabled && normalized.lockAll ? '1' : '0'],
  );
  return normalized;
}

function isPrimaryAuthUser(req) {
  return !!req.authUser && req.authUser.emailNorm === PRIMARY_APP_ADMIN_EMAIL;
}

function canManageSystemLock(req) {
  return isPrimaryAuthUser(req) && primaryAdminPowersActive(req.authUser.email, req);
}

const SYSTEM_LOCK_MESSAGE = 'System Locked for maintainance please try again later';

// أثناء الصيانة: امنع الكتابة للمستخدمين المقفول عليهم حتى لو الجلسة مفتوحة.
// الهوية من التوكن فقط؛ لا نثق بـ requesterEmail/userId المرسلة من العميل.
app.use(async (req, res, next) => {
  const method = String(req.method || '').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();
  const p = String(req.path || '');
  if (p === '/healthz' || p === '/') return next();
  if (p === '/auth/login' || p === '/auth/logout' || p === '/auth/forgot-password' ||
      p === '/system-lock' || p === '/system-lock/config') return next();
  try {
    const config = await readSystemLockConfig();
    if (!config.enabled || isPrimaryAuthUser(req)) return next();
    const locked = req.authUser
      ? isUserSystemLocked(config, req.authUser, PRIMARY_APP_ADMIN_EMAIL)
      : config.lockAll;
    if (!locked) return next();
    return res.status(423).json({ error: 'system_locked', message: SYSTEM_LOCK_MESSAGE });
  } catch (e) {
    console.warn('systemLockGuard:', e && e.message ? e.message : e);
    return next();
  }
});

async function findUserForLogin(identifier) {
  const id = String(identifier || '').trim().toLowerCase();
  if (!id) return null;
  const sql =
    "SELECT id, name, email, role, COALESCE(password, '0000') AS password FROM users";
  const byEmail = await pool.query(`${sql} WHERE LOWER(TRIM(email)) = $1`, [id]);
  if (byEmail.rows.length >= 1) return byEmail.rows[0];
  return null;
}

async function ensureUserHomeIconOrderTable() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS user_home_icon_orders (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        icon_order_json TEXT NOT NULL DEFAULT '[]'
      )
    `);
  } catch (e) {
    console.warn('ensureUserHomeIconOrderTable:', e.message);
  }
}

async function ensureAttendanceCalendarDateColumn() {
  try {
    await pool.query(
      'ALTER TABLE attendance_records ADD COLUMN IF NOT EXISTS calendar_date TEXT'
    );
  } catch (e) {
    console.warn('ensureAttendanceCalendarDateColumn:', e.message);
  }
}

/** تطبيق seed هيكلة Z1_EMAAR_F من الملف (آمن للتكرار بفضل NOT EXISTS داخل SQL). */
async function ensureZ1EmaarFProjectLocationsSeeded() {
  if (String(process.env.RUN_LOCATION_SEED || '').trim() !== '1') {
    return;
  }
  try {
    const sqlPath = path.join(__dirname, 'scripts', 'seed_z1_emaar_f_project_locations.sql');
    if (!fs.existsSync(sqlPath)) {
      console.warn('ensureZ1EmaarFProjectLocationsSeeded: file not found', sqlPath);
      return;
    }
    const raw = fs.readFileSync(sqlPath, 'utf8');
    const chunks = splitSqlChunks(raw);
    let ran = 0;
    for (const chunk of chunks) {
      const s = chunk.trim();
      if (!s.startsWith('INSERT INTO')) continue;
      await pool.query(s);
      ran += 1;
    }
    if (ran > 0) {
      console.log(`ensureZ1EmaarFProjectLocationsSeeded: executed ${ran} SQL chunk(s)`);
    }
  } catch (e) {
    console.warn('ensureZ1EmaarFProjectLocationsSeeded:', e.message);
  }
}

async function ensureSelfExecTables() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS self_workers (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        specialty TEXT NOT NULL CHECK (specialty IN ('HDF', 'WPC')),
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_by INTEGER REFERENCES users(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    await pool.query(`
      ALTER TABLE self_workers ADD COLUMN IF NOT EXISTS name TEXT
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_workers ADD COLUMN IF NOT EXISTS specialty TEXT
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_workers ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_workers ADD COLUMN IF NOT EXISTS created_by INTEGER REFERENCES users(id)
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_workers ADD COLUMN IF NOT EXISTS created_at TEXT
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_workers ADD COLUMN IF NOT EXISTS updated_at TEXT
    `).catch(() => {});
    await pool.query(
      'CREATE INDEX IF NOT EXISTS idx_self_workers_specialty ON self_workers(specialty)',
    ).catch(() => {});
    await pool.query(
      'CREATE INDEX IF NOT EXISTS idx_self_workers_is_active ON self_workers(is_active)',
    ).catch(() => {});

    await pool.query(`
      CREATE TABLE IF NOT EXISTS self_plans (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER NOT NULL REFERENCES self_workers(id),
        project_id INTEGER,
        project_name TEXT,
        plan_date DATE NOT NULL,
        planned_checkin TIME NOT NULL DEFAULT '09:00',
        work_location_json JSONB,
        stages_json JSONB,
        executed_today_summary TEXT,
        plan_details TEXT,
        notes TEXT,
        status TEXT NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'confirmed', 'cancelled')),
        cancel_reason TEXT,
        created_by INTEGER REFERENCES users(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    await pool.query(`
      ALTER TABLE self_plans ADD COLUMN IF NOT EXISTS worker_id INTEGER REFERENCES self_workers(id)
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plans ADD COLUMN IF NOT EXISTS project_id INTEGER
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plans ADD COLUMN IF NOT EXISTS project_name TEXT
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plans ADD COLUMN IF NOT EXISTS plan_date DATE
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plans ADD COLUMN IF NOT EXISTS planned_checkin TIME NOT NULL DEFAULT '09:00'
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plans ADD COLUMN IF NOT EXISTS work_location_json JSONB
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plans ADD COLUMN IF NOT EXISTS stages_json JSONB
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plans ADD COLUMN IF NOT EXISTS executed_today_summary TEXT
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plans ADD COLUMN IF NOT EXISTS plan_details TEXT
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plans ADD COLUMN IF NOT EXISTS notes TEXT
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plans ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending'
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plans ADD COLUMN IF NOT EXISTS cancel_reason TEXT
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plans ADD COLUMN IF NOT EXISTS created_by INTEGER REFERENCES users(id)
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plans ADD COLUMN IF NOT EXISTS created_at TEXT
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plans ADD COLUMN IF NOT EXISTS updated_at TEXT
    `).catch(() => {});
    await pool.query(
      'CREATE INDEX IF NOT EXISTS idx_self_plans_plan_date ON self_plans(plan_date)',
    ).catch(() => {});
    await pool.query(
      'CREATE INDEX IF NOT EXISTS idx_self_plans_worker_id ON self_plans(worker_id)',
    ).catch(() => {});

    await pool.query(`
      CREATE TABLE IF NOT EXISTS self_plan_executions (
        id SERIAL PRIMARY KEY,
        plan_id INTEGER NOT NULL REFERENCES self_plans(id),
        actual_checkin TIME,
        actual_checkout TIME,
        executed_summary TEXT,
        edited_plan_json JSONB,
        photos_json JSONB,
        notes TEXT,
        confirmed_by INTEGER REFERENCES users(id),
        confirmed_at TEXT
      )
    `);
    await pool.query(`
      ALTER TABLE self_plan_executions ADD COLUMN IF NOT EXISTS plan_id INTEGER REFERENCES self_plans(id)
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plan_executions ADD COLUMN IF NOT EXISTS actual_checkin TIME
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plan_executions ADD COLUMN IF NOT EXISTS actual_checkout TIME
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plan_executions ADD COLUMN IF NOT EXISTS executed_summary TEXT
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plan_executions ADD COLUMN IF NOT EXISTS edited_plan_json JSONB
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plan_executions ADD COLUMN IF NOT EXISTS photos_json JSONB
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plan_executions ADD COLUMN IF NOT EXISTS notes TEXT
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plan_executions ADD COLUMN IF NOT EXISTS confirmed_by INTEGER REFERENCES users(id)
    `).catch(() => {});
    await pool.query(`
      ALTER TABLE self_plan_executions ADD COLUMN IF NOT EXISTS confirmed_at TEXT
    `).catch(() => {});
    await pool.query(
      'CREATE INDEX IF NOT EXISTS idx_self_plan_executions_plan_id ON self_plan_executions(plan_id)',
    ).catch(() => {});

    await pool.query(`
      CREATE TABLE IF NOT EXISTS self_attendance (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER NOT NULL REFERENCES self_workers(id),
        attendance_date DATE NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('present', 'absent', 'leave')),
        project_id INTEGER,
        project_name TEXT,
        work_location TEXT,
        planned_checkin TIME,
        actual_checkin TIME,
        actual_checkout TIME,
        notes TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (worker_id, attendance_date)
      )
    `);
    await pool.query(
      'CREATE INDEX IF NOT EXISTS idx_self_attendance_date ON self_attendance(attendance_date)',
    ).catch(() => {});
    await pool.query(
      'CREATE INDEX IF NOT EXISTS idx_self_attendance_worker_id ON self_attendance(worker_id)',
    ).catch(() => {});

    console.log('ensureSelfExecTables: ok');
  } catch (e) {
    console.warn('ensureSelfExecTables:', e.message);
  }
}

async function getSelfExecActor(actorUserId) {
  const id = parseInt(String(actorUserId || ''), 10);
  if (!Number.isFinite(id) || id <= 0) return null;
  const r = await pool.query(
    'SELECT id, name, email, role FROM users WHERE id = $1',
    [id],
  );
  return r.rows[0] || null;
}

function canReadSelfWorkers(user) {
  if (!user) return false;
  const role = String(user.role || '').trim();
  return (
    role === 'general_supervisor' ||
    role === 'app_admin' ||
    role === 'sub_admin' ||
    role === 'projects_manager' ||
    role === 'operation_manager'
  );
}

function canWriteSelfWorkers(user) {
  if (!user) return false;
  const role = String(user.role || '').trim();
  return (
    role === 'general_supervisor' ||
    role === 'app_admin' ||
    role === 'sub_admin'
  );
}

/** قراءة خطط الذاتي — نفس أدوار محور الذاتي. */
function canReadSelfPlans(user) {
  return canReadSelfWorkers(user);
}

/**
 * تقارير الذاتي (قراءة فقط): مدير المشاريع + Admin + المشرف العام + المسؤول الأساسي.
 */
function canReadSelfPlanReports(user, req) {
  if (canReadSelfPlans(user)) return true;
  if (user && primaryAdminPowersActive(user.email, req)) return true;
  return false;
}

/** إنشاء/تأكيد/إلغاء خطط الذاتي — المشرف العام فقط. */
function canCreateOrExecuteSelfPlans(user) {
  if (!user) return false;
  return String(user.role || '').trim() === 'general_supervisor';
}

/** حذف أي خطة وتعديل التنفيذ بعد التأكيد — المسؤول الأساسي بالبريد فقط. */
function canAdminManageSelfPlans(user, req) {
  if (!user) return false;
  return primaryAdminPowersActive(user.email, req);
}

function _cairoDateYmd(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function _dateYmdValue(value) {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return [
      value.getFullYear(),
      String(value.getMonth() + 1).padStart(2, '0'),
      String(value.getDate()).padStart(2, '0'),
    ].join('-');
  }
  const raw = String(value).trim();
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : null;
}

function _addDaysYmd(ymd, days) {
  const [y, m, d] = String(ymd).split('-').map((x) => parseInt(x, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function canReadSelfAttendance(user, req) {
  if (canReadSelfWorkers(user)) return true;
  return !!(user && primaryAdminPowersActive(user.email, req));
}

function canWriteSelfAttendance(user, req, attendanceDate) {
  if (!user || !attendanceDate) return false;
  if (primaryAdminPowersActive(user.email, req)) {
    return attendanceDate <= _cairoDateYmd();
  }
  if (String(user.role || '').trim() !== 'general_supervisor') return false;
  const today = _cairoDateYmd();
  return attendanceDate === today || attendanceDate === _addDaysYmd(today, -1);
}

function _selfWorkLocationText(raw) {
  const loc = _parseJsonMaybe(raw);
  if (!loc || typeof loc !== 'object') return null;
  if (String(loc.mode || '') === 'manual') {
    return String(loc.manualText ?? loc.manual_text ?? '').trim() || null;
  }
  const names = loc.locationNames ?? loc.location_names;
  if (Array.isArray(names) && names.length) {
    return names.map((x) => String(x).trim()).filter(Boolean).join(' › ') || null;
  }
  const locationId = loc.locationId ?? loc.location_id;
  return locationId ? `موقع #${locationId}` : null;
}

function mapSelfAttendanceRow(row) {
  const checkin = row.actual_checkin ? String(row.actual_checkin).slice(0, 5) : null;
  const checkout = row.actual_checkout ? String(row.actual_checkout).slice(0, 5) : null;
  const planned = row.planned_checkin ? String(row.planned_checkin).slice(0, 5) : null;
  const checkinMins = _timeToMinutes(checkin);
  const checkoutMins = _timeToMinutes(checkout);
  const plannedMins = _timeToMinutes(planned);
  return {
    id: row.attendance_id == null ? null : parseInt(row.attendance_id, 10),
    workerId: parseInt(row.worker_id, 10),
    workerName: row.worker_name || null,
    workerSpecialty: row.worker_specialty || null,
    workerIsActive: row.worker_is_active === true || row.worker_is_active === 't',
    attendanceDate: _dateYmdValue(row.attendance_date),
    status: row.status || null,
    projectId: row.project_id == null ? null : parseInt(row.project_id, 10),
    projectName: row.project_name || null,
    workLocation: row.work_location || null,
    plannedCheckin: planned,
    actualCheckin: checkin,
    actualCheckout: checkout,
    totalMinutes:
      checkinMins != null && checkoutMins != null && checkoutMins > checkinMins
        ? checkoutMins - checkinMins
        : null,
    lateMinutes:
      checkinMins != null && plannedMins != null
        ? Math.max(0, checkinMins - plannedMins)
        : null,
    notes: row.notes || null,
    hasPlan: row.has_plan === true || row.has_plan === 't',
  };
}

async function syncSelfAttendanceToPlanExecutions(client, attendanceDate, records) {
  for (const record of records) {
    await client.query(
      `UPDATE self_plan_executions e
       SET actual_checkin = $1::time,
           actual_checkout = $2::time
       FROM self_plans p
       WHERE e.plan_id = p.id
         AND p.worker_id = $3
         AND p.plan_date = $4::date`,
      [
        record.status === 'present' ? record.actualCheckin : null,
        record.status === 'present' ? record.actualCheckout : null,
        record.workerId,
        attendanceDate,
      ],
    );
  }
}

async function upsertSelfAttendanceFromPlanExecution(client, plan, editedPlan, actualCheckin, actualCheckout) {
  const workerId = parseInt(String(editedPlan?.workerId ?? plan.worker_id ?? ''), 10);
  if (!Number.isFinite(workerId) || workerId <= 0) return;
  const attendanceDate = _dateYmdValue(plan.plan_date);
  if (!_yyyyMmDd(attendanceDate)) return;
  const now = new Date().toISOString();
  await client.query(
    `INSERT INTO self_attendance (
       worker_id, attendance_date, status, project_id, project_name,
       work_location, planned_checkin, actual_checkin, actual_checkout,
       notes, created_at, updated_at
     ) VALUES ($1, $2::date, 'present', $3, $4, $5, $6::time, $7::time, $8::time, NULL, $9, $9)
     ON CONFLICT (worker_id, attendance_date) DO UPDATE SET
       status = 'present',
       project_id = EXCLUDED.project_id,
       project_name = EXCLUDED.project_name,
       work_location = EXCLUDED.work_location,
       planned_checkin = EXCLUDED.planned_checkin,
       actual_checkin = EXCLUDED.actual_checkin,
       actual_checkout = EXCLUDED.actual_checkout,
       updated_at = EXCLUDED.updated_at`,
    [
      workerId,
      attendanceDate,
      editedPlan?.projectId ?? plan.project_id ?? null,
      String(editedPlan?.projectName ?? plan.project_name ?? '').trim() || null,
      _selfWorkLocationText(editedPlan?.workLocation ?? plan.work_location_json),
      _normalizeTimeHHMM(editedPlan?.plannedCheckin) ||
        (plan.planned_checkin ? String(plan.planned_checkin).slice(0, 5) : null),
      actualCheckin,
      actualCheckout,
      now,
    ],
  );
}

function mapSelfWorkerRow(row) {
  return {
    id: parseInt(row.id, 10),
    name: row.name,
    specialty: row.specialty,
    isActive: row.is_active === true || row.is_active === 't' || row.is_active === 1,
    createdBy: row.created_by == null ? null : parseInt(row.created_by, 10),
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
  };
}

function _parseJsonMaybe(v) {
  if (v == null) return null;
  if (typeof v === 'object') return v;
  try {
    return JSON.parse(String(v));
  } catch (_) {
    return null;
  }
}

function _normalizeTimeHHMM(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(s);
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return null;
  }
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function _timeToMinutes(hhmm) {
  const n = _normalizeTimeHHMM(hhmm);
  if (!n) return null;
  const [h, m] = n.split(':').map((x) => parseInt(x, 10));
  return h * 60 + m;
}

function _yyyyMmDd(raw) {
  const s = String(raw || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  return s;
}

function mapSelfPlanRow(row, execution) {
  const plan = {
    id: parseInt(row.id, 10),
    workerId: parseInt(row.worker_id, 10),
    workerName: row.worker_name || null,
    workerSpecialty: row.worker_specialty || null,
    projectId: row.project_id == null ? null : parseInt(row.project_id, 10),
    projectName: row.project_name || null,
    planDate: row.plan_date
      ? String(row.plan_date).slice(0, 10)
      : null,
    plannedCheckin: row.planned_checkin
      ? String(row.planned_checkin).slice(0, 5)
      : null,
    workLocation: _parseJsonMaybe(row.work_location_json),
    stages: _parseJsonMaybe(row.stages_json) || [],
    executedTodaySummary: row.executed_today_summary || null,
    planDetails: row.plan_details || null,
    notes: row.notes || null,
    status: row.status || 'pending',
    cancelReason: row.cancel_reason || null,
    createdBy: row.created_by == null ? null : parseInt(row.created_by, 10),
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
    execution: null,
  };
  if (execution) {
    plan.execution = {
      id: parseInt(execution.id, 10),
      planId: parseInt(execution.plan_id, 10),
      actualCheckin: execution.actual_checkin
        ? String(execution.actual_checkin).slice(0, 5)
        : null,
      actualCheckout: execution.actual_checkout
        ? String(execution.actual_checkout).slice(0, 5)
        : null,
      executedSummary: execution.executed_summary || null,
      editedPlan: _parseJsonMaybe(execution.edited_plan_json),
      photos: _parseJsonMaybe(execution.photos_json) || [],
      notes: execution.notes || null,
      confirmedBy:
        execution.confirmed_by == null
          ? null
          : parseInt(execution.confirmed_by, 10),
      confirmedAt: execution.confirmed_at || null,
    };
  }
  return plan;
}

async function loadSelfPlanExecution(planId) {
  const r = await pool.query(
    `SELECT id, plan_id, actual_checkin, actual_checkout, executed_summary,
            edited_plan_json, photos_json, notes, confirmed_by, confirmed_at
     FROM self_plan_executions
     WHERE plan_id = $1
     ORDER BY id DESC
     LIMIT 1`,
    [planId],
  );
  return r.rows[0] || null;
}

async function resolveSelfPlanPhotoDataUrls(photos) {
  const list = Array.isArray(photos) ? photos : [];
  const out = [];
  for (const item of list) {
    if (item == null) continue;
    if (typeof item === 'string') {
      const dataUrl = await loadInlineBlobToDataUrl(item);
      if (dataUrl) out.push({ dataUrl, ref: parseR2Ref(item) ? item : null });
      continue;
    }
    if (typeof item === 'object') {
      const raw =
        item.ref ||
        item.storage_ref ||
        item.dataUrl ||
        item.data_url ||
        item.url ||
        null;
      if (!raw) continue;
      const dataUrl = await loadInlineBlobToDataUrl(
        typeof raw === 'string' ? raw : JSON.stringify(raw),
      );
      out.push({
        dataUrl: dataUrl || null,
        fileName: item.fileName || item.file_name || null,
        mime: item.mime || item.mime_type || null,
        ref:
          typeof raw === 'string' && parseR2Ref(raw)
            ? raw
            : item.ref || item.storage_ref || null,
      });
    }
  }
  return out;
}

async function hydrateSelfPlanPhotos(plan) {
  if (!plan || !plan.execution) return plan;
  const photos = plan.execution.photos;
  plan.execution.photos = await resolveSelfPlanPhotoDataUrls(photos);
  return plan;
}

async function ensureHomeIconsVisibilitySetting() {
  try {
    const defaultConfig = {
      site_engineer: {
        attendance: true,
        today_work_plan: true,
        tomorrow_work_plan: true,
        engineer_withdraw_materials: true,
        engineer_finances: true,
        operation_reports: true,
        ir_mir: true,
        ms_sd: true,
        mos_itp: true,
        cont_progress: false,
      },
      accountant: {
        accountant_custody: true,
        accountant_finance: true,
        reports_sys: true,
        invoices_owner: true,
        cont_invoices: false,
        contractor_accounts: false,
      },
      site_engineer_manager: {
        attendance_reports: true,
        work_plan_tracking_report: true,
        weekly_report: true,
        new_icon: true,
        contractor_report: true,
        ir_mir: true,
        warehouses_view: true,
        ms_sd: true,
        mos_itp: true,
        manager_custody_expenses: true,
        meetings: true,
        shop_drawing: true,
        cont_progress: false,
      },
      projects_manager: {
        attendance_reports: true,
        work_plan_tracking_report: true,
        weekly_report: true,
        new_icon: true,
        contractor_report: true,
        ir_mir: true,
        warehouses_view: true,
        ms_sd: true,
        mos_itp: true,
        manager_custody_expenses: true,
        meetings: true,
        shop_drawing: true,
        invoices_owner: true,
        cont_invoices: false,
        contractor_accounts: false,
        self_exec_reports: true,
      },
      general_supervisor: {
        attendance: true,
        engineer_finances: true,
        attendance_reports: true,
        work_plan_tracking_report: true,
        new_icon: true,
        contractor_report: true,
        ir_mir: true,
        warehouses_view: true,
        ms_sd: true,
        mos_itp: true,
        cont_progress: false,
        self_exec_hub: true,
      },
      operation_manager: {
        attendance_reports: true,
        work_plan_tracking_report: true,
        weekly_report: true,
        postpone_fines_reports: true,
        new_icon: true,
        contractor_report: true,
        ir_mir: true,
        warehouses_view: true,
        ms_sd: true,
        qs_invs: true,
        mos_itp: true,
        custody_expenses_view: true,
        meetings: true,
        invoices_owner: true,
        cont_invoices: false,
        contractor_accounts: false,
        self_exec_reports: false,
      },
      app_admin: {
        attendance_reports: true,
        work_plan_tracking_report: true,
        weekly_report: true,
        postpone_fines_reports: true,
        new_icon: true,
        contractor_report: true,
        admin_project_structure: true,
        admin_dashboard: true,
        ir_mir: true,
        warehouses_view: true,
        ms_sd: true,
        qs_invs: true,
        mos_itp: true,
        meetings: true,
        invoices_owner: true,
        cont_invoices: false,
        invoice_structure: false,
        cont_progress: false,
        contractor_accounts: true,
        self_exec_hub: true,
        self_exec_reports: true,
      },
      // مؤقتاً نفس أيقونات app_admin — يُضبط من Icons Control.
      sub_admin: {
        attendance_reports: true,
        work_plan_tracking_report: true,
        weekly_report: true,
        postpone_fines_reports: true,
        new_icon: true,
        contractor_report: true,
        admin_project_structure: true,
        admin_dashboard: true,
        ir_mir: true,
        warehouses_view: true,
        ms_sd: true,
        qs_invs: true,
        mos_itp: true,
        meetings: true,
        invoices_owner: true,
        cont_invoices: false,
        invoice_structure: false,
        cont_progress: false,
        contractor_accounts: true,
        self_exec_hub: true,
        self_exec_reports: true,
      },
      document_controller: {
        ir_mir: true,
        ms_sd: true,
        qs_invs: true,
        mos_itp: true,
        warehouses_view: true,
        admin_dashboard: true,
      },
      technical_office: {
        shop_drawing: true,
        meetings: true,
        invoices_owner: true,
      },
      top_management: {
        shop_drawing: true,
      },
      op_coordinator: {
        meetings: true,
      },
      qs: {
        invoices_owner: true,
        cont_invoices: false,
        cont_progress: true,
        contractor_accounts: false,
      },
      finance: {
        invoices_owner: true,
        contractor_accounts: false,
      },
      purchaser: {
        engineer_finances: true,
        attendance: true,
      },
    };

    function mergeHomeIconsVisibilityDefaults(existing, { forceHideContIcons = false } = {}) {
      const merged = existing && typeof existing === 'object' ? { ...existing } : {};
      const contHiddenIds = [
        'cont_invoices',
        'invoice_structure',
        'cont_progress',
      ];
      for (const [role, icons] of Object.entries(defaultConfig)) {
        const roleMap =
          merged[role] && typeof merged[role] === 'object' ? { ...merged[role] } : {};
        for (const [iconId, visible] of Object.entries(icons)) {
          if (roleMap[iconId] === undefined) roleMap[iconId] = visible;
        }
        // أُزيلت أيقونة التقرير المفصل وProjects Dashboard من الواجهة.
        delete roleMap.detailed_report;
        delete roleMap.projects_dashboard;
        delete roleMap.projects_dashboard_plus1;
        delete roleMap.reports;
        delete roleMap.engineer_projects;
        delete roleMap.activity_logs;
        if (forceHideContIcons) {
          for (const iconId of contHiddenIds) {
            if (role === 'qs' && iconId === 'cont_progress') continue;
            if (Object.prototype.hasOwnProperty.call(roleMap, iconId) ||
                Object.prototype.hasOwnProperty.call(icons, iconId)) {
              roleMap[iconId] = false;
            }
          }
        }
        merged[role] = roleMap;
      }
      return merged;
    }

    const flagR = await pool.query(
      `SELECT value FROM app_settings WHERE key = 'cont_icons_default_off_v1' LIMIT 1`,
    );
    const forceHideContIcons = flagR.rows.length === 0;

    const r = await pool.query(
      `SELECT value FROM app_settings WHERE key = 'home_icons_visibility' LIMIT 1`,
    );
    if (r.rows.length === 0) {
      await pool.query(
        `INSERT INTO app_settings (key, value) VALUES ('home_icons_visibility', $1)`,
        [JSON.stringify(defaultConfig)],
      );
      if (forceHideContIcons) {
        await pool.query(
          `INSERT INTO app_settings (key, value) VALUES ('cont_icons_default_off_v1', '1')
           ON CONFLICT (key) DO NOTHING`,
        );
      }
      return;
    }

    let existing = {};
    try {
      existing = JSON.parse(String(r.rows[0].value || '{}')) || {};
    } catch (_) {
      existing = {};
    }
    const merged = mergeHomeIconsVisibilityDefaults(existing, {
      forceHideContIcons,
    });
    await pool.query(
      `UPDATE app_settings SET value = $1 WHERE key = 'home_icons_visibility'`,
      [JSON.stringify(merged)],
    );
    if (forceHideContIcons) {
      await pool.query(
        `INSERT INTO app_settings (key, value) VALUES ('cont_icons_default_off_v1', '1')
         ON CONFLICT (key) DO NOTHING`,
      );
    }
  } catch (e) {
    console.warn('ensureHomeIconsVisibilitySetting:', e.message);
  }
}

// إنشاء جداول التقرير المفصل تلقائياً إذا لم تكن موجودة (لتجنب خطأ relation "detailed_reports" does not exist)
async function ensureDetailedReportsTables() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS work_phases (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS project_locations (
        id SERIAL PRIMARY KEY,
        project_id INTEGER NOT NULL REFERENCES projects(id),
        parent_id INTEGER REFERENCES project_locations(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'folder' CHECK (type IN ('folder', 'work_site')),
        display_order INTEGER NOT NULL DEFAULT 0
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS detailed_reports (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id),
        user_name TEXT NOT NULL,
        report_datetime TEXT NOT NULL,
        project_id INTEGER REFERENCES projects(id),
        project_name TEXT,
        supervisor_id INTEGER REFERENCES supervisors(id),
        created_at TEXT NOT NULL,
        summary TEXT
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS detailed_report_lines (
        id SERIAL PRIMARY KEY,
        detailed_report_id INTEGER NOT NULL REFERENCES detailed_reports(id) ON DELETE CASCADE,
        contractor_id INTEGER REFERENCES contractors(id),
        contractor_workers_count INTEGER NOT NULL DEFAULT 0 CHECK (contractor_workers_count >= 0),
        self_workers_count INTEGER NOT NULL DEFAULT 0 CHECK (self_workers_count >= 0 AND self_workers_count <= 10),
        zone_id INTEGER,
        building_id INTEGER,
        location_id INTEGER REFERENCES project_locations(id),
        phase_id INTEGER NOT NULL REFERENCES work_phases(id),
        workers_count INTEGER NOT NULL CHECK (workers_count >= 0)
      )
    `);
    await pool.query(`ALTER TABLE detailed_reports ADD COLUMN IF NOT EXISTS project_name TEXT`);
    await pool.query(`ALTER TABLE detailed_reports ADD COLUMN IF NOT EXISTS summary TEXT`);
    await pool.query(`ALTER TABLE detailed_reports ADD COLUMN IF NOT EXISTS expenses_json TEXT`);
    await pool.query(`ALTER TABLE detailed_reports ADD COLUMN IF NOT EXISTS attachments_json TEXT`).catch(() => {});
    await pool.query(`ALTER TABLE detailed_reports ADD COLUMN IF NOT EXISTS executed_today_summary TEXT`).catch(() => {});
    try {
      await pool.query(`ALTER TABLE detailed_reports ALTER COLUMN project_id DROP NOT NULL`);
    } catch (_) {}
    await pool.query(`ALTER TABLE detailed_report_lines ADD COLUMN IF NOT EXISTS location_id INTEGER REFERENCES project_locations(id)`).catch(() => {});
    await pool.query(`ALTER TABLE detailed_report_lines ADD COLUMN IF NOT EXISTS manual_work_location TEXT`).catch(() => {});
    await pool.query(`ALTER TABLE detailed_report_lines DROP CONSTRAINT IF EXISTS detailed_report_lines_zone_id_fkey`).catch(() => {});
    await pool.query(`ALTER TABLE detailed_report_lines DROP CONSTRAINT IF EXISTS detailed_report_lines_building_id_fkey`).catch(() => {});
    // قواعد قديمة: كان contractor_id إجبارياً — الواجهة تسمح بـ «لايوجد مقاول»
    try {
      await pool.query(`ALTER TABLE detailed_report_lines ALTER COLUMN contractor_id DROP NOT NULL`);
    } catch (_) {}
    // السماح بقيمة 0 في عدد العمال (بدلاً من 1 كحد أدنى).
    try {
      await pool.query(`ALTER TABLE detailed_report_lines DROP CONSTRAINT IF EXISTS detailed_report_lines_workers_count_check`);
      await pool.query(`ALTER TABLE detailed_report_lines ADD CONSTRAINT detailed_report_lines_workers_count_check CHECK (workers_count >= 0)`);
    } catch (_) {}
    // تأكيد وجود مراحل العمل القياسية (5 مراحل) دائماً.
    // ملاحظة: قد توجد مراحل قديمة إضافية في بعض قواعد البيانات؛ لا نحذفها هنا لتجنب كسر بيانات قديمة،
    // لكن واجهة التطبيق ستعرض فقط المراحل القياسية عبر مسار /work-phases.
    const standardPhases = [
      'تركيب اكسسوارات',
      'تقطيع WPC',
      'تركيب WPC',
      'معالجة',
      'دهان',
      'تشوين',
      'تركيب ارضيات',
      'تركيب Q.round + وزر',
    ];
    const existing = await pool.query('SELECT name FROM work_phases');
    const existingNames = new Set(existing.rows.map(r => String(r.name)));
    for (const name of standardPhases) {
      if (!existingNames.has(name)) {
        await pool.query('INSERT INTO work_phases (name) VALUES ($1)', [name]);
      }
    }
    console.log('ensureDetailedReportsTables: ok');
  } catch (e) {
    console.warn('ensureDetailedReportsTables:', e.message);
  }
}

// هيكلة المخازن: location_materials + location_withdrawal
async function ensureLocationMaterialsTables() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS location_materials (
        id SERIAL PRIMARY KEY,
        location_id INTEGER NOT NULL REFERENCES project_locations(id) ON DELETE CASCADE,
        phase TEXT NOT NULL DEFAULT 'first_fix',
        material_name TEXT NOT NULL,
        quantity TEXT NOT NULL,
        unit TEXT NOT NULL DEFAULT ''
      )
    `);
    // disbursement_permit_images_json: JSON array of R2 refs (new) or data URLs (legacy).
    await pool.query(`
      CREATE TABLE IF NOT EXISTS location_withdrawal (
        id SERIAL PRIMARY KEY,
        location_id INTEGER NOT NULL REFERENCES project_locations(id) ON DELETE CASCADE,
        phase TEXT NOT NULL DEFAULT 'first_fix',
        user_id INTEGER NOT NULL REFERENCES users(id),
        user_name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        disbursement_permit_images_json TEXT,
        delivery_permit_images_json TEXT,
        UNIQUE(location_id, phase)
      )
    `);
    await pool.query(`ALTER TABLE location_materials ADD COLUMN IF NOT EXISTS phase TEXT NOT NULL DEFAULT 'first_fix'`).catch(() => {});
    await pool.query(`ALTER TABLE location_withdrawal ADD COLUMN IF NOT EXISTS phase TEXT NOT NULL DEFAULT 'first_fix'`).catch(() => {});
    await pool.query(`ALTER TABLE location_withdrawal DROP CONSTRAINT IF EXISTS location_withdrawal_location_id_key`).catch(() => {});
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_location_withdrawal_location_phase_unique ON location_withdrawal(location_id, phase)`).catch(() => {});
    await pool.query('CREATE INDEX IF NOT EXISTS idx_location_materials_location_id ON location_materials(location_id)').catch(() => {});
    await pool.query('CREATE INDEX IF NOT EXISTS idx_location_withdrawal_location_id ON location_withdrawal(location_id)').catch(() => {});
    console.log('ensureLocationMaterialsTables: ok');
  } catch (e) {
    console.warn('ensureLocationMaterialsTables:', e.message);
  }
}

// ——— Auth (email + password only) ———
app.post('/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const emailNorm = (email || '').trim().toLowerCase();
    const pwd = (password || '').trim();
    if (!emailNorm || !pwd) return res.status(400).json({ error: 'email and password required' });
    const row = await findUserForLogin(emailNorm);
    if (!row) {
      await burnPasswordCheck(pwd);
      return res.status(401).json(null);
    }
    const check = await verifyPassword(row.password, pwd);
    if (!check.ok) return res.status(401).json(null);
    const lockConfig = await readSystemLockConfig();
    if (isUserSystemLocked(lockConfig, row, PRIMARY_APP_ADMIN_EMAIL)) {
      return res.status(423).json({ error: 'system_locked', message: SYSTEM_LOCK_MESSAGE });
    }
    // قيمة قديمة plaintext وطابقت: حوّلها لـ bcrypt فوراً (best-effort).
    if (check.rehash) await rehashPlaintext(pool, row.id, row.password, pwd);
    const out = {
      id: parseInt(row.id),
      name: row.name,
      email: row.email,
      role: row.role,
      // الخادم هو اللي يحدد مين المسؤول الأساسي (التطبيق ما بيعرفش الإيميل).
      isPrimaryAdmin: String(row.email || '').trim().toLowerCase() === PRIMARY_APP_ADMIN_EMAIL,
    };
    try {
      const session = await createSession(pool, out.id);
      out.token = session.token;
      out.tokenExpiresAt = session.expiresAt.toISOString();
    } catch (e) {
      // لا نكسر تسجيل الدخول للنسخ القديمة لو فشل إنشاء الجلسة.
      console.warn('[auth] createSession failed:', e && e.message ? e.message : e);
    }
    res.json(out);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// نسيت كلمة السر: إشعار داخل التطبيق للمسؤول الأساسي فقط (بدون إيميل).
// نفس الرد دائماً سواء الحساب موجود أو لا، وسواء اتحجب بالـ rate limit أو لا.
const forgotPasswordIpLimiter = createIpLimiter({ max: 20, windowMs: 60 * 60 * 1000 });
app.post('/auth/forgot-password', async (req, res) => {
  try {
    if (forgotPasswordIpLimiter.allow(clientIp(req))) {
      await requestPasswordReset(pool, req.body && req.body.identifier, {
        primaryEmail: PRIMARY_APP_ADMIN_EMAIL,
      });
    }
  } catch (e) {
    console.warn('[forgot-password] failed:', e && e.message ? e.message : e);
  }
  res.json({ ok: true });
});

app.post('/auth/logout', async (req, res) => {
  try {
    if (req.authToken) await revokeToken(pool, req.authToken);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/system-lock', async (req, res) => {
  try {
    const config = await readSystemLockConfig();
    // Authenticated old/new clients get their own result. Unauthenticated
    // callers only learn the legacy all-users state, never the configuration.
    const locked = req.authUser
      ? isUserSystemLocked(config, req.authUser, PRIMARY_APP_ADMIN_EMAIL)
      : config.enabled && config.lockAll;
    res.json({ locked });
  } catch (e) {
    console.warn('system-lock status failed:', e && e.message ? e.message : e);
    res.status(503).json({ error: 'service_unavailable', message: 'الخدمة غير متاحة مؤقتًا. حاول مرة أخرى بعد قليل.' });
  }
});

app.get('/system-lock/config', async (req, res) => {
  if (!canManageSystemLock(req)) return res.status(403).json({ error: 'forbidden' });
  try {
    res.json({ config: await readSystemLockConfig() });
  } catch (e) {
    console.warn('system-lock config read failed:', e && e.message ? e.message : e);
    res.status(503).json({ error: 'service_unavailable', message: 'الخدمة غير متاحة مؤقتًا. حاول مرة أخرى بعد قليل.' });
  }
});

app.put('/system-lock/config', async (req, res) => {
  if (!canManageSystemLock(req)) return res.status(403).json({ error: 'forbidden' });
  try {
    const config = await saveSystemLockConfig(req.body?.config || req.body || {});
    res.json({ ok: true, config });
  } catch (e) {
    console.warn('system-lock config save failed:', e && e.message ? e.message : e);
    res.status(503).json({ error: 'service_unavailable', message: 'الخدمة غير متاحة مؤقتًا. حاول مرة أخرى بعد قليل.' });
  }
});

// Backward-compatible all-users toggle for older primary-admin clients.
app.put('/system-lock', async (req, res) => {
  if (!canManageSystemLock(req)) return res.status(403).json({ error: 'forbidden' });
  try {
    const locked = req.body?.locked === true;
    const current = await readSystemLockConfig();
    const config = await saveSystemLockConfig({
      ...current,
      enabled: locked,
      lockAll: locked,
    });
    res.json({ ok: true, locked: config.enabled && config.lockAll, config });
  } catch (e) {
    console.warn('system-lock legacy save failed:', e && e.message ? e.message : e);
    res.status(503).json({ error: 'service_unavailable', message: 'الخدمة غير متاحة مؤقتًا. حاول مرة أخرى بعد قليل.' });
  }
});

app.get('/home-icons-visibility', async (req, res) => {
  try {
    const r = await pool.query(`SELECT value FROM app_settings WHERE key = 'home_icons_visibility' LIMIT 1`);
    if (r.rows.length === 0) return res.json({});
    const raw = String(r.rows[0].value || '').trim();
    if (!raw) return res.json({});
    try {
      return res.json(JSON.parse(raw));
    } catch (_) {
      return res.json({});
    }
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/users/:id/home-icon-order', async (req, res) => {
  try {
    const userId = parseInt(String(req.params.id), 10);
    if (!Number.isFinite(userId)) return res.status(400).json({ error: 'invalid user id' });
    const r = await pool.query(
      'SELECT icon_order_json FROM user_home_icon_orders WHERE user_id = $1',
      [userId]
    );
    if (r.rows.length === 0) return res.json({ iconOrder: [] });
    const raw = String(r.rows[0].icon_order_json || '').trim();
    if (!raw) return res.json({ iconOrder: [] });
    try {
      const parsed = JSON.parse(raw);
      return res.json({ iconOrder: Array.isArray(parsed) ? parsed : [] });
    } catch (_) {
      return res.json({ iconOrder: [] });
    }
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.put('/users/:id/home-icon-order', async (req, res) => {
  try {
    const userId = parseInt(String(req.params.id), 10);
    if (!Number.isFinite(userId)) return res.status(400).json({ error: 'invalid user id' });
    const requesterUserId = parseInt(String(req.body?.requesterUserId ?? ''), 10);
    if (!Number.isFinite(requesterUserId) || requesterUserId !== userId) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const owner = await pool.query('SELECT id FROM users WHERE id = $1', [userId]);
    if (owner.rows.length === 0) return res.status(404).json({ error: 'not found' });
    const iconOrder = req.body?.iconOrder;
    if (!Array.isArray(iconOrder)) return res.status(400).json({ error: 'iconOrder array required' });
    const cleaned = iconOrder
      .map((value) => String(value || '').trim())
      .filter((value) => value.length > 0);
    await pool.query(
      `INSERT INTO user_home_icon_orders (user_id, icon_order_json)
       VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET icon_order_json = EXCLUDED.icon_order_json`,
      [userId, JSON.stringify(cleaned)]
    );
    res.json({ ok: true, iconOrder: cleaned });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.put('/home-icons-visibility/:role', async (req, res) => {
  try {
    const role = String(req.params.role || '').trim();
    const allowedRoles = new Set(['site_engineer', 'site_engineer_manager', 'projects_manager', 'general_supervisor', 'operation_manager', 'app_admin', 'sub_admin', 'accountant', 'document_controller', 'technical_office', 'top_management', 'op_coordinator', 'qs', 'finance', 'purchaser']);
    if (!allowedRoles.has(role)) return res.status(400).json({ error: 'invalid role' });

    const requesterEmail = req.authUser ? req.authUser.emailNorm : '';
    if (requesterEmail !== PRIMARY_APP_ADMIN_EMAIL) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const icons = req.body?.icons;
    if (!icons || typeof icons !== 'object' || Array.isArray(icons)) {
      return res.status(400).json({ error: 'icons map required' });
    }

    const r = await pool.query(`SELECT value FROM app_settings WHERE key = 'home_icons_visibility' LIMIT 1`);
    let all = {};
    if (r.rows.length > 0) {
      try {
        all = JSON.parse(String(r.rows[0].value || '{}')) || {};
      } catch (_) {}
    }
    all[role] = {};
    for (const [key, value] of Object.entries(icons)) {
      all[role][String(key)] = value === true;
    }
    await pool.query(
      `INSERT INTO app_settings (key, value) VALUES ('home_icons_visibility', $1)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify(all)]
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// ——— Users ———
app.get('/users/by-email', async (req, res) => {
  try {
    const email = (req.query.email || '').trim().toLowerCase();
    // المسؤول الرئيسي غير موجود بالنسبة لأي شخص غيره.
    if (email === PRIMARY_APP_ADMIN_EMAIL && !isPrimaryViewer(req)) return res.json(null);
    const r = await pool.query('SELECT id, name, email, role FROM users WHERE email = $1', [email]);
    if (r.rows.length === 0) return res.json(null);
    const row = r.rows[0];
    res.json({
      id: parseInt(row.id),
      name: row.name,
      email: row.email,
      role: row.role,
      isPrimaryAdmin: email === PRIMARY_APP_ADMIN_EMAIL,
    });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/users', async (req, res) => {
  try {
    // الهوية من التوكن فقط (requesterEmail في الـ query كان يُزوَّر): المسؤول الرئيسي يرى نفسه، غيره لا.
    const viewerIsPrimary = isPrimaryViewer(req);
    const r = viewerIsPrimary
      ? await pool.query('SELECT id, name, email, role FROM users ORDER BY name')
      : await pool.query(
          'SELECT id, name, email, role FROM users WHERE lower(trim(email)) <> $1 ORDER BY name',
          [PRIMARY_APP_ADMIN_EMAIL],
        );
    const out = r.rows
      .map(row => ({ id: parseInt(row.id), name: row.name, email: row.email, role: row.role }))
      .filter((u) => viewerIsPrimary || String(u.email).trim().toLowerCase() !== PRIMARY_APP_ADMIN_EMAIL);
    res.json(out);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/users/site-engineers', async (req, res) => {
  try {
    const r = await pool.query(
      "SELECT id, name, email, role FROM users WHERE role = 'site_engineer' AND lower(trim(email)) <> $1 ORDER BY name",
      [PRIMARY_APP_ADMIN_EMAIL],
    );
    res.json(r.rows.map(row => ({ id: parseInt(row.id), name: row.name, email: row.email, role: row.role })));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.post('/users', async (req, res) => {
  try {
    if (!req.authUser) return res.status(401).json({ error: 'update_required' });
    const { name, email, role, password } = req.body;
    const pwd = (password != null && String(password).trim() !== '') ? String(password).trim() : '0000';
    const pwdHash = await hashPassword(pwd);
    const r = await pool.query(
      'INSERT INTO users (name, email, role, password) VALUES ($1, $2, $3, $4) RETURNING id',
      [name, (email || '').trim().toLowerCase(), role, pwdHash]
    );
    res.json(parseInt(r.rows[0].id));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.put('/users/:id', async (req, res) => {
  try {
    if (!req.authUser) return res.status(401).json({ error: 'update_required' });
    const requesterEmail = req.authUser.emailNorm;
    const target = await pool.query('SELECT email, role FROM users WHERE id = $1', [req.params.id]);
    if (target.rows.length === 0) return res.status(404).json({ error: 'not found' });
    const targetEmail = String(target.rows[0].email || '').trim().toLowerCase();
    // المسؤول الرئيسي غير موجود بالنسبة لغيره (404 مش 403).
    if (targetEmail === PRIMARY_APP_ADMIN_EMAIL && requesterEmail !== PRIMARY_APP_ADMIN_EMAIL) {
      return res.status(404).json({ error: 'not found' });
    }
    const { name, email, role, password } = req.body;
    let nextEmail = String(email || '').trim().toLowerCase();
    let nextRole = role;
    if (nextEmail === PRIMARY_APP_ADMIN_EMAIL && targetEmail !== PRIMARY_APP_ADMIN_EMAIL) {
      return res.status(403).json({ error: 'forbidden_primary_admin' });
    }
    if (targetEmail === PRIMARY_APP_ADMIN_EMAIL) {
      // حسابه هو: الاسم وكلمة السر فقط. البريد والدور مقفولان (حتى عليه هو).
      const storedRole = String(target.rows[0].role || '').trim();
      if (nextEmail !== PRIMARY_APP_ADMIN_EMAIL || String(role || '').trim() !== storedRole) {
        return res.status(403).json({ error: 'primary_admin_locked' });
      }
      nextEmail = String(target.rows[0].email);
      nextRole = target.rows[0].role;
    }
    const updates = ['name = $1', 'email = $2', 'role = $3'];
    const params = [name, nextEmail, nextRole];
    let i = 4;
    if (password != null && String(password).trim() !== '') {
      updates.push(`password = $${i}`);
      params.push(await hashPassword(String(password).trim()));
      i++;
    }
    params.push(req.params.id);
    // لو صاحب التوكن هو المسؤول الرئيسي ويعدّل صفّه: داخل transaction فيها bypass الـ trigger.
    await withPrimarySelfChange(pool, req, req.params.id, (db) =>
      db.query(`UPDATE users SET ${updates.join(', ')} WHERE id = $${i}`, params),
    );
    if (password != null && String(password).trim() !== '') {
      // تغيير كلمة السر يطرد المستخدم من كل أجهزته (ما عدا جلسة من غيّرها لنفسه).
      const targetId = parseInt(req.params.id, 10);
      if (targetId === req.authUser.id && req.authSessionId) {
        await pool.query(
          'UPDATE user_sessions SET revoked_at = NOW() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL',
          [targetId, req.authSessionId],
        );
      } else {
        await revokeUserSessions(pool, targetId);
      }
    }
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// تغيير كلمة سر مستخدم من لوحة التحكم (مسؤول التطبيق فقط). الكلمة تُخزَّن hash وتُلغى جلسات المستخدم.
app.put('/users/:id/password', async (req, res) => {
  try {
    if (!req.authUser) return res.status(401).json({ error: 'update_required' });
    if (req.authUser.role !== 'app_admin') return res.status(403).json({ error: 'forbidden' });
    const targetId = parseInt(req.params.id, 10);
    if (!Number.isInteger(targetId)) return res.status(400).json({ error: 'invalid id' });
    const raw = req.body && req.body.password;
    const pwd = raw == null ? '' : String(raw).trim();
    if (!pwd) return res.status(400).json({ error: 'password_required' });
    if (Buffer.byteLength(pwd, 'utf8') > MAX_PASSWORD_BYTES) {
      return res.status(400).json({ error: 'password_too_long' });
    }
    const target = await pool.query('SELECT email FROM users WHERE id = $1', [targetId]);
    if (target.rows.length === 0) return res.status(404).json({ error: 'not found' });
    const targetEmail = String(target.rows[0].email || '').trim().toLowerCase();
    if (targetEmail === PRIMARY_APP_ADMIN_EMAIL && req.authUser.emailNorm !== PRIMARY_APP_ADMIN_EMAIL) {
      return res.status(404).json({ error: 'not found' });
    }
    const pwdHash = await hashPassword(pwd);
    await withPrimarySelfChange(pool, req, targetId, (db) =>
      db.query('UPDATE users SET password = $1 WHERE id = $2', [pwdHash, targetId]),
    );
    // نفس منطق PUT /users/:id: الجلسات تُلغى (ما عدا جلسة من غيّر لنفسه).
    if (targetId === req.authUser.id && req.authSessionId) {
      await pool.query(
        'UPDATE user_sessions SET revoked_at = NOW() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL',
        [targetId, req.authSessionId],
      );
    } else {
      await revokeUserSessions(pool, targetId);
    }
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

async function deleteUserAndDependencies(client, userId) {
  const id = parseInt(userId, 10);
  if (Number.isNaN(id)) throw new Error('invalid user id');

  await client.query('DELETE FROM executed_plans WHERE user_id = $1', [id]);
  await client.query(
    'UPDATE executed_plans SET sem_resolved_by_user_id = NULL WHERE sem_resolved_by_user_id = $1',
    [id],
  );
  await client.query('DELETE FROM detailed_reports WHERE user_id = $1', [id]);
  await client.query('DELETE FROM attendance_records WHERE user_id = $1', [id]);
  await client.query('DELETE FROM daily_reports WHERE user_id = $1', [id]).catch(() => {});
  await client.query('DELETE FROM engineer_custody WHERE user_id = $1', [id]);
  await client.query('DELETE FROM engineer_balance WHERE user_id = $1', [id]);
  const lw = await client.query(
    'SELECT disbursement_permit_images_json, delivery_permit_images_json FROM location_withdrawal WHERE user_id = $1',
    [id],
  );
  for (const row of lw.rows) {
    await withdrawalDeletePermitBlobs(row);
  }
  await client.query('DELETE FROM location_withdrawal WHERE user_id = $1', [id]);
  await client.query('DELETE FROM withdrawal_requests WHERE engineer_user_id = $1', [id]);
  await client.query('DELETE FROM ir_mir_uploads WHERE user_id = $1', [id]);
  await client.query('DELETE FROM notifications WHERE recipient_user_id = $1', [id]);
  await client.query('DELETE FROM user_home_icon_orders WHERE user_id = $1', [id]);
  await client.query('UPDATE project_stock_ledger SET user_id = NULL WHERE user_id = $1', [id]);
}

app.delete('/users/:id', async (req, res) => {
  const client = await pool.connect();
  try {
    if (!req.authUser) return res.status(401).json({ error: 'update_required' });
    const requesterEmail = req.authUser.emailNorm;
    const userId = parseInt(req.params.id, 10);
    if (Number.isNaN(userId)) return res.status(400).json({ error: 'invalid id' });
    const target = await client.query('SELECT email FROM users WHERE id = $1', [userId]);
    if (target.rows.length === 0) return res.status(404).json({ error: 'not found' });
    const targetEmail = String(target.rows[0].email || '').trim().toLowerCase();
    if (targetEmail === PRIMARY_APP_ADMIN_EMAIL && requesterEmail !== PRIMARY_APP_ADMIN_EMAIL) {
      return res.status(404).json({ error: 'not found' });
    }
    // حذف حساب المسؤول الرئيسي ممنوع تماماً (حتى منه هو) — والـ trigger في القاعدة يمنعه كذلك.
    if (targetEmail === PRIMARY_APP_ADMIN_EMAIL) {
      return res.status(403).json({ error: 'primary_admin_locked' });
    }
    await client.query('BEGIN');
    await revokeUserSessions(client, userId);
    await deleteUserAndDependencies(client, userId);
    await client.query('DELETE FROM users WHERE id = $1', [userId]);
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (e) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {}
    const msg = String(e.message || e);
    if (msg.includes('foreign key') || msg.includes('violates')) {
      return res.status(409).json({
        error: 'user_has_linked_data',
        message: 'تعذر حذف المستخدم لوجود بيانات مرتبطة به في النظام',
      });
    }
    res.status(500).json({ error: msg });
  } finally {
    client.release();
  }
});

// ——— Projects ———
app.get('/projects', async (req, res) => {
  try {
    const r = await pool.query(
      'SELECT id, name, COALESCE(main_contractor, \'\') AS main_contractor FROM projects ORDER BY name'
    );
    res.json(
      r.rows.map((row) => ({
        id: parseInt(row.id),
        name: row.name,
        main_contractor: row.main_contractor || '',
      }))
    );
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.post('/projects', async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    const mainContractor = String(
      req.body?.main_contractor ?? req.body?.mainContractor ?? ''
    ).trim();
    if (!name) return res.status(400).json({ error: 'name required' });
    const r = await pool.query(
      `INSERT INTO projects (name, main_contractor)
       VALUES ($1, $2)
       ON CONFLICT ((lower(btrim(name)))) DO UPDATE SET
         name = EXCLUDED.name,
         main_contractor = CASE
           WHEN EXCLUDED.main_contractor <> '' THEN EXCLUDED.main_contractor
           ELSE projects.main_contractor
         END
       RETURNING id`,
      [name, mainContractor]
    );
    res.json(parseInt(r.rows[0].id));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.put('/projects/:id', async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    const mainContractor = String(
      req.body?.main_contractor ?? req.body?.mainContractor ?? ''
    ).trim();
    if (!name) return res.status(400).json({ error: 'name required' });
    await pool.query(
      'UPDATE projects SET name = $1, main_contractor = $2 WHERE id = $3',
      [name, mainContractor, req.params.id]
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

/** رقم طلب تسلسلي لأذن الصرف/التسليم (001, 002, …) */
app.post('/disbursement-notes/next-number', async (req, res) => {
  try {
    const r = await pool.query(
      'INSERT INTO disbursement_note_seq DEFAULT VALUES RETURNING id'
    );
    const n = parseInt(r.rows[0].id, 10);
    const padded = String(n).padStart(3, '0');
    res.json({ number: padded, id: n });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

/**
 * جداول قد تحتوي project_id بدون FK رسمي على projects.
 * تُحدَّث عند الدمج/التنظيف حتى لا تبقى مراجع يتيمة.
 */
const PROJECT_SOFT_REF_TABLES = [
  'attendance_records',
  'notifications',
];

async function reassignProjectSoftRefs(client, fromId, toId, toName, summary = {}) {
  for (const table of PROJECT_SOFT_REF_TABLES) {
    const exists = await client.query(
      `SELECT 1 FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = $1`,
      [table],
    );
    if (exists.rows.length === 0) continue;

    const cols = await client.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = $1
         AND column_name IN ('project_id', 'project_name')`,
      [table],
    );
    const names = new Set(cols.rows.map((r) => r.column_name));
    if (!names.has('project_id')) continue;

    const countBefore = await client.query(
      `SELECT COUNT(*)::int AS n FROM ${table} WHERE project_id = $1`,
      [fromId],
    );
    const n = countBefore.rows[0].n;
    if (n === 0) continue;

    if (names.has('project_name')) {
      await client.query(
        `UPDATE ${table}
         SET project_id = $1, project_name = $2
         WHERE project_id = $3`,
        [toId, toName, fromId],
      );
    } else {
      await client.query(
        `UPDATE ${table} SET project_id = $1 WHERE project_id = $2`,
        [toId, fromId],
      );
    }
    summary[table] = (summary[table] || 0) + n;
  }
  return summary;
}

/**
 * حذف مشروع.
 * اختياري: ?reassignTo=<id> ينقل كل صفوف project_id من المشروع المحذوف إلى الهدف
 * (مع تحديث project_name إن وُجد) ثم يحذف المشروع المكرر.
 */
app.delete('/projects/:id', async (req, res) => {
  const client = await pool.connect();
  try {
    const fromId = parseInt(String(req.params.id), 10);
    if (Number.isNaN(fromId)) return res.status(400).json({ error: 'invalid id' });
    const reassignRaw = req.query.reassignTo ?? req.body?.reassignTo;
    const reassignTo =
      reassignRaw != null && String(reassignRaw).trim() !== ''
        ? parseInt(String(reassignRaw), 10)
        : null;
    if (reassignRaw != null && String(reassignRaw).trim() !== '' && Number.isNaN(reassignTo)) {
      return res.status(400).json({ error: 'invalid reassignTo' });
    }
    if (reassignTo != null && reassignTo === fromId) {
      return res.status(400).json({ error: 'reassignTo_same_as_source' });
    }

    await client.query('BEGIN');
    const from = await client.query('SELECT id, name FROM projects WHERE id = $1', [fromId]);
    if (from.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'not found' });
    }

    const summary = {};
    if (reassignTo != null) {
      const to = await client.query('SELECT id, name FROM projects WHERE id = $1', [reassignTo]);
      if (to.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'reassign_target_not_found' });
      }
      const toName = String(to.rows[0].name || '');

      const fks = await client.query(`
        SELECT c.conrelid::regclass::text AS table_name, a.attname AS column_name
        FROM pg_constraint c
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
        WHERE c.contype = 'f'
          AND c.confrelid = 'public.projects'::regclass
          AND array_length(c.conkey, 1) = 1
        ORDER BY 1, 2
      `);

      for (const row of fks.rows) {
        if (row.column_name !== 'project_id') continue;
        const table = String(row.table_name);
        const bare = table.replace(/^public\./, '');
        const countBefore = await client.query(
          `SELECT COUNT(*)::int AS n FROM ${table} WHERE project_id = $1`,
          [fromId],
        );
        const n = countBefore.rows[0].n;
        if (n === 0) continue;

        const hasName = await client.query(
          `SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = $1 AND column_name = 'project_name'`,
          [bare],
        );
        if (hasName.rows.length) {
          await client.query(
            `UPDATE ${table}
             SET project_id = $1, project_name = $2
             WHERE project_id = $3`,
            [reassignTo, toName, fromId],
          );
        } else {
          await client.query(
            `UPDATE ${table} SET project_id = $1 WHERE project_id = $2`,
            [reassignTo, fromId],
          );
        }
        summary[bare] = n;
      }

      await reassignProjectSoftRefs(client, fromId, reassignTo, toName, summary);
    }

    await client.query('DELETE FROM project_stock WHERE project_id = $1', [fromId]);
    await client.query(
      `DELETE FROM project_stock_ledger WHERE project_id = $1`,
      [fromId],
    ).catch(() => {});
    await client.query('DELETE FROM project_locations WHERE project_id = $1', [fromId]);
    await client.query('DELETE FROM zones WHERE project_id = $1', [fromId]).catch(() => {});
    await client.query('DELETE FROM projects WHERE id = $1', [fromId]);
    await client.query('COMMIT');
    res.json({ ok: true, reassigned: summary });
  } catch (e) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {}
    res.status(500).json({ error: String(e.message) });
  } finally {
    client.release();
  }
});

/**
 * إعادة ربط مراجع يتيمة (مثل attendance بدون FK) من مشروع محذوف/قديم إلى مشروع قائم.
 * Body: { fromProjectId, toProjectId }
 */
app.post('/projects/reassign-orphans', async (req, res) => {
  const client = await pool.connect();
  try {
    const fromId = parseInt(String(req.body?.fromProjectId ?? req.body?.from_project_id ?? ''), 10);
    const toId = parseInt(String(req.body?.toProjectId ?? req.body?.to_project_id ?? ''), 10);
    if (Number.isNaN(fromId) || Number.isNaN(toId)) {
      return res.status(400).json({ error: 'fromProjectId and toProjectId required' });
    }
    if (fromId === toId) return res.status(400).json({ error: 'same_ids' });

    const to = await client.query('SELECT id, name FROM projects WHERE id = $1', [toId]);
    if (to.rows.length === 0) return res.status(404).json({ error: 'target_not_found' });
    const toName = String(to.rows[0].name || '');

    await client.query('BEGIN');
    const summary = await reassignProjectSoftRefs(client, fromId, toId, toName, {});
    await client.query('COMMIT');
    res.json({ ok: true, reassigned: summary, toProjectName: toName });
  } catch (e) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {}
    res.status(500).json({ error: String(e.message) });
  } finally {
    client.release();
  }
});

// ——— Project locations (هيكل مواقع المشروع: folder / work_site) ———
app.get('/project-locations', async (req, res) => {
  try {
    const r = await pool.query(
      'SELECT id, project_id, parent_id, name, type, display_order FROM project_locations WHERE project_id = $1 ORDER BY display_order, id',
      [req.query.projectId]
    );
    res.json(r.rows.map(row => ({
      id: parseInt(row.id),
      project_id: parseInt(row.project_id),
      parent_id: row.parent_id != null ? parseInt(row.parent_id) : null,
      name: row.name,
      type: row.type,
      display_order: parseInt(row.display_order || 0),
    })));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.post('/project-locations', async (req, res) => {
  try {
    const { projectId, parentId, name, type, display_order } = req.body;
    const order = display_order != null ? parseInt(display_order) : 0;
    const r = await pool.query(
      'INSERT INTO project_locations (project_id, parent_id, name, type, display_order) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [projectId, parentId ?? null, name, type || 'folder', order]
    );
    res.json(parseInt(r.rows[0].id));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.put('/project-locations/:id', async (req, res) => {
  try {
    const { name, display_order } = req.body;
    if (name != null) {
      await pool.query('UPDATE project_locations SET name = $1 WHERE id = $2', [name, req.params.id]);
    }
    if (display_order != null) {
      await pool.query('UPDATE project_locations SET display_order = $1 WHERE id = $2', [display_order, req.params.id]);
    }
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.delete('/project-locations/:id', async (req, res) => {
  try {
    // CASCADE in DB will delete children; optionally delete recursively in app for consistency
    await pool.query('DELETE FROM project_locations WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// Compatibility stubs: older mobile builds still load today's work plan via
// GET /zones then GET /buildings. The catalog tables/UI were removed; returning
// [] lets those clients continue and use project_locations instead of 404.
app.get('/zones', (_req, res) => {
  res.json([]);
});
app.get('/buildings', (_req, res) => {
  res.json([]);
});

// ——— Attendance ———

function attendanceSameProjectRecord(rec, projectId, projectName) {
  const wantName = String(projectName || '').trim();
  if (projectId != null && !Number.isNaN(projectId)) {
    const rid = rec.project_id != null ? parseInt(String(rec.project_id), 10) : null;
    if (rid === projectId) return true;
    if (rid == null && String(rec.project_name || '').trim() === wantName) return true;
    return false;
  }
  return String(rec.project_name || '').trim() === wantName;
}

async function duplicateCheckInMessageIfAny(pool, userId, calendarDate, projectId, projectName) {
  const r = await pool.query(
    `SELECT project_id, project_name, date_time FROM attendance_records
     WHERE user_id = $1 AND type = 'check_in'
     AND (
       calendar_date = $2
       OR (calendar_date IS NULL AND SUBSTRING(date_time, 1, 10) = $2)
     )
     ORDER BY date_time ASC`,
    [userId, calendarDate]
  );
  const records = r.rows;
  let lastSame = null;
  for (const rec of records) {
    if (attendanceSameProjectRecord(rec, projectId, projectName)) lastSame = rec;
  }
  if (!lastSame) return null;

  const lastTime = new Date(lastSame.date_time).getTime();
  const visitedOther = records.some((rec) => {
    if (attendanceSameProjectRecord(rec, projectId, projectName)) return false;
    return new Date(rec.date_time).getTime() > lastTime;
  });
  if (visitedOther) return null;
  return 'تم تسجيل الحضور مسبقاً لهذا المشروع اليوم. لا داعي لإعادة التسجيل مرة أخرى.';
}

async function duplicateCheckOutExists(pool, userId, calendarDate, projectId, projectName) {
  let dup;
  if (projectId != null && !Number.isNaN(projectId)) {
    dup = await pool.query(
      `SELECT id FROM attendance_records
       WHERE user_id = $1 AND type = 'check_out'
       AND (
         calendar_date = $2
         OR (calendar_date IS NULL AND SUBSTRING(date_time, 1, 10) = $2)
       )
       AND project_id = $3
       LIMIT 1`,
      [userId, calendarDate, projectId]
    );
  } else {
    dup = await pool.query(
      `SELECT id FROM attendance_records
       WHERE user_id = $1 AND type = 'check_out'
       AND (
         calendar_date = $2
         OR (calendar_date IS NULL AND SUBSTRING(date_time, 1, 10) = $2)
       )
       AND project_id IS NULL AND TRIM(COALESCE(project_name, '')) = TRIM($3::text)
       LIMIT 1`,
      [userId, calendarDate, projectName]
    );
  }
  return dup.rows.length > 0;
}

app.post('/attendance', async (req, res) => {
  try {
    const b = req.body;
    const userId = parseInt(String(b.userId || ''), 10);
    const type = String(b.type || '');
    let calendarDate = String(b.calendarDate || '').trim();
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    if (!dateRe.test(calendarDate) && b.dateTime) {
      const m = String(b.dateTime).match(/^(\d{4}-\d{2}-\d{2})/);
      if (m) calendarDate = m[1];
    }
    if (!Number.isInteger(userId) || (type !== 'check_in' && type !== 'check_out') || !dateRe.test(calendarDate)) {
      return res.status(400).json({ error: 'userId ونوع التسجيل (check_in / check_out) وcalendarDate بصيغة YYYY-MM-DD مطلوبة' });
    }
    const rawPid = b.projectId;
    const projectId =
      rawPid === null || rawPid === undefined || rawPid === ''
        ? null
        : parseInt(String(rawPid), 10);
    const projectName = b.projectName != null ? String(b.projectName) : '';

    if (type === 'check_in') {
      const checkInMsg = await duplicateCheckInMessageIfAny(
        pool,
        userId,
        calendarDate,
        Number.isNaN(projectId) ? null : projectId,
        projectName
      );
      if (checkInMsg) {
        return res.status(409).json({ error: checkInMsg });
      }
    } else {
      const checkOutDup = await duplicateCheckOutExists(
        pool,
        userId,
        calendarDate,
        Number.isNaN(projectId) ? null : projectId,
        projectName
      );
      if (checkOutDup) {
        return res.status(409).json({
          error:
            'تم تسجيل الانصراف مسبقاً لهذا المشروع اليوم. لا داعي لإعادة التسجيل مرة أخرى.',
        });
      }
    }

    const r = await pool.query(
      'INSERT INTO attendance_records (user_id, user_name, type, date_time, calendar_date, location, project_id, project_name, notes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id',
      [
        userId,
        b.userName,
        b.type,
        b.dateTime,
        calendarDate,
        b.location || '',
        Number.isNaN(projectId) ? null : projectId,
        b.projectName || null,
        b.notes || null,
      ]
    );
    const isCheckIn = String(b.type || '') === 'check_in';
    const actionLabel = isCheckIn ? 'الحضور' : 'الانصراف';
    const projectNameDisplay = String(b.projectName || '').trim() || 'بدون مشروع';
    const body = `قام "${String(b.userName || '')}" بتسجيل ${actionLabel} بمشروع "${projectNameDisplay}"`;
    await pool.query(
      `INSERT INTO notifications (
        recipient_user_id, recipient_role, title, body, event_type,
        actor_user_id, actor_user_name, project_name, created_at, is_read
      )
      SELECT id, role, $1, $2, $3, $4, $5, $6, $7, FALSE
      FROM users
      WHERE role IN ('site_engineer_manager', 'projects_manager', 'operation_manager', 'app_admin')
        AND LOWER(TRIM(email)) <> ALL($8::text[])`,
      [
        'تنبيه حضور/انصراف',
        body,
        `attendance_${String(b.type || '')}`,
        b.userId || null,
        b.userName || null,
        b.projectName || null,
        new Date().toISOString(),
        mutedAttendanceInsertEmailsLower(),
      ]
    );
    res.json(parseInt(r.rows[0].id));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/notifications', async (req, res) => {
  try {
    const userId = callerUserId(req, req.query.userId);
    if (!Number.isInteger(userId)) {
      return res.status(400).json({ error: 'userId is required' });
    }
    const rawLimit = parseInt(String(req.query.limit || ''), 10);
    const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 200) : 50;
    const rawOffset = parseInt(String(req.query.offset || ''), 10);
    const offset = Number.isInteger(rawOffset) && rawOffset > 0 ? rawOffset : 0;
    const mute = sqlHideAttendanceTodayTomorrow({ paramOffset: 4 });
    const hideAttendanceTodayTomorrow = await shouldHideAttendanceTodayTomorrowForUserId(pool, userId);
    const r = await pool.query(
      `SELECT * FROM notifications
       WHERE recipient_user_id = $1
       ${mute.sql}
       ORDER BY created_at DESC, id DESC
       LIMIT $2 OFFSET $3`,
      [userId, limit, offset, ...mute.paramsFromFlag(hideAttendanceTodayTomorrow)]
    );
    res.json(
      r.rows.map((row) => ({
        id: parseInt(row.id),
        recipient_user_id: parseInt(row.recipient_user_id),
        recipient_role: row.recipient_role,
        title: row.title,
        body: row.body,
        event_type: row.event_type,
        actor_user_id: row.actor_user_id != null ? parseInt(row.actor_user_id) : null,
        actor_user_name: row.actor_user_name,
        project_name: row.project_name,
        created_at: row.created_at,
        is_read: row.is_read === true,
        read_at: row.read_at,
        withdrawal_request_id:
          row.withdrawal_request_id != null ? parseInt(row.withdrawal_request_id, 10) : null,
        action_taken_at: row.action_taken_at,
        attachment_source: row.attachment_source ?? null,
        attachment_record_id:
          row.attachment_record_id != null ? parseInt(row.attachment_record_id, 10) : null,
        attachment_count:
          row.attachment_count != null ? parseInt(row.attachment_count, 10) : null,
      }))
    );
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/notifications/unread-count', async (req, res) => {
  try {
    const userId = callerUserId(req, req.query.userId);
    if (!Number.isInteger(userId)) {
      return res.status(400).json({ error: 'userId is required' });
    }
    const mute = sqlHideAttendanceTodayTomorrow({ paramOffset: 2 });
    const hideAttendanceTodayTomorrow = await shouldHideAttendanceTodayTomorrowForUserId(pool, userId);
    const r = await pool.query(
      `SELECT COUNT(*)::int AS count FROM notifications
       WHERE recipient_user_id = $1 AND is_read = FALSE
       ${mute.sql}`,
      [userId, ...mute.paramsFromFlag(hideAttendanceTodayTomorrow)]
    );
    res.json({ count: parseInt(r.rows[0]?.count || '0') });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.put('/notifications/:id/read', async (req, res) => {
  try {
    const notificationId = parseInt(String(req.params.id || ''), 10);
    const userId = callerUserId(req, req.body?.userId || req.query?.userId);
    if (!Number.isInteger(notificationId) || !Number.isInteger(userId)) {
      return res.status(400).json({ error: 'notification id and userId are required' });
    }
    await pool.query(
      'UPDATE notifications SET is_read = TRUE, read_at = $1 WHERE id = $2 AND recipient_user_id = $3',
      [new Date().toISOString(), notificationId, userId]
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.delete('/notifications/:id', async (req, res) => {
  try {
    const notificationId = parseInt(String(req.params.id || ''), 10);
    const userId = callerUserId(req, req.body?.userId || req.query?.userId);
    if (!Number.isInteger(notificationId) || !Number.isInteger(userId)) {
      return res.status(400).json({ error: 'notification id and userId are required' });
    }
    const existing = await pool.query(
      'SELECT withdrawal_request_id, action_taken_at FROM notifications WHERE id = $1 AND recipient_user_id = $2',
      [notificationId, userId],
    );
    if (existing.rows.length === 0) return res.status(404).json({ error: 'not found' });
    const row = existing.rows[0];
    if (row.withdrawal_request_id != null && row.action_taken_at == null) {
      return res.status(403).json({ error: 'action_required_before_delete' });
    }
    const r = await pool.query(
      'DELETE FROM notifications WHERE id = $1 AND recipient_user_id = $2',
      [notificationId, userId],
    );
    if (r.rowCount === 0) return res.status(404).json({ error: 'not found' });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/ir-mir/uploads', async (req, res) => {
  try {
    const projectId = parseInt(req.query.projectId ?? req.query.project_id ?? '', 10);
    if (Number.isNaN(projectId)) {
      return res.status(400).json({ error: 'projectId required' });
    }
    const kind = req.query.kind != null ? String(req.query.kind).trim().toLowerCase() : null;
    const mirName = req.query.mirName != null ? String(req.query.mirName).trim() : null;
    const locationIdRaw = req.query.locationId ?? req.query.location_id;
    const locationId =
      locationIdRaw != null && String(locationIdRaw).trim() !== ''
        ? parseInt(locationIdRaw, 10)
        : null;
    const phase = req.query.phase != null ? String(req.query.phase).trim().toLowerCase() : null;

    // قائمة خفيفة: بدون file_data (base64) — البايتات تُجلب عند فتح مرفق واحد.
    let sql =
      `SELECT id, project_id, user_id, user_name, kind, mir_name, location_id, phase,
              file_name, file_mime, notes, created_at,
              ${irMirSizeBytesSql()} AS size_bytes
       FROM ir_mir_uploads WHERE project_id = $1`;
    const params = [projectId];
    let i = 2;
    if (kind === 'mir' || kind === 'ir') {
      sql += ` AND kind = $${i}`;
      params.push(kind);
      i += 1;
    }
    if (mirName != null && mirName !== '') {
      sql += ` AND LOWER(TRIM(COALESCE(mir_name,''))) = LOWER(TRIM($${i}))`;
      params.push(mirName);
      i += 1;
    }
    if (locationId != null && !Number.isNaN(locationId)) {
      sql += ` AND location_id = $${i}`;
      params.push(locationId);
      i += 1;
    }
    if (phase != null && phase !== '') {
      sql += ` AND LOWER(TRIM(COALESCE(phase,''))) = LOWER(TRIM($${i}))`;
      params.push(phase);
      i += 1;
    }
    sql += ' ORDER BY created_at DESC, id DESC';
    const r = await pool.query(sql, params);
    res.json(
      r.rows.map((row) => ({
        id: parseInt(row.id, 10),
        project_id: parseInt(row.project_id, 10),
        user_id: parseInt(row.user_id, 10),
        user_name: row.user_name,
        kind: row.kind,
        mir_name: row.mir_name,
        location_id: row.location_id != null ? parseInt(row.location_id, 10) : null,
        phase: row.phase,
        file_name: row.file_name,
        file_mime: row.file_mime,
        file_data: '',
        size_bytes: row.size_bytes != null ? parseInt(row.size_bytes, 10) : null,
        notes: row.notes,
        created_at: row.created_at,
      })),
    );
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/ir-mir/uploads/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: 'invalid id' });
    const r = await pool.query(
      `SELECT id, project_id, user_id, user_name, kind, mir_name, location_id, phase,
              file_name, file_mime, file_data, notes, created_at,
              storage_backend, storage_key,
              ${irMirSizeBytesSql()} AS size_bytes
       FROM ir_mir_uploads WHERE id = $1`,
      [id],
    );
    if (r.rows.length === 0) return res.status(404).json({ error: 'not found' });
    const row = r.rows[0];
    const fileData = await irMirLoadFileDataUrl(row);
    if (!fileData) return res.status(404).json({ error: 'attachment_empty' });
    res.json({
      id: parseInt(row.id, 10),
      project_id: parseInt(row.project_id, 10),
      user_id: parseInt(row.user_id, 10),
      user_name: row.user_name,
      kind: row.kind,
      mir_name: row.mir_name,
      location_id: row.location_id != null ? parseInt(row.location_id, 10) : null,
      phase: row.phase,
      file_name: row.file_name,
      file_mime: row.file_mime,
      file_data: fileData,
      size_bytes: row.size_bytes != null ? parseInt(row.size_bytes, 10) : null,
      notes: row.notes,
      created_at: row.created_at,
    });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.post('/ir-mir/uploads', async (req, res) => {
  try {
    const b = req.body || {};
    const projectId = parseInt(b.projectId ?? b.project_id ?? '', 10);
    const userId = parseInt(b.userId ?? b.user_id ?? '', 10);
    const userName = String(b.userName ?? b.user_name ?? '').trim();
    const kind = String(b.kind ?? '').trim().toLowerCase();
    const fileName = String(b.fileName ?? b.file_name ?? '').trim();
    const fileMime = String(b.fileMime ?? b.file_mime ?? '').trim();
    let fileData = String(b.fileData ?? b.file_data ?? '').trim();
    const notes = b.notes != null ? String(b.notes).trim() : null;

    if (Number.isNaN(projectId) || Number.isNaN(userId) || !userName || !kind || !fileName || !fileMime || !fileData) {
      return res.status(400).json({ error: 'missing required fields' });
    }
    if (kind !== 'mir' && kind !== 'ir') {
      return res.status(400).json({ error: 'invalid kind' });
    }

    let mirName = b.mirName != null ? String(b.mirName).trim() : b.mir_name != null ? String(b.mir_name).trim() : null;
    let locationId =
      b.locationId != null ? parseInt(b.locationId, 10) : b.location_id != null ? parseInt(b.location_id, 10) : null;
    let phase = b.phase != null ? String(b.phase).trim().toLowerCase() : null;

    if (kind === 'mir') {
      if (!mirName) return res.status(400).json({ error: 'mirName required for MIR' });
      locationId = null;
      phase = null;
    } else {
      mirName = null;
      if (locationId == null || Number.isNaN(locationId)) {
        return res.status(400).json({ error: 'locationId required for IR' });
      }
      const allowedPhase = new Set(['first_fix', 'second_fix', 'finish']);
      if (!phase || !allowedPhase.has(phase)) {
        return res.status(400).json({ error: 'invalid phase for IR' });
      }
      const loc = await pool.query(
        'SELECT id, project_id, type FROM project_locations WHERE id = $1',
        [locationId],
      );
      if (loc.rows.length === 0) {
        return res.status(400).json({ error: 'location not found' });
      }
      if (parseInt(loc.rows[0].project_id, 10) !== projectId) {
        return res.status(400).json({ error: 'location project mismatch' });
      }
      const locType = String(loc.rows[0].type || '');
      if (locType !== 'work_site' && locType !== 'folder') {
        return res.status(400).json({ error: 'invalid location type' });
      }
    }

    const proj = await pool.query('SELECT id FROM projects WHERE id = $1', [projectId]);
    if (proj.rows.length === 0) return res.status(400).json({ error: 'project not found' });
    const usr = await pool.query('SELECT id, email, role FROM users WHERE id = $1', [userId]);
    if (usr.rows.length === 0) return res.status(400).json({ error: 'user not found' });
    const uploader = applyViewAsToUser(usr.rows[0], req);
    const uploaderRole = String(uploader.role || '').trim();
    if (uploaderRole !== 'site_engineer' && uploaderRole !== 'document_controller') {
      return res.status(403).json({ error: 'only site engineer or document controller can upload IR/MIR' });
    }

    const stored = await irMirStoreFileBlob({
      projectId,
      fileName,
      fileMime,
      fileData,
    });

    const ins = await pool.query(
      `INSERT INTO ir_mir_uploads (
        project_id, user_id, user_name, kind, mir_name, location_id, phase,
        file_name, file_mime, file_data, notes, created_at,
        storage_backend, storage_key, size_bytes
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
      RETURNING id`,
      [
        projectId,
        userId,
        userName,
        kind,
        mirName,
        locationId,
        phase,
        fileName,
        fileMime,
        stored.file_data,
        notes || null,
        new Date().toISOString(),
        stored.storage_backend,
        stored.storage_key,
        stored.size_bytes,
      ],
    );
    const uploadId = parseInt(ins.rows[0].id, 10);
    const projRes = await pool.query('SELECT name FROM projects WHERE id = $1', [projectId]);
    const projName = projRes.rows.length ? projRes.rows[0].name : null;
    const kindLabel = kind === 'mir' ? 'MIR' : 'IR';
    const extra =
      kind === 'mir' && mirName
        ? ` — اسم ${kindLabel}: ${mirName}`
        : kind === 'ir' && phase
          ? ` — مرحلة: ${phase}`
          : '';
    await notifyFileUpload(pool, userId, userName, {
      title: `رفع مستند ${kindLabel}`,
      body:
        `قام "${userName}" برفع ملف "${fileName}" (${kindLabel}) — مشروع "${projName || 'غير محدد'}"${extra}\n` +
        `رقم المرفق: ${uploadId}`,
      eventType: kind === 'mir' ? 'mir_upload' : 'ir_upload',
      projectName: projName,
      attachmentSource: 'ir_mir',
      attachmentRecordId: uploadId,
      attachmentCount: 1,
    });
    res.json(uploadId);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.delete('/ir-mir/uploads/:id', async (req, res) => {
  try {
    const requesterEmail = String(
      req.query.requesterEmail ?? req.body?.requesterEmail ?? '',
    )
      .trim()
      .toLowerCase();
    if (!primaryAdminPowersActive(requesterEmail, req)) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: 'invalid id' });
    const existing = await pool.query(
      `SELECT id, storage_backend, storage_key FROM ir_mir_uploads WHERE id = $1`,
      [id],
    );
    if (existing.rows.length === 0) return res.status(404).json({ error: 'not found' });
    const old = existing.rows[0];
    if (String(old.storage_backend) === 'r2' && old.storage_key) {
      await r2DeleteObject(old.storage_key);
    }
    const del = await pool.query('DELETE FROM ir_mir_uploads WHERE id = $1 RETURNING id', [
      id,
    ]);
    if (del.rowCount === 0) return res.status(404).json({ error: 'not found' });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

async function _mapMsSdRecordRow(row, attachments, includeAudit, { includeFileData = true } = {}) {
  const out = {
    id: parseInt(row.id, 10),
    project_id: parseInt(row.project_id, 10),
    kind: row.kind,
    record_name: row.record_name,
    notes: row.notes,
    attachments: (attachments || []).map((a) => ({
      id: parseInt(a.id, 10),
      record_id: parseInt(a.record_id, 10),
      file_name: a.file_name,
      file_mime: a.file_mime,
      file_data: includeFileData ? a.file_data : '',
      size_bytes:
        a.size_bytes != null
          ? parseInt(a.size_bytes, 10)
          : a.data_len != null
            ? Math.floor((parseInt(a.data_len, 10) * 3) / 4)
            : null,
      created_at: a.created_at,
    })),
  };
  if (includeAudit) {
    out.user_id = parseInt(row.user_id, 10);
    out.user_name = row.user_name;
    out.created_at = row.created_at;
  }
  return out;
}

app.get('/ms-sd/records', async (req, res) => {
  try {
    const projectId = parseInt(req.query.projectId ?? req.query.project_id ?? '', 10);
    if (Number.isNaN(projectId)) {
      return res.status(400).json({ error: 'projectId required' });
    }
    const kind = String(req.query.kind ?? '').trim().toLowerCase();
    if (kind !== 'ms' && kind !== 'sd') {
      return res.status(400).json({ error: 'kind must be ms or sd' });
    }
    const requesterEmail = String(req.query.requesterEmail ?? '').trim();
    const includeAudit = _isPrimaryAppAdminEmail(requesterEmail, req);

    const recs = await pool.query(
      `SELECT id, project_id, user_id, user_name, kind, record_name, notes, created_at
       FROM ms_sd_records
       WHERE project_id = $1 AND kind = $2
       ORDER BY created_at DESC, id DESC`,
      [projectId, kind],
    );
    const out = [];
    for (const row of recs.rows) {
      const att = await pool.query(
        `SELECT id, record_id, file_name, file_mime, created_at,
                ${attachmentSizeBytesSql()} AS size_bytes
         FROM ms_sd_attachments WHERE record_id = $1 ORDER BY id ASC`,
        [row.id],
      );
      out.push(await _mapMsSdRecordRow(row, att.rows, includeAudit, { includeFileData: false }));
    }
    res.json(out);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/ms-sd/attachments/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: 'invalid id' });
    const r = await pool.query(
      `SELECT id, record_id, file_name, file_mime, file_data, created_at,
              storage_backend, storage_key,
              ${attachmentSizeBytesSql()} AS size_bytes
       FROM ms_sd_attachments WHERE id = $1`,
      [id],
    );
    if (r.rows.length === 0) return res.status(404).json({ error: 'not found' });
    const a = r.rows[0];
    const fileData = await loadAttachmentFileDataUrl(a);
    if (!fileData) return res.status(404).json({ error: 'attachment_empty' });
    res.json({
      id: parseInt(a.id, 10),
      record_id: parseInt(a.record_id, 10),
      file_name: a.file_name,
      file_mime: a.file_mime,
      file_data: fileData,
      size_bytes: a.size_bytes != null ? parseInt(a.size_bytes, 10) : null,
      created_at: a.created_at,
    });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.post('/ms-sd/records', async (req, res) => {
  try {
    const b = req.body || {};
    const projectId = parseInt(b.projectId ?? b.project_id ?? '', 10);
    const userId = parseInt(b.userId ?? b.user_id ?? '', 10);
    const userName = String(b.userName ?? b.user_name ?? '').trim();
    const kind = String(b.kind ?? '').trim().toLowerCase();
    const recordName = String(b.recordName ?? b.record_name ?? '').trim();
    const notes = b.notes != null ? String(b.notes).trim() : null;
    const attachments = Array.isArray(b.attachments) ? b.attachments : [];

    if (
      Number.isNaN(projectId) ||
      Number.isNaN(userId) ||
      !userName ||
      !recordName ||
      (kind !== 'ms' && kind !== 'sd') ||
      attachments.length === 0
    ) {
      return res.status(400).json({ error: 'missing required fields' });
    }

    const usr = await pool.query('SELECT id, email, role FROM users WHERE id = $1', [userId]);
    if (usr.rows.length === 0) return res.status(400).json({ error: 'user not found' });
    const uploader = applyViewAsToUser(usr.rows[0], req);
    if (String(uploader.role) !== 'document_controller') {
      return res.status(403).json({ error: 'only document controller can upload' });
    }

    const proj = await pool.query('SELECT id FROM projects WHERE id = $1', [projectId]);
    if (proj.rows.length === 0) return res.status(400).json({ error: 'project not found' });

    const prepared = [];
    for (const raw of attachments) {
      const fileName = String(raw.fileName ?? raw.file_name ?? '').trim();
      let fileMime = String(raw.fileMime ?? raw.file_mime ?? '').trim();
      let fileData = String(raw.fileData ?? raw.file_data ?? '').trim();
      if (!fileName || !fileData) {
        return res.status(400).json({ error: 'invalid attachment' });
      }
      const norm = _normalizeMsSdFileData(fileMime, fileData);
      fileMime = norm.mime;
      fileData = norm.data;
      if (_estimateBase64PayloadBytes(fileData) > MS_SD_MAX_FILE_BYTES) {
        return res.status(400).json({ error: `file too large (max ${MS_SD_MAX_FILE_BYTES} bytes)` });
      }
      prepared.push({ fileName, fileMime, fileData });
    }

    const createdAt = new Date().toISOString();
    const ins = await pool.query(
      `INSERT INTO ms_sd_records (
        project_id, user_id, user_name, kind, record_name, notes, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [projectId, userId, userName, kind, recordName, notes || null, createdAt],
    );
    const recordId = parseInt(ins.rows[0].id, 10);
    for (const att of prepared) {
      const stored = await storeModuleAttachmentBlob({
        keyPrefix: 'ms-sd',
        ownerId: recordId,
        fileName: att.fileName,
        fileMime: att.fileMime,
        fileData: att.fileData,
      });
      await pool.query(
        `INSERT INTO ms_sd_attachments (
          record_id, file_name, file_mime, file_data, created_at,
          storage_backend, storage_key, size_bytes
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          recordId,
          att.fileName,
          att.fileMime,
          stored.file_data,
          createdAt,
          stored.storage_backend,
          stored.storage_key,
          stored.size_bytes,
        ],
      );
    }

    const projRes = await pool.query('SELECT name FROM projects WHERE id = $1', [projectId]);
    const projName = projRes.rows.length ? projRes.rows[0].name : null;
    const kindLabel = kind === 'sd' ? 'SD' : 'MS';
    await notifyFileUpload(pool, userId, userName, {
      title: `رفع ${kindLabel} جديد`,
      body:
        `قام "${userName}" بإضافة "${recordName}" (${kindLabel}) — مشروع "${projName || 'غير محدد'}"\n` +
        `رقم السجل: ${recordId}`,
      eventType: kind === 'sd' ? 'sd_upload' : 'ms_upload',
      projectName: projName,
      attachmentSource: 'ms_sd',
      attachmentRecordId: recordId,
      attachmentCount: attachments.length,
    });

    res.json(recordId);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.patch('/ms-sd/records/:id', async (req, res) => {
  try {
    const requesterEmail = String(
      req.query.requesterEmail ?? req.body?.requesterEmail ?? '',
    ).trim();
    if (!_isPrimaryAppAdminEmail(requesterEmail, req)) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: 'invalid id' });

    const existing = await pool.query('SELECT * FROM ms_sd_records WHERE id = $1', [id]);
    if (existing.rows.length === 0) return res.status(404).json({ error: 'not found' });

    const b = req.body || {};
    const recordName =
      b.recordName != null
        ? String(b.recordName).trim()
        : b.record_name != null
          ? String(b.record_name).trim()
          : null;
    const notes = b.notes !== undefined ? (b.notes != null ? String(b.notes).trim() : null) : undefined;
    const removeIds = Array.isArray(b.removeAttachmentIds)
      ? b.removeAttachmentIds
      : Array.isArray(b.remove_attachment_ids)
        ? b.remove_attachment_ids
        : [];
    const addAttachments = Array.isArray(b.addAttachments)
      ? b.addAttachments
      : Array.isArray(b.add_attachments)
        ? b.add_attachments
        : [];

    if (recordName !== null && recordName === '') {
      return res.status(400).json({ error: 'recordName cannot be empty' });
    }

    if (recordName !== null || notes !== undefined) {
      const fields = [];
      const params = [];
      let i = 1;
      if (recordName !== null) {
        fields.push(`record_name = $${i}`);
        params.push(recordName);
        i += 1;
      }
      if (notes !== undefined) {
        fields.push(`notes = $${i}`);
        params.push(notes || null);
        i += 1;
      }
      params.push(id);
      await pool.query(
        `UPDATE ms_sd_records SET ${fields.join(', ')} WHERE id = $${i}`,
        params,
      );
    }

    for (const rawId of removeIds) {
      const attId = parseInt(rawId, 10);
      if (Number.isNaN(attId)) continue;
      const oldAtt = await pool.query(
        `SELECT storage_backend, storage_key FROM ms_sd_attachments
         WHERE id = $1 AND record_id = $2`,
        [attId, id],
      );
      if (oldAtt.rows.length > 0) {
        await deleteAttachmentR2Object(oldAtt.rows[0]);
      }
      await pool.query(
        'DELETE FROM ms_sd_attachments WHERE id = $1 AND record_id = $2',
        [attId, id],
      );
    }

    const now = new Date().toISOString();
    for (const raw of addAttachments) {
      const fileName = String(raw.fileName ?? raw.file_name ?? '').trim();
      let fileMime = String(raw.fileMime ?? raw.file_mime ?? '').trim();
      let fileData = String(raw.fileData ?? raw.file_data ?? '').trim();
      if (!fileName || !fileData) {
        return res.status(400).json({ error: 'invalid attachment' });
      }
      const norm = _normalizeMsSdFileData(fileMime, fileData);
      fileMime = norm.mime;
      fileData = norm.data;
      if (_estimateBase64PayloadBytes(fileData) > MS_SD_MAX_FILE_BYTES) {
        return res.status(400).json({ error: `file too large (max ${MS_SD_MAX_FILE_BYTES} bytes)` });
      }
      const stored = await storeModuleAttachmentBlob({
        keyPrefix: 'ms-sd',
        ownerId: id,
        fileName,
        fileMime,
        fileData,
      });
      await pool.query(
        `INSERT INTO ms_sd_attachments (
          record_id, file_name, file_mime, file_data, created_at,
          storage_backend, storage_key, size_bytes
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          id,
          fileName,
          fileMime,
          stored.file_data,
          now,
          stored.storage_backend,
          stored.storage_key,
          stored.size_bytes,
        ],
      );
    }

    const remain = await pool.query(
      'SELECT COUNT(*)::int AS c FROM ms_sd_attachments WHERE record_id = $1',
      [id],
    );
    if (parseInt(remain.rows[0].c, 10) === 0) {
      return res.status(400).json({ error: 'record must have at least one attachment' });
    }

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.delete('/ms-sd/records/:id', async (req, res) => {
  try {
    const requesterEmail = String(
      req.query.requesterEmail ?? req.body?.requesterEmail ?? '',
    ).trim();
    if (!_isPrimaryAppAdminEmail(requesterEmail, req)) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: 'invalid id' });
    await purgeChildAttachmentsR2(pool, 'ms_sd_attachments', id);
    const del = await pool.query('DELETE FROM ms_sd_records WHERE id = $1 RETURNING id', [id]);
    if (del.rowCount === 0) return res.status(404).json({ error: 'not found' });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

async function _mapMosItpRecordRow(row, attachments, includeAudit, { includeFileData = true } = {}) {
  const out = {
    id: parseInt(row.id, 10),
    project_id: parseInt(row.project_id, 10),
    kind: row.kind,
    record_name: row.record_name,
    notes: row.notes,
    attachments: (attachments || []).map((a) => ({
      id: parseInt(a.id, 10),
      record_id: parseInt(a.record_id, 10),
      file_name: a.file_name,
      file_mime: a.file_mime,
      file_data: includeFileData ? a.file_data : '',
      size_bytes:
        a.size_bytes != null
          ? parseInt(a.size_bytes, 10)
          : a.data_len != null
            ? Math.floor((parseInt(a.data_len, 10) * 3) / 4)
            : null,
      created_at: a.created_at,
    })),
  };
  if (includeAudit) {
    out.user_id = parseInt(row.user_id, 10);
    out.user_name = row.user_name;
    out.created_at = row.created_at;
  }
  return out;
}

app.get('/mos-itp/records', async (req, res) => {
  try {
    const projectId = parseInt(req.query.projectId ?? req.query.project_id ?? '', 10);
    if (Number.isNaN(projectId)) {
      return res.status(400).json({ error: 'projectId required' });
    }
    const kind = String(req.query.kind ?? '').trim().toLowerCase();
    if (kind !== 'mos' && kind !== 'itp') {
      return res.status(400).json({ error: 'kind must be mos or itp' });
    }
    const requesterEmail = String(req.query.requesterEmail ?? '').trim();
    const includeAudit = _isPrimaryAppAdminEmail(requesterEmail, req);

    const recs = await pool.query(
      `SELECT id, project_id, user_id, user_name, kind, record_name, notes, created_at
       FROM mos_itp_records
       WHERE project_id = $1 AND kind = $2
       ORDER BY created_at DESC, id DESC`,
      [projectId, kind],
    );
    const out = [];
    for (const row of recs.rows) {
      const att = await pool.query(
        `SELECT id, record_id, file_name, file_mime, created_at,
                ${attachmentSizeBytesSql()} AS size_bytes
         FROM mos_itp_attachments WHERE record_id = $1 ORDER BY id ASC`,
        [row.id],
      );
      out.push(await _mapMosItpRecordRow(row, att.rows, includeAudit, { includeFileData: false }));
    }
    res.json(out);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/mos-itp/attachments/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: 'invalid id' });
    const r = await pool.query(
      `SELECT id, record_id, file_name, file_mime, file_data, created_at,
              storage_backend, storage_key,
              ${attachmentSizeBytesSql()} AS size_bytes
       FROM mos_itp_attachments WHERE id = $1`,
      [id],
    );
    if (r.rows.length === 0) return res.status(404).json({ error: 'not found' });
    const a = r.rows[0];
    const fileData = await loadAttachmentFileDataUrl(a);
    if (!fileData) return res.status(404).json({ error: 'attachment_empty' });
    res.json({
      id: parseInt(a.id, 10),
      record_id: parseInt(a.record_id, 10),
      file_name: a.file_name,
      file_mime: a.file_mime,
      file_data: fileData,
      size_bytes: a.size_bytes != null ? parseInt(a.size_bytes, 10) : null,
      created_at: a.created_at,
    });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.post('/mos-itp/records', async (req, res) => {
  try {
    const b = req.body || {};
    const projectId = parseInt(b.projectId ?? b.project_id ?? '', 10);
    const userId = parseInt(b.userId ?? b.user_id ?? '', 10);
    const userName = String(b.userName ?? b.user_name ?? '').trim();
    const kind = String(b.kind ?? '').trim().toLowerCase();
    const recordName = String(b.recordName ?? b.record_name ?? '').trim();
    const notes = b.notes != null ? String(b.notes).trim() : null;
    const attachments = Array.isArray(b.attachments) ? b.attachments : [];

    if (
      Number.isNaN(projectId) ||
      Number.isNaN(userId) ||
      !userName ||
      !recordName ||
      (kind !== 'mos' && kind !== 'itp') ||
      attachments.length === 0
    ) {
      return res.status(400).json({ error: 'missing required fields' });
    }

    const usr = await pool.query('SELECT id, email, role FROM users WHERE id = $1', [userId]);
    if (usr.rows.length === 0) return res.status(400).json({ error: 'user not found' });
    const uploader = applyViewAsToUser(usr.rows[0], req);
    if (String(uploader.role) !== 'document_controller') {
      return res.status(403).json({ error: 'only document controller can upload' });
    }

    const proj = await pool.query('SELECT id FROM projects WHERE id = $1', [projectId]);
    if (proj.rows.length === 0) return res.status(400).json({ error: 'project not found' });

    const prepared = [];
    for (const raw of attachments) {
      const fileName = String(raw.fileName ?? raw.file_name ?? '').trim();
      let fileMime = String(raw.fileMime ?? raw.file_mime ?? '').trim();
      let fileData = String(raw.fileData ?? raw.file_data ?? '').trim();
      if (!fileName || !fileData) {
        return res.status(400).json({ error: 'invalid attachment' });
      }
      const norm = _normalizeMsSdFileData(fileMime, fileData);
      fileMime = norm.mime;
      fileData = norm.data;
      if (_estimateBase64PayloadBytes(fileData) > MS_SD_MAX_FILE_BYTES) {
        return res.status(400).json({ error: `file too large (max ${MS_SD_MAX_FILE_BYTES} bytes)` });
      }
      prepared.push({ fileName, fileMime, fileData });
    }

    const createdAt = new Date().toISOString();
    const ins = await pool.query(
      `INSERT INTO mos_itp_records (
        project_id, user_id, user_name, kind, record_name, notes, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [projectId, userId, userName, kind, recordName, notes || null, createdAt],
    );
    const recordId = parseInt(ins.rows[0].id, 10);
    for (const att of prepared) {
      const stored = await storeModuleAttachmentBlob({
        keyPrefix: 'mos-itp',
        ownerId: recordId,
        fileName: att.fileName,
        fileMime: att.fileMime,
        fileData: att.fileData,
      });
      await pool.query(
        `INSERT INTO mos_itp_attachments (
          record_id, file_name, file_mime, file_data, created_at,
          storage_backend, storage_key, size_bytes
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          recordId,
          att.fileName,
          att.fileMime,
          stored.file_data,
          createdAt,
          stored.storage_backend,
          stored.storage_key,
          stored.size_bytes,
        ],
      );
    }

    const projRes = await pool.query('SELECT name FROM projects WHERE id = $1', [projectId]);
    const projName = projRes.rows.length ? projRes.rows[0].name : null;
    const kindLabel = kind === 'itp' ? 'ITP' : 'MoS';
    await notifyFileUpload(pool, userId, userName, {
      title: `رفع ${kindLabel} جديد`,
      body:
        `قام "${userName}" بإضافة "${recordName}" (${kindLabel}) — مشروع "${projName || 'غير محدد'}"\n` +
        `رقم السجل: ${recordId}`,
      eventType: kind === 'itp' ? 'itp_upload' : 'mos_upload',
      projectName: projName,
      attachmentSource: 'mos_itp',
      attachmentRecordId: recordId,
      attachmentCount: attachments.length,
    });

    res.json(recordId);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.patch('/mos-itp/records/:id', async (req, res) => {
  try {
    const requesterEmail = String(
      req.query.requesterEmail ?? req.body?.requesterEmail ?? '',
    ).trim();
    if (!_isPrimaryAppAdminEmail(requesterEmail, req)) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: 'invalid id' });

    const existing = await pool.query('SELECT * FROM mos_itp_records WHERE id = $1', [id]);
    if (existing.rows.length === 0) return res.status(404).json({ error: 'not found' });

    const b = req.body || {};
    const recordName =
      b.recordName != null
        ? String(b.recordName).trim()
        : b.record_name != null
          ? String(b.record_name).trim()
          : null;
    const notes = b.notes !== undefined ? (b.notes != null ? String(b.notes).trim() : null) : undefined;
    const removeIds = Array.isArray(b.removeAttachmentIds)
      ? b.removeAttachmentIds
      : Array.isArray(b.remove_attachment_ids)
        ? b.remove_attachment_ids
        : [];
    const addAttachments = Array.isArray(b.addAttachments)
      ? b.addAttachments
      : Array.isArray(b.add_attachments)
        ? b.add_attachments
        : [];

    if (recordName !== null && recordName === '') {
      return res.status(400).json({ error: 'recordName cannot be empty' });
    }

    if (recordName !== null || notes !== undefined) {
      const fields = [];
      const params = [];
      let i = 1;
      if (recordName !== null) {
        fields.push(`record_name = $${i}`);
        params.push(recordName);
        i += 1;
      }
      if (notes !== undefined) {
        fields.push(`notes = $${i}`);
        params.push(notes || null);
        i += 1;
      }
      params.push(id);
      await pool.query(
        `UPDATE mos_itp_records SET ${fields.join(', ')} WHERE id = $${i}`,
        params,
      );
    }

    for (const rawId of removeIds) {
      const attId = parseInt(rawId, 10);
      if (Number.isNaN(attId)) continue;
      const oldAtt = await pool.query(
        `SELECT storage_backend, storage_key FROM mos_itp_attachments
         WHERE id = $1 AND record_id = $2`,
        [attId, id],
      );
      if (oldAtt.rows.length > 0) {
        await deleteAttachmentR2Object(oldAtt.rows[0]);
      }
      await pool.query(
        'DELETE FROM mos_itp_attachments WHERE id = $1 AND record_id = $2',
        [attId, id],
      );
    }

    const now = new Date().toISOString();
    for (const raw of addAttachments) {
      const fileName = String(raw.fileName ?? raw.file_name ?? '').trim();
      let fileMime = String(raw.fileMime ?? raw.file_mime ?? '').trim();
      let fileData = String(raw.fileData ?? raw.file_data ?? '').trim();
      if (!fileName || !fileData) {
        return res.status(400).json({ error: 'invalid attachment' });
      }
      const norm = _normalizeMsSdFileData(fileMime, fileData);
      fileMime = norm.mime;
      fileData = norm.data;
      if (_estimateBase64PayloadBytes(fileData) > MS_SD_MAX_FILE_BYTES) {
        return res.status(400).json({ error: `file too large (max ${MS_SD_MAX_FILE_BYTES} bytes)` });
      }
      const stored = await storeModuleAttachmentBlob({
        keyPrefix: 'mos-itp',
        ownerId: id,
        fileName,
        fileMime,
        fileData,
      });
      await pool.query(
        `INSERT INTO mos_itp_attachments (
          record_id, file_name, file_mime, file_data, created_at,
          storage_backend, storage_key, size_bytes
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          id,
          fileName,
          fileMime,
          stored.file_data,
          now,
          stored.storage_backend,
          stored.storage_key,
          stored.size_bytes,
        ],
      );
    }

    const remain = await pool.query(
      'SELECT COUNT(*)::int AS c FROM mos_itp_attachments WHERE record_id = $1',
      [id],
    );
    if (parseInt(remain.rows[0].c, 10) === 0) {
      return res.status(400).json({ error: 'record must have at least one attachment' });
    }

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.delete('/mos-itp/records/:id', async (req, res) => {
  try {
    const requesterEmail = String(
      req.query.requesterEmail ?? req.body?.requesterEmail ?? '',
    ).trim();
    if (!_isPrimaryAppAdminEmail(requesterEmail, req)) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: 'invalid id' });
    await purgeChildAttachmentsR2(pool, 'mos_itp_attachments', id);
    const del = await pool.query('DELETE FROM mos_itp_records WHERE id = $1 RETURNING id', [id]);
    if (del.rowCount === 0) return res.status(404).json({ error: 'not found' });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/attendance', async (req, res) => {
  try {
    const r = await pool.query('SELECT * FROM attendance_records ORDER BY date_time DESC');
    // المسؤول الرئيسي ليس من العاملين: سجلاته لا تظهر لغيره في الحضور والتقارير.
    const hiddenId = req.hiddenPrimaryUserId;
    res.json(r.rows.filter(row => hiddenId == null || parseInt(row.user_id) !== hiddenId).map(row => ({
      id: parseInt(row.id), user_id: parseInt(row.user_id), user_name: row.user_name, type: row.type,
      date_time: row.date_time, location: row.location, project_id: row.project_id ? parseInt(row.project_id) : null, project_name: row.project_name, notes: row.notes
    })));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/attendance/by-user/:userId', async (req, res) => {
  try {
    const r = await pool.query('SELECT * FROM attendance_records WHERE user_id = $1 ORDER BY date_time DESC', [req.params.userId]);
    res.json(r.rows.map(row => ({
      id: parseInt(row.id), user_id: parseInt(row.user_id), user_name: row.user_name, type: row.type,
      date_time: row.date_time, location: row.location, project_id: row.project_id ? parseInt(row.project_id) : null, project_name: row.project_name, notes: row.notes
    })));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.delete('/attendance/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM attendance_records WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// ——— Materials ———
app.get('/materials', async (req, res) => {
  try {
    const r = await pool.query('SELECT name FROM materials ORDER BY name');
    res.json(r.rows.map(row => row.name));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/materials/with-ids', async (req, res) => {
  try {
    const r = await pool.query('SELECT id, name FROM materials ORDER BY name');
    res.json(r.rows.map(row => ({ id: parseInt(row.id), name: row.name })));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.post('/materials', async (req, res) => {
  try {
    const r = await pool.query('INSERT INTO materials (name) VALUES ($1) RETURNING id', [req.body.name]);
    res.json(parseInt(r.rows[0].id));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.put('/materials/:id', async (req, res) => {
  try {
    await pool.query('UPDATE materials SET name = $1 WHERE id = $2', [req.body.name, req.params.id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.delete('/materials/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM materials WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});


// ——— Engineer balance & custody ———
async function ensureEngineerCustodyActorColumns() {
  try {
    await pool.query(
      `ALTER TABLE engineer_custody ADD COLUMN IF NOT EXISTS actor_user_id INTEGER`,
    );
    await pool.query(
      `ALTER TABLE engineer_custody ADD COLUMN IF NOT EXISTS actor_user_name TEXT`,
    );
    await pool.query(
      `ALTER TABLE engineer_custody ADD COLUMN IF NOT EXISTS actor_role TEXT`,
    );
    await pool.query(
      `ALTER TABLE engineer_custody ADD COLUMN IF NOT EXISTS document_path TEXT`,
    );
    await pool.query(
      `ALTER TABLE engineer_custody ADD COLUMN IF NOT EXISTS balance_after NUMERIC`,
    );
  } catch (e) {
    console.warn('ensureEngineerCustodyActorColumns:', e.message);
  }
}

app.get('/engineer-balance/:userId', async (req, res) => {
  try {
    const r = await pool.query('SELECT balance FROM engineer_balance WHERE user_id = $1', [req.params.userId]);
    res.json(r.rows.length ? parseFloat(r.rows[0].balance) : 0);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.post('/engineer-balance', async (req, res) => {
  try {
    const { userId, balance } = req.body;
    await pool.query('INSERT INTO engineer_balance (user_id, balance) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET balance = $2', [userId, balance]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.post('/custody', async (req, res) => {
  try {
    const { userId, amount, note } = req.body;
    const documentPathRaw = req.body?.documentPath ?? req.body?.document_path ?? null;
    const documentPath = documentPathRaw
      ? await storeInlineBlob({
          keyPrefix: 'custody',
          ownerId: userId,
          raw: documentPathRaw,
          fileName: 'custody-document',
        })
      : null;
    const now = new Date().toISOString();
    const ins = await pool.query(
      'INSERT INTO engineer_custody (user_id, amount, created_at, note, movement_type, document_path) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [userId, amount, now, note || '', 'custody', documentPath || null]
    );
    const custodyId = parseInt(ins.rows[0].id, 10);
    const r = await pool.query('SELECT balance FROM engineer_balance WHERE user_id = $1', [userId]);
    const current = r.rows.length ? parseFloat(r.rows[0].balance) : 0;
    // Custody = company gives cash to engineer → balance (what we owe) decreases
    await pool.query('INSERT INTO engineer_balance (user_id, balance) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET balance = $2', [userId, current - parseFloat(amount)]);
    if (documentPath) {
      const owner = await pool.query('SELECT name FROM users WHERE id = $1', [userId]);
      const ownerName = owner.rows.length ? owner.rows[0].name : '';
      await notifyFileUpload(pool, userId, ownerName, {
        title: 'مستند عهدة',
        body:
          `تم إرفاق مستند مع عهدة "${ownerName}" بمبلغ ${amount}\n` +
          `رقم الحركة: ${custodyId}`,
        eventType: 'custody_document_upload',
        attachmentSource: 'custody',
        attachmentRecordId: custodyId,
        attachmentCount: 1,
      });
    }
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.post('/balance-movement', async (req, res) => {
  try {
    const b = req.body || {};
    const userId = parseInt(b.userId, 10);
    const amount = parseFloat(b.amount);
    const note = b.note || '';
    const movementType = b.movementType || b.movement_type;
    const rawActorId = b.actorUserId != null ? parseInt(b.actorUserId, 10) : null;
    const actorUserId = Number.isNaN(rawActorId) ? null : rawActorId;
    const actorUserName = (b.actorUserName || b.actor_user_name || '').toString().trim() || null;
    let actorRole = (b.actorRole || b.actor_role || '').toString().trim() || null;
    const now = new Date().toISOString();
    const type = movementType === 'add_balance' || movementType === 'withdraw_balance' ? movementType : 'add_balance';
    if (Number.isNaN(userId)) {
      return res.status(400).json({ error: 'userId required' });
    }
    if (!actorRole && actorUserId != null) {
      const a = await pool.query('SELECT role FROM users WHERE id = $1', [actorUserId]);
      if (a.rows.length) actorRole = a.rows[0].role || null;
    }
    // الرصيد بعد الحركة: من الطلب إن وُجد، وإلا الرصيد الحالي في engineer_balance (بعد تحديث العميل).
    let balanceAfter = null;
    const rawAfter = b.balanceAfter ?? b.balance_after;
    if (rawAfter != null && rawAfter !== '') {
      const parsed = parseFloat(rawAfter);
      if (Number.isFinite(parsed)) balanceAfter = parsed;
    }
    if (balanceAfter == null) {
      const bal = await pool.query(
        'SELECT balance FROM engineer_balance WHERE user_id = $1',
        [userId],
      );
      balanceAfter = bal.rows.length ? parseFloat(bal.rows[0].balance) || 0 : 0;
    }
    await pool.query(
      `INSERT INTO engineer_custody
         (user_id, amount, created_at, note, movement_type, actor_user_id, actor_user_name, actor_role, balance_after)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [userId, Number.isFinite(amount) ? amount : 0, now, note, type, actorUserId, actorUserName, actorRole, balanceAfter]
    );

    // إشعار مهندس الموقع فقط عند إضافة/سحب رصيد
    try {
      const u = await pool.query('SELECT id, name, role FROM users WHERE id = $1', [userId]);
      if (u.rows.length && String(u.rows[0].role || '') === 'site_engineer') {
        const isAdd = type === 'add_balance';
        const amt = Number.isFinite(amount) ? amount : 0;
        const by = actorUserName ? ` من طرف ${actorUserName}` : '';
        await pool.query(
          `INSERT INTO notifications (
            recipient_user_id, recipient_role, title, body, event_type,
            actor_user_id, actor_user_name, project_name, created_at, is_read
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $8, FALSE)`,
          [
            userId,
            'site_engineer',
            isAdd ? 'إضافة رصيد' : 'سحب رصيد',
            isAdd
              ? `تم إضافة مبلغ ${amt.toFixed(2)} إلى رصيدك${by}.`
              : `تم سحب مبلغ ${amt.toFixed(2)} من رصيدك${by}.`,
            isAdd ? 'balance_added' : 'balance_withdrawn',
            Number.isNaN(actorUserId) ? null : actorUserId,
            actorUserName,
            now,
          ]
        );
      }
    } catch (notifyErr) {
      console.warn('balance-movement notify:', notifyErr.message);
    }

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/custody', async (req, res) => {
  try {
    const userId = req.query.userId;
    const q = userId ? 'SELECT * FROM engineer_custody WHERE user_id = $1 ORDER BY created_at DESC' : 'SELECT * FROM engineer_custody ORDER BY created_at DESC';
    const params = userId ? [userId] : [];
    const r = await pool.query(q, params);
    const mapRow = async (row) => {
      const out = { id: parseInt(row.id), user_id: parseInt(row.user_id), amount: parseFloat(row.amount), created_at: row.created_at, note: row.note || '' };
      if (row.movement_type != null) out.movement_type = row.movement_type;
      if (row.document_path != null) {
        let doc = row.document_path;
        if (parseR2Ref(doc)) {
          try {
            doc = await loadInlineBlobToDataUrl(doc);
          } catch (e) {
            console.warn('custody load document:', e.message);
          }
        }
        out.document_path = doc;
      }
      if (row.actor_user_id != null) out.actor_user_id = parseInt(row.actor_user_id);
      if (row.actor_user_name != null) out.actor_user_name = row.actor_user_name;
      if (row.actor_role != null) out.actor_role = row.actor_role;
      if (row.balance_after != null && row.balance_after !== '') {
        const ba = parseFloat(row.balance_after);
        if (Number.isFinite(ba)) out.balance_after = ba;
      }
      return out;
    };
    res.json(await Promise.all(r.rows.map((row) => mapRow(row))));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// حذف حركة رصيد من سجل الحركات — المسؤول الأساسي فقط (عكس أثر الرصيد)
app.delete('/custody/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const actorId = callerUserId(req, req.query.userId);
    if (Number.isNaN(id) || Number.isNaN(actorId)) {
      return res.status(400).json({ error: 'id and userId required' });
    }
    const { primaryAdminPowersActive } = require('./view_as');
    const actor = await pool.query('SELECT id, email FROM users WHERE id = $1', [actorId]);
    if (!actor.rows.length || !primaryAdminPowersActive(actor.rows[0].email, req)) {
      return res.status(403).json({ error: 'غير مصرح بالحذف' });
    }
    const cur = await pool.query('SELECT * FROM engineer_custody WHERE id = $1', [id]);
    if (!cur.rows.length) {
      return res.status(404).json({ error: 'الحركة غير موجودة' });
    }
    const row = cur.rows[0];
    const movementType = String(row.movement_type || '');
    if (movementType !== 'add_balance' && movementType !== 'withdraw_balance') {
      return res.status(400).json({ error: 'يمكن حذف حركات الأرصدة فقط من السجل' });
    }
    const amount = parseFloat(row.amount) || 0;
    const targetUserId = parseInt(row.user_id, 10);
    const actorUserId =
      row.actor_user_id != null ? parseInt(row.actor_user_id, 10) : null;

    const adjustBalance = async (userId, delta) => {
      if (!userId || !Number.isFinite(delta) || delta === 0) return;
      const bal = await pool.query(
        'SELECT balance FROM engineer_balance WHERE user_id = $1',
        [userId],
      );
      const current = bal.rows.length ? parseFloat(bal.rows[0].balance) || 0 : 0;
      await pool.query(
        `INSERT INTO engineer_balance (user_id, balance) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET balance = $2`,
        [userId, current + delta],
      );
    };

    // عكس أثر الحركة على صاحب الرصيد (ومنفّذها إن وُجد تحويل بين طرفين)
    if (amount > 0 && targetUserId) {
      if (movementType === 'add_balance') {
        await adjustBalance(targetUserId, -amount);
        if (actorUserId && actorUserId !== targetUserId) {
          await adjustBalance(actorUserId, amount);
        }
      } else {
        await adjustBalance(targetUserId, amount);
        if (actorUserId && actorUserId !== targetUserId) {
          await adjustBalance(actorUserId, -amount);
        }
      }
    }

    await pool.query('DELETE FROM engineer_custody WHERE id = $1', [id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// ——— Supervisors, Contractors ———
app.get('/supervisors', async (req, res) => {
  try {
    const r = await pool.query('SELECT id, name FROM supervisors ORDER BY name');
    res.json(r.rows.map(row => ({ id: parseInt(row.id), name: row.name })));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});
app.post('/supervisors', async (req, res) => {
  try {
    const r = await pool.query('INSERT INTO supervisors (name) VALUES ($1) RETURNING id', [req.body.name]);
    res.json(parseInt(r.rows[0].id));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});
app.put('/supervisors/:id', async (req, res) => {
  try {
    await pool.query('UPDATE supervisors SET name = $1 WHERE id = $2', [req.body.name, req.params.id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});
app.delete('/supervisors/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM supervisors WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// ——— Self-execution workers (إدارة العمالة / الذاتي) ———
app.get('/self-workers', async (req, res) => {
  try {
    const actor = await getSelfExecActor(req.query.actorUserId);
    if (!canReadSelfWorkers(actor)) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const params = [];
    const where = [];
    const activeRaw = String(req.query.active ?? '').trim();
    if (activeRaw === '1' || activeRaw.toLowerCase() === 'true') {
      where.push('is_active = TRUE');
    } else if (activeRaw === '0' || activeRaw.toLowerCase() === 'false') {
      where.push('is_active = FALSE');
    }
    const specialty = String(req.query.specialty || '').trim().toUpperCase();
    if (specialty === 'HDF' || specialty === 'WPC') {
      params.push(specialty);
      where.push(`specialty = $${params.length}`);
    }
    const sql = `
      SELECT id, name, specialty, is_active, created_by, created_at, updated_at
      FROM self_workers
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY is_active DESC, name ASC, id ASC
    `;
    const r = await pool.query(sql, params);
    res.json(r.rows.map(mapSelfWorkerRow));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.post('/self-workers', async (req, res) => {
  try {
    const actor = await getSelfExecActor(req.body?.actorUserId);
    if (!canWriteSelfWorkers(actor)) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const name = String(req.body?.name || '').trim();
    const specialty = String(req.body?.specialty || '').trim().toUpperCase();
    if (!name) return res.status(400).json({ error: 'name required' });
    if (specialty !== 'HDF' && specialty !== 'WPC') {
      return res.status(400).json({ error: 'specialty must be HDF or WPC' });
    }
    const now = new Date().toISOString();
    const r = await pool.query(
      `INSERT INTO self_workers (name, specialty, is_active, created_by, created_at, updated_at)
       VALUES ($1, $2, TRUE, $3, $4, $4)
       RETURNING id, name, specialty, is_active, created_by, created_at, updated_at`,
      [name, specialty, actor.id, now],
    );
    res.json(mapSelfWorkerRow(r.rows[0]));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.put('/self-workers/:id', async (req, res) => {
  try {
    const actor = await getSelfExecActor(req.body?.actorUserId);
    if (!canWriteSelfWorkers(actor)) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const id = parseInt(String(req.params.id || ''), 10);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ error: 'invalid id' });
    }
    const name = String(req.body?.name || '').trim();
    const specialty = String(req.body?.specialty || '').trim().toUpperCase();
    if (!name) return res.status(400).json({ error: 'name required' });
    if (specialty !== 'HDF' && specialty !== 'WPC') {
      return res.status(400).json({ error: 'specialty must be HDF or WPC' });
    }
    const now = new Date().toISOString();
    const r = await pool.query(
      `UPDATE self_workers
       SET name = $1, specialty = $2, updated_at = $3
       WHERE id = $4
       RETURNING id, name, specialty, is_active, created_by, created_at, updated_at`,
      [name, specialty, now, id],
    );
    if (!r.rows.length) return res.status(404).json({ error: 'not_found' });
    res.json(mapSelfWorkerRow(r.rows[0]));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.patch('/self-workers/:id/active', async (req, res) => {
  try {
    const actor = await getSelfExecActor(
      req.body?.actorUserId ?? req.query?.actorUserId,
    );
    if (!canWriteSelfWorkers(actor)) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const id = parseInt(String(req.params.id || ''), 10);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ error: 'invalid id' });
    }
    let isActive = req.body?.isActive;
    if (isActive === undefined) isActive = req.body?.is_active;
    if (typeof isActive === 'string') {
      const s = isActive.trim().toLowerCase();
      if (s === 'true' || s === '1') isActive = true;
      else if (s === 'false' || s === '0') isActive = false;
    }
    if (typeof isActive !== 'boolean') {
      return res.status(400).json({ error: 'isActive required' });
    }
    const now = new Date().toISOString();
    const r = await pool.query(
      `UPDATE self_workers
       SET is_active = $1, updated_at = $2
       WHERE id = $3
       RETURNING id, name, specialty, is_active, created_by, created_at, updated_at`,
      [isActive, now, id],
    );
    if (!r.rows.length) return res.status(404).json({ error: 'not_found' });
    res.json(mapSelfWorkerRow(r.rows[0]));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// ——— Self-execution attendance (حضور وانصراف الذاتي) ———

app.get('/self-attendance', async (req, res) => {
  try {
    const actor = await getSelfExecActor(req.query.actorUserId);
    if (!canReadSelfAttendance(actor, req)) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const date = _yyyyMmDd(req.query.date);
    const from = _yyyyMmDd(req.query.from) || date;
    const to = _yyyyMmDd(req.query.to) || date;
    if (!from || !to) {
      return res.status(400).json({ error: 'date or from/to required (YYYY-MM-DD)' });
    }
    if (from > to) {
      return res.status(400).json({ error: 'from must be <= to' });
    }
    const includeActiveWorkers =
      String(req.query.includeActiveWorkers || '') === '1' ||
      String(req.query.includeActiveWorkers || '').toLowerCase() === 'true';
    const params = includeActiveWorkers && from === to ? [from] : [from, to];
    const where = [];
    const workerId = parseInt(String(req.query.worker_id ?? req.query.workerId ?? ''), 10);
    if (Number.isFinite(workerId) && workerId > 0) {
      params.push(workerId);
      where.push(`w.id = $${params.length}`);
    }
    const specialty = String(req.query.specialty || '').trim().toUpperCase();
    if (specialty === 'HDF' || specialty === 'WPC') {
      params.push(specialty);
      where.push(`UPPER(TRIM(w.specialty)) = $${params.length}`);
    }
    const status = String(req.query.status || '').trim().toLowerCase();
    if (status === 'present' || status === 'absent' || status === 'leave') {
      params.push(status);
      where.push(`a.status = $${params.length}`);
    }
    const projectIdRaw = req.query.project_id ?? req.query.projectId ?? req.query.project;
    if (projectIdRaw != null && String(projectIdRaw).trim() !== '') {
      const projectId = parseInt(String(projectIdRaw), 10);
      if (Number.isFinite(projectId) && projectId > 0) {
        params.push(projectId);
        where.push(`COALESCE(a.project_id, plan.project_id) = $${params.length}`);
      } else {
        params.push(String(projectIdRaw).trim());
        where.push(`COALESCE(a.project_name, plan.project_name) = $${params.length}`);
      }
    }
    const extraWhere = where.length ? `AND ${where.join(' AND ')}` : '';
    const sql = includeActiveWorkers && from === to
      ? `
        SELECT
          a.id AS attendance_id,
          w.id AS worker_id,
          w.name AS worker_name,
          w.specialty AS worker_specialty,
          w.is_active AS worker_is_active,
          $1::date AS attendance_date,
          a.status,
          COALESCE(a.project_id, plan.project_id) AS project_id,
          COALESCE(a.project_name, plan.project_name) AS project_name,
          COALESCE(a.work_location, plan.work_location) AS work_location,
          COALESCE(a.planned_checkin, plan.planned_checkin) AS planned_checkin,
          a.actual_checkin,
          a.actual_checkout,
          a.notes,
          plan.id IS NOT NULL AS has_plan
        FROM self_workers w
        LEFT JOIN self_attendance a
          ON a.worker_id = w.id AND a.attendance_date = $1::date
        LEFT JOIN LATERAL (
          SELECT p.id, p.project_id, p.project_name, p.planned_checkin,
                 NULL::text AS work_location
          FROM self_plans p
          WHERE p.worker_id = w.id AND p.plan_date = $1::date
          ORDER BY CASE WHEN p.status = 'cancelled' THEN 1 ELSE 0 END, p.id DESC
          LIMIT 1
        ) plan ON true
        WHERE (w.is_active = TRUE OR a.id IS NOT NULL)
        ${extraWhere}
        ORDER BY w.is_active DESC, w.name ASC, w.id ASC
      `
      : `
        SELECT
          a.id AS attendance_id,
          w.id AS worker_id,
          w.name AS worker_name,
          w.specialty AS worker_specialty,
          w.is_active AS worker_is_active,
          a.attendance_date,
          a.status,
          COALESCE(a.project_id, plan.project_id) AS project_id,
          COALESCE(a.project_name, plan.project_name) AS project_name,
          a.work_location,
          COALESCE(a.planned_checkin, plan.planned_checkin) AS planned_checkin,
          a.actual_checkin,
          a.actual_checkout,
          a.notes,
          plan.id IS NOT NULL AS has_plan
        FROM self_attendance a
        JOIN self_workers w ON w.id = a.worker_id
        LEFT JOIN LATERAL (
          SELECT p.id, p.project_id, p.project_name, p.planned_checkin
          FROM self_plans p
          WHERE p.worker_id = w.id AND p.plan_date = a.attendance_date
          ORDER BY CASE WHEN p.status = 'cancelled' THEN 1 ELSE 0 END, p.id DESC
          LIMIT 1
        ) plan ON true
        WHERE a.attendance_date >= $1::date AND a.attendance_date <= $2::date
        ${extraWhere}
        ORDER BY a.attendance_date ASC, w.name ASC, w.id ASC
      `;
    const r = await pool.query(sql, params);
    const rows = r.rows.map((row) => {
      const mapped = mapSelfAttendanceRow(row);
      return mapped;
    });
    // Fill work location from the day plan when attendance has not been saved yet.
    if (includeActiveWorkers && from === to) {
      const plans = await pool.query(
        `SELECT DISTINCT ON (worker_id) worker_id, work_location_json
         FROM self_plans
         WHERE plan_date = $1::date
         ORDER BY worker_id, CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END, id DESC`,
        [from],
      );
      const locations = new Map(
        plans.rows.map((row) => [
          parseInt(row.worker_id, 10),
          _selfWorkLocationText(row.work_location_json),
        ]),
      );
      for (const row of rows) {
        if (!row.workLocation) row.workLocation = locations.get(row.workerId) || null;
      }
    }
    res.json(rows);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.put('/self-attendance/day', async (req, res) => {
  try {
    const actor = await getSelfExecActor(req.body?.actorUserId);
    const attendanceDate = _yyyyMmDd(req.body?.attendanceDate ?? req.body?.date);
    if (!attendanceDate) {
      return res.status(400).json({ error: 'attendanceDate required (YYYY-MM-DD)' });
    }
    if (!canWriteSelfAttendance(actor, req, attendanceDate)) {
      return res.status(403).json({
        error: 'forbidden',
        message: 'المشرف العام يعدل اليوم الحالي واليوم السابق فقط، وبعد ذلك المسؤول الأساسي',
      });
    }
    const recordsRaw = req.body?.records;
    if (!Array.isArray(recordsRaw) || recordsRaw.length === 0) {
      return res.status(400).json({ error: 'records array required' });
    }
    const seen = new Set();
    const records = [];
    for (const item of recordsRaw) {
      const workerId = parseInt(String(item.workerId ?? item.worker_id ?? ''), 10);
      if (!Number.isFinite(workerId) || workerId <= 0) {
        return res.status(400).json({ error: 'workerId required' });
      }
      if (seen.has(workerId)) {
        return res.status(400).json({ error: 'duplicate_worker', workerId });
      }
      seen.add(workerId);
      const status = String(item.status || '').trim().toLowerCase();
      if (!['present', 'absent', 'leave'].includes(status)) {
        return res.status(400).json({ error: 'invalid_status', workerId });
      }
      const actualCheckin =
        status === 'present'
          ? _normalizeTimeHHMM(item.actualCheckin ?? item.actual_checkin)
          : null;
      const actualCheckout =
        status === 'present'
          ? _normalizeTimeHHMM(item.actualCheckout ?? item.actual_checkout)
          : null;
      if (status === 'present' && !actualCheckin) {
        return res.status(400).json({
          error: 'checkin_required',
          message: 'وقت الحضور مطلوب للعامل الحاضر',
          workerId,
        });
      }
      if (
        actualCheckin &&
        actualCheckout &&
        _timeToMinutes(actualCheckout) <= _timeToMinutes(actualCheckin)
      ) {
        return res.status(400).json({
          error: 'checkout_after_checkin',
          message: 'وقت الانصراف يجب أن يكون بعد وقت الحضور',
          workerId,
        });
      }
      const projectIdRaw = item.projectId ?? item.project_id;
      let projectId =
        projectIdRaw == null || projectIdRaw === '' || projectIdRaw === 0
          ? null
          : parseInt(String(projectIdRaw), 10);
      if (projectId != null && (!Number.isFinite(projectId) || projectId <= 0)) {
        projectId = null;
      }
      const projectName =
        String(item.projectName ?? item.project_name ?? '').trim() || null;
      const workLocation =
        String(item.workLocation ?? item.work_location ?? '').trim() || null;
      if (status === 'present' && !projectName) {
        return res.status(400).json({
          error: 'project_required',
          message: 'اختر مشروع العامل الحاضر',
          workerId,
        });
      }
      if (status === 'present' && !workLocation) {
        return res.status(400).json({
          error: 'work_location_required',
          message: 'مكان عمل العامل الحاضر مطلوب',
          workerId,
        });
      }
      records.push({
        workerId,
        status,
        projectId,
        projectName,
        workLocation,
        plannedCheckin: _normalizeTimeHHMM(item.plannedCheckin ?? item.planned_checkin),
        actualCheckin,
        actualCheckout,
        notes: String(item.notes ?? '').trim() || null,
      });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const record of records) {
        const worker = await client.query(
          'SELECT id, is_active FROM self_workers WHERE id = $1',
          [record.workerId],
        );
        if (!worker.rows.length) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            error: 'worker_not_found',
            workerId: record.workerId,
          });
        }
        const isActive =
          worker.rows[0].is_active === true || worker.rows[0].is_active === 't';
        if (!isActive) {
          const existing = await client.query(
            `SELECT id FROM self_attendance
             WHERE worker_id = $1 AND attendance_date = $2::date`,
            [record.workerId, attendanceDate],
          );
          if (!existing.rows.length) {
            await client.query('ROLLBACK');
            return res.status(400).json({
              error: 'worker_inactive',
              workerId: record.workerId,
            });
          }
        }
        if (!record.plannedCheckin) {
          const plan = await client.query(
            `SELECT planned_checkin FROM self_plans
             WHERE worker_id = $1 AND plan_date = $2::date
             ORDER BY CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END, id DESC
             LIMIT 1`,
            [record.workerId, attendanceDate],
          );
          if (plan.rows.length && plan.rows[0].planned_checkin) {
            record.plannedCheckin = String(plan.rows[0].planned_checkin).slice(0, 5);
          }
        }
      }
      const now = new Date().toISOString();
      for (const record of records) {
        await client.query(
          `INSERT INTO self_attendance (
             worker_id, attendance_date, status, project_id, project_name,
             work_location, planned_checkin, actual_checkin, actual_checkout,
             notes, created_at, updated_at
           ) VALUES (
             $1, $2::date, $3, $4, $5, $6, $7::time, $8::time, $9::time, $10, $11, $11
           )
           ON CONFLICT (worker_id, attendance_date) DO UPDATE SET
             status = EXCLUDED.status,
             project_id = EXCLUDED.project_id,
             project_name = EXCLUDED.project_name,
             work_location = EXCLUDED.work_location,
             planned_checkin = EXCLUDED.planned_checkin,
             actual_checkin = EXCLUDED.actual_checkin,
             actual_checkout = EXCLUDED.actual_checkout,
             notes = EXCLUDED.notes,
             updated_at = EXCLUDED.updated_at`,
          [
            record.workerId,
            attendanceDate,
            record.status,
            record.projectId,
            record.projectName,
            record.workLocation,
            record.plannedCheckin,
            record.actualCheckin,
            record.actualCheckout,
            record.notes,
            now,
          ],
        );
      }
      await syncSelfAttendanceToPlanExecutions(client, attendanceDate, records);
      await client.query('COMMIT');
    } catch (e) {
      try {
        await client.query('ROLLBACK');
      } catch (_) {}
      throw e;
    } finally {
      client.release();
    }
    res.json({ ok: true, attendanceDate, count: records.length });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.delete('/self-attendance', async (req, res) => {
  const client = await pool.connect();
  try {
    const actor = await getSelfExecActor(req.body?.actorUserId);
    if (!actor || !primaryAdminPowersActive(actor.email, req)) {
      return res.status(403).json({
        error: 'forbidden',
        message: 'حذف حضور الذاتي للمسؤول الأساسي فقط',
      });
    }
    const workerId = parseInt(String(req.body?.workerId ?? ''), 10);
    const attendanceDate = _yyyyMmDd(req.body?.attendanceDate ?? req.body?.date);
    if (!Number.isFinite(workerId) || workerId <= 0 || !attendanceDate) {
      return res.status(400).json({ error: 'workerId and attendanceDate required' });
    }

    await client.query('BEGIN');
    const deleted = await client.query(
      `DELETE FROM self_attendance
       WHERE worker_id = $1 AND attendance_date = $2::date
       RETURNING id`,
      [workerId, attendanceDate],
    );
    if (!deleted.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'attendance_not_found' });
    }
    await client.query(
      `UPDATE self_plan_executions e
       SET actual_checkin = NULL,
           actual_checkout = NULL
       FROM self_plans p
       WHERE e.plan_id = p.id
         AND p.worker_id = $1
         AND p.plan_date = $2::date`,
      [workerId, attendanceDate],
    );
    await client.query('COMMIT');
    res.json({ ok: true, workerId, attendanceDate });
  } catch (e) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {}
    res.status(500).json({ error: String(e.message) });
  } finally {
    client.release();
  }
});

// ——— Self-execution plans (خطة عمل الغد/اليوم الذاتي) ———
// لا تُدرج في تقارير المهندسين / التتبع الأسبوعي — جداول منفصلة بالكامل.

app.get('/self-plans', async (req, res) => {
  try {
    const actor = await getSelfExecActor(req.query.actorUserId);
    if (!canReadSelfPlans(actor)) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const date = _yyyyMmDd(req.query.date);
    const from = _yyyyMmDd(req.query.from);
    const to = _yyyyMmDd(req.query.to);
    const params = [];
    const where = [];
    if (date) {
      params.push(date);
      where.push(`p.plan_date = $${params.length}`);
    } else if (from || to) {
      if (from) {
        params.push(from);
        where.push(`p.plan_date >= $${params.length}`);
      }
      if (to) {
        params.push(to);
        where.push(`p.plan_date <= $${params.length}`);
      }
    } else {
      return res.status(400).json({ error: 'date or from/to required' });
    }
    const sql = `
      SELECT p.id, p.worker_id, p.project_id, p.project_name, p.plan_date,
             p.planned_checkin, p.work_location_json, p.stages_json,
             p.executed_today_summary, p.plan_details, p.notes, p.status,
             p.cancel_reason, p.created_by, p.created_at, p.updated_at,
             w.name AS worker_name, w.specialty AS worker_specialty
      FROM self_plans p
      LEFT JOIN self_workers w ON w.id = p.worker_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY p.plan_date ASC, p.id ASC
    `;
    const r = await pool.query(sql, params);
    const out = [];
    for (const row of r.rows) {
      const exec = await loadSelfPlanExecution(parseInt(row.id, 10));
      let mapped = mapSelfPlanRow(row, exec);
      if (String(req.query.includePhotos || '') === '1' ||
          String(req.query.includePhotos || '').toLowerCase() === 'true') {
        mapped = await hydrateSelfPlanPhotos(mapped);
      }
      out.push(mapped);
    }
    res.json(out);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// تقرير الذاتي — يجب تسجيله قبل /self-plans/:id حتى لا يُفسَّر «report» كمعرّف.
app.get('/self-plans/report', async (req, res) => {
  try {
    const actor = await getSelfExecActor(req.query.actorUserId);
    if (!canReadSelfPlanReports(actor, req)) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const from = _yyyyMmDd(req.query.from);
    const to = _yyyyMmDd(req.query.to);
    if (!from || !to) {
      return res.status(400).json({ error: 'from and to required (YYYY-MM-DD)' });
    }
    if (from > to) {
      return res.status(400).json({ error: 'from must be <= to' });
    }
    const params = [from, to];
    const where = ['p.plan_date >= $1', 'p.plan_date <= $2'];

    const workerId = parseInt(String(req.query.worker_id ?? req.query.workerId ?? ''), 10);
    if (Number.isFinite(workerId) && workerId > 0) {
      params.push(workerId);
      where.push(`p.worker_id = $${params.length}`);
    }

    const specialty = String(req.query.specialty || '').trim().toUpperCase();
    if (specialty === 'HDF' || specialty === 'WPC') {
      params.push(specialty);
      where.push(`UPPER(TRIM(w.specialty)) = $${params.length}`);
    }

    const projectIdRaw = req.query.project_id ?? req.query.projectId ?? req.query.project;
    if (projectIdRaw != null && String(projectIdRaw).trim() !== '') {
      const projectId = parseInt(String(projectIdRaw), 10);
      if (Number.isFinite(projectId) && projectId > 0) {
        params.push(projectId);
        where.push(`p.project_id = $${params.length}`);
      } else {
        const projectName = String(projectIdRaw).trim();
        params.push(projectName);
        where.push(`p.project_name = $${params.length}`);
      }
    }

    const status = String(req.query.status || '').trim().toLowerCase();
    if (status === 'pending' || status === 'confirmed' || status === 'cancelled') {
      params.push(status);
      where.push(`p.status = $${params.length}`);
    }

    const sql = `
      SELECT p.id, p.worker_id, p.project_id, p.project_name, p.plan_date,
             p.planned_checkin, p.work_location_json, p.stages_json,
             p.executed_today_summary, p.plan_details, p.notes, p.status,
             p.cancel_reason, p.created_by, p.created_at, p.updated_at,
             w.name AS worker_name, w.specialty AS worker_specialty,
             e.id AS exec_id, e.plan_id AS exec_plan_id,
             CASE WHEN a.id IS NOT NULL THEN a.actual_checkin ELSE e.actual_checkin END AS actual_checkin,
             CASE WHEN a.id IS NOT NULL THEN a.actual_checkout ELSE e.actual_checkout END AS actual_checkout,
             e.executed_summary,
             e.edited_plan_json, e.photos_json, e.notes AS exec_notes,
             e.confirmed_by, e.confirmed_at
      FROM self_plans p
      LEFT JOIN self_workers w ON w.id = p.worker_id
      LEFT JOIN LATERAL (
        SELECT id, plan_id, actual_checkin, actual_checkout, executed_summary,
               edited_plan_json, photos_json, notes, confirmed_by, confirmed_at
        FROM self_plan_executions
        WHERE plan_id = p.id
        ORDER BY id DESC
        LIMIT 1
      ) e ON true
      LEFT JOIN self_attendance a
        ON a.worker_id = p.worker_id AND a.attendance_date = p.plan_date
      WHERE ${where.join(' AND ')}
      ORDER BY p.plan_date ASC, p.id ASC
    `;
    const r = await pool.query(sql, params);
    const includePhotos =
      String(req.query.includePhotos || '') === '1' ||
      String(req.query.includePhotos || '').toLowerCase() === 'true';
    const out = [];
    for (const row of r.rows) {
      const exec = row.exec_id
        ? {
            id: row.exec_id,
            plan_id: row.exec_plan_id,
            actual_checkin: row.actual_checkin,
            actual_checkout: row.actual_checkout,
            executed_summary: row.executed_summary,
            edited_plan_json: row.edited_plan_json,
            photos_json: row.photos_json,
            notes: row.exec_notes,
            confirmed_by: row.confirmed_by,
            confirmed_at: row.confirmed_at,
          }
        : null;
      let mapped = mapSelfPlanRow(row, exec);
      if (includePhotos) {
        mapped = await hydrateSelfPlanPhotos(mapped);
      }
      out.push(mapped);
    }
    res.json(out);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/self-plans/:id', async (req, res) => {
  try {
    const actor = await getSelfExecActor(
      req.query.actorUserId ?? req.body?.actorUserId,
    );
    if (!canReadSelfPlans(actor)) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const id = parseInt(String(req.params.id || ''), 10);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ error: 'invalid id' });
    }
    const r = await pool.query(
      `SELECT p.id, p.worker_id, p.project_id, p.project_name, p.plan_date,
              p.planned_checkin, p.work_location_json, p.stages_json,
              p.executed_today_summary, p.plan_details, p.notes, p.status,
              p.cancel_reason, p.created_by, p.created_at, p.updated_at,
              w.name AS worker_name, w.specialty AS worker_specialty
       FROM self_plans p
       LEFT JOIN self_workers w ON w.id = p.worker_id
       WHERE p.id = $1`,
      [id],
    );
    if (!r.rows.length) return res.status(404).json({ error: 'not_found' });
    const exec = await loadSelfPlanExecution(id);
    let mapped = mapSelfPlanRow(r.rows[0], exec);
    mapped = await hydrateSelfPlanPhotos(mapped);
    res.json(mapped);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.post('/self-plans', async (req, res) => {
  try {
    const actor = await getSelfExecActor(req.body?.actorUserId);
    if (!canCreateOrExecuteSelfPlans(actor)) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const plansRaw = req.body?.plans;
    if (!Array.isArray(plansRaw) || plansRaw.length === 0) {
      return res.status(400).json({ error: 'plans array required' });
    }
    const now = new Date().toISOString();
    const created = [];
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const item of plansRaw) {
        const workerId = parseInt(String(item.workerId ?? item.worker_id ?? ''), 10);
        if (!Number.isFinite(workerId) || workerId <= 0) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'workerId required' });
        }
        const wCheck = await client.query(
          'SELECT id, is_active FROM self_workers WHERE id = $1',
          [workerId],
        );
        if (!wCheck.rows.length) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'worker_not_found', workerId });
        }
        if (!(wCheck.rows[0].is_active === true || wCheck.rows[0].is_active === 't')) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'worker_inactive', workerId });
        }
        const planDate = _yyyyMmDd(item.planDate ?? item.plan_date);
        if (!planDate) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'planDate required (YYYY-MM-DD)' });
        }
        const plannedCheckin =
          _normalizeTimeHHMM(item.plannedCheckin ?? item.planned_checkin) ||
          '09:00';
        const projectIdRaw = item.projectId ?? item.project_id;
        let projectId =
          projectIdRaw == null || projectIdRaw === '' || projectIdRaw === 0
            ? null
            : parseInt(String(projectIdRaw), 10);
        if (projectId != null && (!Number.isFinite(projectId) || projectId <= 0)) {
          projectId = null;
        }
        const projectName = String(item.projectName ?? item.project_name ?? '').trim();
        if (!projectName) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'projectName required' });
        }
        const executedTodaySummary = String(
          item.executedTodaySummary ?? item.executed_today_summary ?? '',
        ).trim();
        const planDetails = String(
          item.planDetails ?? item.plan_details ?? '',
        ).trim();
        if (!executedTodaySummary) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            error: 'executed_today_summary_required',
            message: 'ملخص ما تم تنفيذه اليوم مطلوب',
          });
        }
        if (!planDetails) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            error: 'plan_details_required',
            message: 'تفاصيل خطة عمل الغد مطلوبة',
          });
        }
        const workLocation =
          item.workLocation ?? item.work_location ?? item.work_location_json ?? null;
        const stages = item.stages ?? item.stages_json ?? [];
        const notesRaw = item.notes;
        const notes =
          notesRaw == null || String(notesRaw).trim() === ''
            ? null
            : String(notesRaw).trim();

        const ins = await client.query(
          `INSERT INTO self_plans (
             worker_id, project_id, project_name, plan_date, planned_checkin,
             work_location_json, stages_json, executed_today_summary, plan_details,
             notes, status, created_by, created_at, updated_at
           ) VALUES (
             $1, $2, $3, $4::date, $5::time,
             $6::jsonb, $7::jsonb, $8, $9,
             $10, 'pending', $11, $12, $12
           )
           RETURNING id, worker_id, project_id, project_name, plan_date,
                     planned_checkin, work_location_json, stages_json,
                     executed_today_summary, plan_details, notes, status,
                     cancel_reason, created_by, created_at, updated_at`,
          [
            workerId,
            projectId,
            projectName,
            planDate,
            plannedCheckin,
            workLocation == null ? null : JSON.stringify(workLocation),
            JSON.stringify(Array.isArray(stages) ? stages : []),
            executedTodaySummary,
            planDetails,
            notes,
            actor.id,
            now,
          ],
        );
        const row = ins.rows[0];
        const wName = await client.query(
          'SELECT name, specialty FROM self_workers WHERE id = $1',
          [workerId],
        );
        row.worker_name = wName.rows[0]?.name || null;
        row.worker_specialty = wName.rows[0]?.specialty || null;
        created.push(mapSelfPlanRow(row, null));
      }
      await client.query('COMMIT');
    } catch (e) {
      try {
        await client.query('ROLLBACK');
      } catch (_) {}
      throw e;
    } finally {
      client.release();
    }
    res.json(created);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

async function storeSelfPlanPhotos(rawPhotos, ownerId) {
  const list = Array.isArray(rawPhotos) ? rawPhotos : [];
  if (list.length > 5) {
    const err = new Error('max 5 photos');
    err.code = 'too_many_photos';
    throw err;
  }
  const stored = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    let raw = null;
    let fileName = `photo-${i + 1}.jpg`;
    let mimeType = null;
    if (typeof item === 'string') {
      raw = item;
    } else if (item && typeof item === 'object') {
      raw = item.dataUrl || item.data_url || item.raw || null;
      fileName = item.fileName || item.file_name || fileName;
      mimeType = item.mime || item.mime_type || null;
      // already an R2 ref — keep as-is
      if (!raw && (item.ref || item.storage_ref)) {
        stored.push({
          ref: item.ref || item.storage_ref,
          fileName,
          mime: mimeType,
        });
        continue;
      }
    }
    if (!raw) continue;
    const ref = await storeInlineBlob({
      keyPrefix: 'self-plan-photos',
      ownerId,
      raw,
      fileName,
      mimeType,
    });
    if (ref) {
      stored.push({ ref, fileName, mime: mimeType || guessMimeFromDataUrl(raw) });
    }
  }
  return stored;
}

function guessMimeFromDataUrl(raw) {
  const s = String(raw || '');
  if (!s.startsWith('data:')) return 'application/octet-stream';
  const semi = s.indexOf(';');
  if (semi < 5) return 'application/octet-stream';
  return s.slice(5, semi).trim() || 'application/octet-stream';
}

function buildEditedPlanJson(body, existingPlan) {
  const src = body.editedPlan || body.edited_plan || body;
  const workerId = parseInt(
    String(src.workerId ?? src.worker_id ?? existingPlan.worker_id ?? ''),
    10,
  );
  const projectIdRaw = src.projectId ?? src.project_id ?? existingPlan.project_id;
  let projectId =
    projectIdRaw == null || projectIdRaw === '' || projectIdRaw === 0
      ? null
      : parseInt(String(projectIdRaw), 10);
  if (projectId != null && (!Number.isFinite(projectId) || projectId <= 0)) {
    projectId = null;
  }
  return {
    workerId: Number.isFinite(workerId) && workerId > 0 ? workerId : existingPlan.worker_id,
    projectId,
    projectName: String(
      src.projectName ?? src.project_name ?? existingPlan.project_name ?? '',
    ).trim(),
    plannedCheckin:
      _normalizeTimeHHMM(src.plannedCheckin ?? src.planned_checkin) ||
      (existingPlan.planned_checkin
        ? String(existingPlan.planned_checkin).slice(0, 5)
        : null),
    workLocation:
      src.workLocation ??
      src.work_location ??
      _parseJsonMaybe(existingPlan.work_location_json),
    stages:
      src.stages ??
      src.stages_json ??
      (_parseJsonMaybe(existingPlan.stages_json) || []),
    planDetails: String(
      src.planDetails ?? src.plan_details ?? existingPlan.plan_details ?? '',
    ).trim(),
    notes:
      src.notes == null
        ? existingPlan.notes || null
        : String(src.notes).trim() || null,
  };
}

app.post('/self-plans/:id/confirm', async (req, res) => {
  try {
    const actor = await getSelfExecActor(req.body?.actorUserId);
    if (!canCreateOrExecuteSelfPlans(actor)) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const id = parseInt(String(req.params.id || ''), 10);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ error: 'invalid id' });
    }
    const planRes = await pool.query('SELECT * FROM self_plans WHERE id = $1', [id]);
    if (!planRes.rows.length) return res.status(404).json({ error: 'not_found' });
    const plan = planRes.rows[0];
    if (plan.status === 'confirmed') {
      return res.status(409).json({ error: 'already_confirmed' });
    }
    if (plan.status === 'cancelled') {
      return res.status(409).json({ error: 'cancelled' });
    }
    const actualCheckin =
      _normalizeTimeHHMM(req.body?.actualCheckin ?? req.body?.actual_checkin) ||
      (plan.planned_checkin ? String(plan.planned_checkin).slice(0, 5) : null);
    const actualCheckout = _normalizeTimeHHMM(
      req.body?.actualCheckout ?? req.body?.actual_checkout,
    );
    if (!actualCheckout) {
      return res.status(400).json({
        error: 'checkout_required',
        message: 'وقت الانصراف مطلوب',
      });
    }
    const cin = _timeToMinutes(actualCheckin);
    const cout = _timeToMinutes(actualCheckout);
    if (cin == null || cout == null || cout <= cin) {
      return res.status(400).json({
        error: 'checkout_after_checkin',
        message: 'وقت الانصراف يجب أن يكون بعد وقت الحضور',
      });
    }
    const executedSummary = String(
      req.body?.executedSummary ??
        req.body?.executed_summary ??
        req.body?.executedTodaySummary ??
        '',
    ).trim();
    if (!executedSummary) {
      return res.status(400).json({
        error: 'executed_summary_required',
        message: 'ما تم تنفيذه اليوم مطلوب',
      });
    }
    const notesRaw = req.body?.notes;
    const notes =
      notesRaw == null || String(notesRaw).trim() === ''
        ? null
        : String(notesRaw).trim();
    const editedPlan = buildEditedPlanJson(req.body || {}, plan);
    let photosStored;
    try {
      photosStored = await storeSelfPlanPhotos(
        req.body?.photos ?? req.body?.photos_json ?? [],
        actor.id,
      );
    } catch (pe) {
      if (pe && pe.code === 'too_many_photos') {
        return res.status(400).json({
          error: 'too_many_photos',
          message: 'حد أقصى 5 صور',
        });
      }
      throw pe;
    }
    const now = new Date().toISOString();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE self_plans SET status = 'confirmed', updated_at = $1 WHERE id = $2`,
        [now, id],
      );
      const existingExec = await client.query(
        'SELECT id FROM self_plan_executions WHERE plan_id = $1 ORDER BY id DESC LIMIT 1',
        [id],
      );
      let execRow;
      if (existingExec.rows.length) {
        const up = await client.query(
          `UPDATE self_plan_executions SET
             actual_checkin = $1::time,
             actual_checkout = $2::time,
             executed_summary = $3,
             edited_plan_json = $4::jsonb,
             photos_json = $5::jsonb,
             notes = $6,
             confirmed_by = $7,
             confirmed_at = $8
           WHERE id = $9
           RETURNING *`,
          [
            actualCheckin,
            actualCheckout,
            executedSummary,
            JSON.stringify(editedPlan),
            JSON.stringify(photosStored),
            notes,
            actor.id,
            now,
            existingExec.rows[0].id,
          ],
        );
        execRow = up.rows[0];
      } else {
        const ins = await client.query(
          `INSERT INTO self_plan_executions (
             plan_id, actual_checkin, actual_checkout, executed_summary,
             edited_plan_json, photos_json, notes, confirmed_by, confirmed_at
           ) VALUES (
             $1, $2::time, $3::time, $4, $5::jsonb, $6::jsonb, $7, $8, $9
           ) RETURNING *`,
          [
            id,
            actualCheckin,
            actualCheckout,
            executedSummary,
            JSON.stringify(editedPlan),
            JSON.stringify(photosStored),
            notes,
            actor.id,
            now,
          ],
        );
        execRow = ins.rows[0];
      }
      await upsertSelfAttendanceFromPlanExecution(
        client,
        plan,
        editedPlan,
        actualCheckin,
        actualCheckout,
      );
      await client.query('COMMIT');
      const full = await pool.query(
        `SELECT p.*, w.name AS worker_name, w.specialty AS worker_specialty
         FROM self_plans p
         LEFT JOIN self_workers w ON w.id = p.worker_id
         WHERE p.id = $1`,
        [id],
      );
      let mapped = mapSelfPlanRow(full.rows[0], execRow);
      mapped = await hydrateSelfPlanPhotos(mapped);
      res.json(mapped);
    } catch (e) {
      try {
        await client.query('ROLLBACK');
      } catch (_) {}
      throw e;
    } finally {
      client.release();
    }
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.post('/self-plans/:id/cancel', async (req, res) => {
  try {
    const actor = await getSelfExecActor(req.body?.actorUserId);
    if (!canCreateOrExecuteSelfPlans(actor)) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const id = parseInt(String(req.params.id || ''), 10);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ error: 'invalid id' });
    }
    const reason = String(req.body?.cancelReason ?? req.body?.cancel_reason ?? '').trim();
    if (!reason) {
      return res.status(400).json({
        error: 'cancel_reason_required',
        message: 'سبب الإلغاء مطلوب',
      });
    }
    const planRes = await pool.query('SELECT * FROM self_plans WHERE id = $1', [id]);
    if (!planRes.rows.length) return res.status(404).json({ error: 'not_found' });
    if (planRes.rows[0].status === 'confirmed') {
      return res.status(409).json({ error: 'already_confirmed' });
    }
    if (planRes.rows[0].status === 'cancelled') {
      return res.status(409).json({ error: 'already_cancelled' });
    }
    const now = new Date().toISOString();
    const r = await pool.query(
      `UPDATE self_plans
       SET status = 'cancelled', cancel_reason = $1, updated_at = $2
       WHERE id = $3
       RETURNING *`,
      [reason, now, id],
    );
    const w = await pool.query(
      'SELECT name, specialty FROM self_workers WHERE id = $1',
      [r.rows[0].worker_id],
    );
    r.rows[0].worker_name = w.rows[0]?.name || null;
    r.rows[0].worker_specialty = w.rows[0]?.specialty || null;
    res.json(mapSelfPlanRow(r.rows[0], null));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.put('/self-plans/:id/execution', async (req, res) => {
  try {
    const actor = await getSelfExecActor(req.body?.actorUserId);
    if (!canAdminManageSelfPlans(actor, req)) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const id = parseInt(String(req.params.id || ''), 10);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ error: 'invalid id' });
    }
    const planRes = await pool.query('SELECT * FROM self_plans WHERE id = $1', [id]);
    if (!planRes.rows.length) return res.status(404).json({ error: 'not_found' });
    const plan = planRes.rows[0];
    if (plan.status !== 'confirmed') {
      return res.status(409).json({
        error: 'not_confirmed',
        message: 'يمكن تعديل التنفيذ بعد التأكيد فقط',
      });
    }
    const exec = await loadSelfPlanExecution(id);
    if (!exec) return res.status(404).json({ error: 'execution_not_found' });

    const actualCheckin =
      _normalizeTimeHHMM(req.body?.actualCheckin ?? req.body?.actual_checkin) ||
      (exec.actual_checkin ? String(exec.actual_checkin).slice(0, 5) : null);
    const actualCheckout =
      _normalizeTimeHHMM(req.body?.actualCheckout ?? req.body?.actual_checkout) ||
      (exec.actual_checkout ? String(exec.actual_checkout).slice(0, 5) : null);
    if (!actualCheckout) {
      return res.status(400).json({
        error: 'checkout_required',
        message: 'وقت الانصراف مطلوب',
      });
    }
    const cin = _timeToMinutes(actualCheckin);
    const cout = _timeToMinutes(actualCheckout);
    if (cin == null || cout == null || cout <= cin) {
      return res.status(400).json({
        error: 'checkout_after_checkin',
        message: 'وقت الانصراف يجب أن يكون بعد وقت الحضور',
      });
    }
    const executedSummary = String(
      req.body?.executedSummary ??
        req.body?.executed_summary ??
        exec.executed_summary ??
        '',
    ).trim();
    if (!executedSummary) {
      return res.status(400).json({
        error: 'executed_summary_required',
        message: 'ما تم تنفيذه اليوم مطلوب',
      });
    }
    const notes =
      req.body?.notes === undefined
        ? exec.notes
        : String(req.body.notes || '').trim() || null;
    const editedPlan = buildEditedPlanJson(req.body || {}, plan);

    let photosStored;
    if (req.body?.photos !== undefined || req.body?.photos_json !== undefined) {
      try {
        photosStored = await storeSelfPlanPhotos(
          req.body?.photos ?? req.body?.photos_json ?? [],
          actor.id,
        );
      } catch (pe) {
        if (pe && pe.code === 'too_many_photos') {
          return res.status(400).json({
            error: 'too_many_photos',
            message: 'حد أقصى 5 صور',
          });
        }
        throw pe;
      }
      // حذف مراجع R2 القديمة إن وُجدت
      const oldPhotos = _parseJsonMaybe(exec.photos_json) || [];
      const oldRefs = oldPhotos
        .map((p) => (typeof p === 'string' ? p : p?.ref || p?.storage_ref))
        .filter(Boolean);
      await deleteInlineBlobListIfR2(oldRefs);
    } else {
      photosStored = _parseJsonMaybe(exec.photos_json) || [];
    }

    const up = await pool.query(
      `UPDATE self_plan_executions SET
         actual_checkin = $1::time,
         actual_checkout = $2::time,
         executed_summary = $3,
         edited_plan_json = $4::jsonb,
         photos_json = $5::jsonb,
         notes = $6
       WHERE id = $7
       RETURNING *`,
      [
        actualCheckin,
        actualCheckout,
        executedSummary,
        JSON.stringify(editedPlan),
        JSON.stringify(photosStored),
        notes,
        exec.id,
      ],
    );
    await upsertSelfAttendanceFromPlanExecution(
      pool,
      plan,
      editedPlan,
      actualCheckin,
      actualCheckout,
    );
    // تحديث حقول الخطة الظاهرة في edited فقط — لا نلمس صف self_plans الأصلي
    // (ما عدا إن طلب الأدمن تحديث worker/project على الـ edited_plan_json فقط)

    const full = await pool.query(
      `SELECT p.*, w.name AS worker_name, w.specialty AS worker_specialty
       FROM self_plans p
       LEFT JOIN self_workers w ON w.id = p.worker_id
       WHERE p.id = $1`,
      [id],
    );
    let mapped = mapSelfPlanRow(full.rows[0], up.rows[0]);
    mapped = await hydrateSelfPlanPhotos(mapped);
    res.json(mapped);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.delete('/self-plans/:id', async (req, res) => {
  try {
    const actor = await getSelfExecActor(
      req.body?.actorUserId ?? req.query?.actorUserId,
    );
    if (!canAdminManageSelfPlans(actor, req)) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const id = parseInt(String(req.params.id || ''), 10);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ error: 'invalid id' });
    }
    const planRes = await pool.query('SELECT id FROM self_plans WHERE id = $1', [id]);
    if (!planRes.rows.length) return res.status(404).json({ error: 'not_found' });
    const exec = await loadSelfPlanExecution(id);
    if (exec) {
      const photos = _parseJsonMaybe(exec.photos_json) || [];
      const refs = photos
        .map((p) => (typeof p === 'string' ? p : p?.ref || p?.storage_ref))
        .filter(Boolean);
      await deleteInlineBlobListIfR2(refs);
      await pool.query('DELETE FROM self_plan_executions WHERE plan_id = $1', [id]);
    }
    await pool.query('DELETE FROM self_plans WHERE id = $1', [id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/contractors', async (req, res) => {
  try {
    const r = await pool.query('SELECT id, name FROM contractors ORDER BY name');
    res.json(r.rows.map(row => ({ id: parseInt(row.id), name: row.name })));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});
app.post('/contractors', async (req, res) => {
  try {
    const r = await pool.query('INSERT INTO contractors (name) VALUES ($1) RETURNING id', [req.body.name]);
    res.json(parseInt(r.rows[0].id));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});
app.put('/contractors/:id', async (req, res) => {
  try {
    await pool.query('UPDATE contractors SET name = $1 WHERE id = $2', [req.body.name, req.params.id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});
app.delete('/contractors/:id', async (req, res) => {
  try {
    // فك ربط المقاول من سطور التقرير المفصل أولاً لتجنب خطأ FK
    await pool.query('UPDATE detailed_report_lines SET contractor_id = NULL WHERE contractor_id = $1', [req.params.id]);
    await pool.query('DELETE FROM contractors WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// ——— Work phases (مراحل العمل للتقرير المفصل) ———
app.get('/work-phases', async (req, res) => {
  try {
    // نُرجع فقط المراحل القياسية الخمس وبترتيب ثابت (حتى لو كانت القاعدة تحتوي مراحل قديمة أخرى).
    const names = [
      'تركيب اكسسوارات',
      'تقطيع WPC',
      'تركيب WPC',
      'معالجة',
      'دهان',
      'تشوين',
      'تركيب ارضيات',
      'تركيب Q.round + وزر',
    ];
    const r = await pool.query(
      `SELECT id, name
       FROM work_phases
       WHERE name = ANY($1)
       ORDER BY CASE name
         WHEN 'تركيب اكسسوارات' THEN 1
         WHEN 'تقطيع WPC' THEN 2
         WHEN 'تركيب WPC' THEN 3
         WHEN 'معالجة' THEN 4
         WHEN 'دهان' THEN 5
         WHEN 'تشوين' THEN 6
         WHEN 'تركيب ارضيات' THEN 7
         WHEN 'تركيب Q.round + وزر' THEN 8
         ELSE 999
       END, id`,
      [names]
    );
    res.json(r.rows.map(row => ({ id: parseInt(row.id), name: row.name })));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// ——— Detailed reports (التقرير المفصل) ———
function parseExecutedTodaySummaryFromBody(b) {
  const raw = b.executedTodaySummary ?? b.executed_today_summary;
  if (raw == null) return null;
  const s = String(raw).trim();
  return s !== '' ? s : null;
}

app.post('/detailed-reports', async (req, res) => {
  try {
    const b = req.body;
    const now = new Date().toISOString();
    const summary = (b.summary != null && String(b.summary).trim() !== '') ? String(b.summary).trim() : null;
    const executedTodaySummary = parseExecutedTodaySummaryFromBody(b);
    const projectId = b.projectId != null ? parseInt(b.projectId) : null;
    const projectName = (b.projectName != null && String(b.projectName).trim() !== '') ? String(b.projectName).trim() : null;
    const noWorkPlan = b.noWorkPlan === true || b.no_work_plan === true;
    const reportDatetime = b.reportDatetime || now;
    const planDay = formatDateYmd(reportDatetime);

    if (noWorkPlan) {
      if (!summary) {
        return res.status(400).json({ error: 'no_work_plan_reason_required' });
      }
      if (b.userId == null) {
        return res.status(400).json({ error: 'userId required' });
      }
      const existing = await pool.query(
        `SELECT id FROM detailed_reports
         WHERE user_id = $1
           AND LEFT(COALESCE(report_datetime, ''), 10) = $2
         LIMIT 1`,
        [b.userId, planDay],
      );
      if (existing.rows.length > 0) {
        return res.status(409).json({
          error: 'already_has_plan_for_day',
          message: 'لا يمكن تسجيل «لا توجد خطة عمل» لأن لديك خطة مسجّلة لهذا اليوم',
        });
      }
    }

    // مصروفات التقرير المفصل أُلغيت: الصرف فقط عبر expense_statements (اعتماد مدير المشروعات ثم الخصم).
    const expensesJson = null;
    // صور/ملفات المستخدم مرفوضة — حتى من نسخة قديمة؛ يُحفظ metadata فقط إن وُجد.
    const attachmentsJson = attachmentsJsonForDetailedReport(b.attachments);
    const r = await pool.query(
      'INSERT INTO detailed_reports (user_id, user_name, report_datetime, project_id, project_name, supervisor_id, created_at, summary, executed_today_summary, expenses_json, attachments_json) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id',
      [b.userId, b.userName, reportDatetime, projectId, projectName, b.supervisorId || null, now, summary, executedTodaySummary, expensesJson, attachmentsJson]
    );
    const reportId = parseInt(r.rows[0].id);
    const lines = noWorkPlan ? [] : (Array.isArray(b.lines) ? b.lines : []);
    for (const line of lines) {
      const locationId = line.locationId != null ? parseInt(line.locationId) : null;
      const zoneId = line.zoneId != null ? parseInt(line.zoneId) : null;
      const buildingId = line.buildingId != null ? parseInt(line.buildingId) : null;
      const contractorIdRaw = line.contractorId ?? line.contractor_id;
      const contractorId = contractorIdRaw != null ? parseInt(contractorIdRaw, 10) : null;
      await pool.query(
        'INSERT INTO detailed_report_lines (detailed_report_id, contractor_id, contractor_workers_count, self_workers_count, zone_id, building_id, location_id, manual_work_location, phase_id, workers_count) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
        [reportId, contractorId, line.contractorWorkersCount ?? 0, line.selfWorkersCount ?? 0, zoneId, buildingId, locationId, (line.manualWorkLocation != null && String(line.manualWorkLocation).trim() !== '') ? String(line.manualWorkLocation).trim() : null, line.phaseId, line.workersCount]
      );
    }
    await notifyAppAdminsWorkPlanSaved(pool, {
      userId: b.userId,
      userName: b.userName,
      projectName: projectName,
      reportDatetime,
      isUpdate: false,
      noWorkPlan,
      summary,
    });
    res.json(reportId);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/detailed-reports', async (req, res) => {
  try {
    const q = req.query;
    let sql = `
      SELECT
        dr.id,
        dr.user_id,
        dr.user_name,
        dr.report_datetime,
        dr.project_id,
        COALESCE(NULLIF(TRIM(dr.project_name), ''), p.name) AS project_name,
        dr.supervisor_id,
        dr.created_at,
        dr.summary,
        dr.executed_today_summary,
        dr.expenses_json,
        dr.attachments_json
      FROM detailed_reports dr
      LEFT JOIN projects p ON p.id = dr.project_id
      WHERE 1=1
    `;
    const params = [];
    let i = 1;
    if (q.dateFrom) { sql += ` AND report_datetime >= $${i}`; params.push(q.dateFrom); i++; }
    if (q.dateTo) { sql += ` AND report_datetime <= $${i}`; params.push(q.dateTo); i++; }
    if (q.userId) { sql += ` AND user_id = $${i}`; params.push(q.userId); i++; }
    if (q.projectId !== undefined && q.projectId !== '') {
      if (q.projectId === '0' || String(q.projectId).toLowerCase() === 'other') {
        sql += ' AND project_id IS NULL';
      } else {
        sql += ` AND project_id = $${i}`;
        params.push(q.projectId);
        i++;
      }
    }
    sql += ' ORDER BY report_datetime DESC';
    const r = await pool.query(sql, params);
    const reports = r.rows.map(row => {
      let expenses = [];
      try {
        if (row.expenses_json && String(row.expenses_json).trim() !== '') {
          expenses = JSON.parse(row.expenses_json);
        }
      } catch (_) {}
      let attachments = [];
      try {
        if (row.attachments_json && String(row.attachments_json).trim() !== '') {
          attachments = JSON.parse(row.attachments_json);
        }
      } catch (_) {}
      return {
        id: parseInt(row.id),
        user_id: parseInt(row.user_id),
        user_name: row.user_name,
        report_datetime: row.report_datetime,
        project_id: row.project_id != null ? parseInt(row.project_id) : null,
        project_name: row.project_name != null ? row.project_name : null,
        supervisor_id: row.supervisor_id != null ? parseInt(row.supervisor_id) : null,
        created_at: row.created_at,
        summary: row.summary != null ? row.summary : null,
        executed_today_summary: row.executed_today_summary != null ? row.executed_today_summary : null,
        expenses: expenses,
        attachments: attachments,
      };
    });
    // Load lines for each report
    for (const report of reports) {
      const linesRes = await pool.query(
        `SELECT l.id, l.detailed_report_id, l.contractor_id, c.name AS contractor_name,
                l.contractor_workers_count, l.self_workers_count, l.zone_id, l.building_id,
                l.location_id, l.manual_work_location, l.phase_id, l.workers_count
         FROM detailed_report_lines l
         LEFT JOIN contractors c ON c.id = l.contractor_id
         WHERE l.detailed_report_id = $1
         ORDER BY l.id`,
        [report.id]
      );
      report.lines = linesRes.rows.map(l => ({
        id: parseInt(l.id),
        detailed_report_id: parseInt(l.detailed_report_id),
        contractor_id: l.contractor_id != null ? parseInt(l.contractor_id) : null,
        contractor_name: l.contractor_name != null ? String(l.contractor_name).trim() : null,
        contractor_workers_count: parseInt(l.contractor_workers_count),
        self_workers_count: parseInt(l.self_workers_count),
        zone_id: l.zone_id != null ? parseInt(l.zone_id) : null,
        building_id: l.building_id != null ? parseInt(l.building_id) : null,
        location_id: l.location_id != null ? parseInt(l.location_id) : null,
        manual_work_location: l.manual_work_location != null ? l.manual_work_location : null,
        phase_id: parseInt(l.phase_id),
        workers_count: parseInt(l.workers_count),
      }));
    }
    res.json(reports);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.put('/detailed-reports/:id/expenses', async (req, res) => {
  // مسار مصروفات التقرير المفصل أُلغي بالكامل.
  // الصرف الوحيد: /expense-statements (انتظار اعتماد مدير المشروعات ثم الخصم من الرصيد).
  return res.status(410).json({
    error: 'detailed_report_expenses_removed',
    message:
      'لم يعد إدخال المصروفات عبر التقرير المفصل متاحاً. استخدم أيقونة العهدة/المصروفات لإرسال بيان الصرف لمدير المشروعات للاعتماد ثم الخصم من الرصيد.',
  });
});

app.put('/detailed-reports/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id)) return res.status(400).json({ error: 'invalid id' });
  try {
    const exists = await pool.query('SELECT id FROM detailed_reports WHERE id = $1', [id]);
    if (exists.rows.length === 0) return res.status(404).json({ error: 'not found' });
    const b = req.body || {};
    const summary = (b.summary != null && String(b.summary).trim() !== '') ? String(b.summary).trim() : null;
    const executedTodaySummary = parseExecutedTodaySummaryFromBody(b);
    const projectId = b.projectId != null ? parseInt(b.projectId, 10) : null;
    const projectName = (b.projectName != null && String(b.projectName).trim() !== '') ? String(b.projectName).trim() : null;
    // صور/ملفات المستخدم مرفوضة — حتى من نسخة قديمة؛ يُحفظ metadata فقط إن وُجد.
    const attachmentsJson = attachmentsJsonForDetailedReport(b.attachments);
    await pool.query('BEGIN');
    try {
      await pool.query('DELETE FROM detailed_report_lines WHERE detailed_report_id = $1', [id]);
      // لا نحدّث expenses_json هنا — المصروفات لم تعد جزءاً من خطة العمل/التقرير المفصل.
      await pool.query(
        `UPDATE detailed_reports SET
          user_id = $1, user_name = $2, report_datetime = $3, project_id = $4, project_name = $5,
          supervisor_id = $6, summary = $7, executed_today_summary = $8, attachments_json = $9
         WHERE id = $10`,
        [
          b.userId,
          b.userName,
          b.reportDatetime || new Date().toISOString(),
          projectId,
          projectName,
          b.supervisorId || null,
          summary,
          executedTodaySummary,
          attachmentsJson,
          id,
        ]
      );
      const lines = Array.isArray(b.lines) ? b.lines : [];
      for (const line of lines) {
        const locationId = line.locationId != null ? parseInt(line.locationId, 10) : null;
        const zoneId = line.zoneId != null ? parseInt(line.zoneId, 10) : null;
        const buildingId = line.buildingId != null ? parseInt(line.buildingId, 10) : null;
        const contractorIdRaw = line.contractorId ?? line.contractor_id;
        const contractorId = contractorIdRaw != null ? parseInt(contractorIdRaw, 10) : null;
        await pool.query(
          'INSERT INTO detailed_report_lines (detailed_report_id, contractor_id, contractor_workers_count, self_workers_count, zone_id, building_id, location_id, manual_work_location, phase_id, workers_count) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
          [id, contractorId, line.contractorWorkersCount ?? 0, line.selfWorkersCount ?? 0, zoneId, buildingId, locationId, (line.manualWorkLocation != null && String(line.manualWorkLocation).trim() !== '') ? String(line.manualWorkLocation).trim() : null, line.phaseId, line.workersCount]
        );
      }
      await pool.query('COMMIT');
      await notifyAppAdminsWorkPlanSaved(pool, {
        userId: b.userId,
        userName: b.userName,
        projectName: projectName,
        reportDatetime: b.reportDatetime || new Date().toISOString(),
        isUpdate: true,
      });
      res.json({ ok: true });
    } catch (err) {
      await pool.query('ROLLBACK');
      throw err;
    }
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.delete('/detailed-reports/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: 'invalid id' });
    const r = await pool.query('SELECT user_id, expenses_json FROM detailed_reports WHERE id = $1', [id]);
    if (r.rows.length === 0) return res.status(404).json({ error: 'not found' });
    const row = r.rows[0];
    let totalExpense = 0;
    if (row.expenses_json) {
      try {
        const expenses = JSON.parse(row.expenses_json);
        if (Array.isArray(expenses)) {
          for (const e of expenses) {
            totalExpense += parseFloat(String((e.amount || '').replace(/[^\d.]/g, ''))) || 0;
          }
        }
      } catch (_) {}
    }
    if (totalExpense > 0 && row.user_id) {
      const bal = await pool.query('SELECT balance FROM engineer_balance WHERE user_id = $1', [row.user_id]);
      const current = bal.rows.length ? parseFloat(bal.rows[0].balance) : 0;
      await pool.query(
        'INSERT INTO engineer_balance (user_id, balance) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET balance = $2',
        [row.user_id, current + totalExpense]
      );
    }
    await pool.query('DELETE FROM detailed_reports WHERE id = $1', [id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// ——— Project stock, Units, Building materials, Building cutlists ———
app.get('/project-stock', async (req, res) => {
  try {
    const r = await pool.query('SELECT id, project_id, material_name, quantity, unit FROM project_stock WHERE project_id = $1 ORDER BY material_name', [req.query.projectId]);
    res.json(r.rows.map(row => ({ id: parseInt(row.id), project_id: parseInt(row.project_id), material_name: row.material_name, quantity: row.quantity, unit: row.unit })));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});
app.post('/project-stock', async (req, res) => {
  try {
    const b = req.body;
    const r = await pool.query('INSERT INTO project_stock (project_id, material_name, quantity, unit) VALUES ($1, $2, $3, $4) RETURNING id', [b.projectId, b.materialName, b.quantity, b.unit]);
    res.json(parseInt(r.rows[0].id));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});
app.put('/project-stock/:id', async (req, res) => {
  try {
    const b = req.body;
    await pool.query('UPDATE project_stock SET material_name = $1, quantity = $2, unit = $3 WHERE id = $4', [b.materialName, b.quantity, b.unit, req.params.id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});
app.delete('/project-stock/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM project_stock WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// ——— Project stock ledger (سجل حركات الخامات) ———
app.post('/project-stock-ledger', async (req, res) => {
  try {
    const { projectId, materialName, unit, quantityDelta, type, userName, userId, createdAt } = req.body;
    const now = (createdAt ? new Date(createdAt) : new Date()).toISOString();
    await pool.query(
      'INSERT INTO project_stock_ledger (project_id, material_name, unit, quantity_delta, type, created_at, user_id, user_name) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [projectId, materialName, unit || '', quantityDelta, type || 'add', now, userId || null, userName || '']
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/project-stock-ledger', async (req, res) => {
  try {
    const { projectId, materialName } = req.query;
    if (!projectId || !materialName) return res.status(400).json({ error: 'projectId and materialName required' });
    const r = await pool.query(
      'SELECT * FROM project_stock_ledger WHERE project_id = $1 AND material_name = $2 ORDER BY created_at DESC',
      [projectId, materialName]
    );
    res.json(r.rows.map(row => ({
      id: parseInt(row.id),
      project_id: parseInt(row.project_id),
      material_name: row.material_name,
      unit: row.unit,
      quantity_delta: parseFloat(row.quantity_delta),
      type: row.type,
      created_at: row.created_at,
      user_id: row.user_id ? parseInt(row.user_id) : null,
      user_name: row.user_name || ''
    })));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// ——— هيكلة المخازن: خامات لكل موقع فرعي ———
app.get('/location-materials', async (req, res) => {
  try {
    const locationId = req.query.locationId;
    const projectId = req.query.projectId;
    const phase = String(req.query.phase || 'first_fix').trim().toLowerCase();
    if (projectId !== undefined && projectId !== '') {
      const r = await pool.query(
        `SELECT lm.id, lm.location_id, lm.phase, lm.material_name, lm.quantity, lm.unit
         FROM location_materials lm
         INNER JOIN project_locations pl ON pl.id = lm.location_id
         WHERE pl.project_id = $1
         ORDER BY lm.location_id, lm.phase, lm.material_name`,
        [parseInt(String(projectId), 10)]
      );
      return res.json(r.rows.map(row => ({
        id: parseInt(row.id),
        location_id: parseInt(row.location_id),
        phase: row.phase || 'first_fix',
        material_name: row.material_name,
        quantity: row.quantity,
        unit: row.unit || ''
      })));
    }
    if (!locationId) return res.status(400).json({ error: 'locationId or projectId required' });
    const r = await pool.query(
      'SELECT id, location_id, phase, material_name, quantity, unit FROM location_materials WHERE location_id = $1 AND phase = $2 ORDER BY material_name',
      [locationId, phase]
    );
    res.json(r.rows.map(row => ({
      id: parseInt(row.id),
      location_id: parseInt(row.location_id),
      phase: row.phase || 'first_fix',
      material_name: row.material_name,
      quantity: row.quantity,
      unit: row.unit || ''
    })));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.post('/location-materials', async (req, res) => {
  try {
    const { locationId, materialName, quantity, unit } = req.body;
    const phase = String(req.body?.phase || 'first_fix').trim().toLowerCase();
    const r = await pool.query(
      'INSERT INTO location_materials (location_id, phase, material_name, quantity, unit) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [locationId, phase, materialName, quantity || '0', unit || '']
    );
    res.json(parseInt(r.rows[0].id));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.put('/location-materials/:id', async (req, res) => {
  try {
    const { materialName, quantity, unit } = req.body;
    const phase = String(req.body?.phase || 'first_fix').trim().toLowerCase();
    await pool.query(
      'UPDATE location_materials SET phase = $1, material_name = $2, quantity = $3, unit = $4 WHERE id = $5',
      [phase, materialName, quantity, unit, req.params.id]
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.delete('/location-materials/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM location_materials WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// سجل سحب الخامات (مرة واحدة لكل موقع)
app.get('/location-withdrawal', async (req, res) => {
  try {
    const locationId = req.query.locationId;
    const projectId = req.query.projectId;
    const phase = String(req.query.phase || 'first_fix').trim().toLowerCase();
    if (projectId !== undefined && projectId !== '') {
      const r = await pool.query(
        `SELECT lw.id, lw.location_id, lw.phase, lw.user_id, lw.user_name, lw.created_at,
                lw.disbursement_permit_images_json, lw.delivery_permit_images_json
         FROM location_withdrawal lw
         INNER JOIN project_locations pl ON pl.id = lw.location_id
         WHERE pl.project_id = $1
         ORDER BY lw.location_id, lw.phase`,
        [parseInt(String(projectId), 10)]
      );
      const out = [];
      for (const row of r.rows) {
        out.push(await withdrawalRowToJson(row));
      }
      return res.json(out);
    }
    if (!locationId) return res.status(400).json({ error: 'locationId or projectId required' });
    const r = await pool.query(
      'SELECT id, location_id, phase, user_id, user_name, created_at, disbursement_permit_images_json, delivery_permit_images_json FROM location_withdrawal WHERE location_id = $1 AND phase = $2',
      [locationId, phase]
    );
    if (r.rows.length === 0) return res.json(null);
    res.json(await withdrawalRowToJson(r.rows[0]));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// سحوبات الخامات ضمن فترة (للتقرير اليومي المجمع من التقارير المفصّلة)
app.get('/location-withdrawals-for-period', async (req, res) => {
  try {
    const { dateFrom, dateTo, projectId } = req.query;
    if (!dateFrom || !dateTo) return res.status(400).json({ error: 'dateFrom and dateTo required' });
    const fromD = String(dateFrom).slice(0, 10);
    const toD = String(dateTo).slice(0, 10);
    let sql = `
      SELECT lw.location_id, lw.phase, lw.user_id, lw.user_name, lw.created_at, pl.project_id
      FROM location_withdrawal lw
      INNER JOIN project_locations pl ON pl.id = lw.location_id
      WHERE substring(lw.created_at from 1 for 10)::date >= $1::date
        AND substring(lw.created_at from 1 for 10)::date <= $2::date
    `;
    const params = [fromD, toD];
    if (projectId !== undefined && projectId !== '') {
      sql += ` AND pl.project_id = $3`;
      params.push(parseInt(String(projectId), 10));
    }
    const r = await pool.query(sql, params);
    const out = [];
    for (const row of r.rows) {
      const projectIdNum = parseInt(row.project_id, 10);
      const createdAt = row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
      const led = await pool.query(
        `SELECT material_name, quantity_delta, unit FROM project_stock_ledger
         WHERE project_id = $1 AND type = 'withdraw_location' AND created_at = $2
         ORDER BY material_name`,
        [projectIdNum, createdAt]
      );
      const materials = led.rows.map((l) => {
        const q = Math.abs(parseFloat(l.quantity_delta) || 0);
        return {
          material_name: l.material_name,
          quantity: String(q),
          unit: l.unit || '',
        };
      });
      out.push({
        location_id: parseInt(row.location_id, 10),
        phase: row.phase || 'first_fix',
        user_id: parseInt(row.user_id, 10),
        user_name: row.user_name,
        created_at: createdAt,
        project_id: projectIdNum,
        materials,
      });
    }
    res.json(out);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.post('/location-withdrawal', async (req, res) => {
  try {
    const { locationId, userId, userName, disbursementPermitImagesJson } = req.body;
    const phase = String(req.body?.phase || 'first_fix').trim().toLowerCase();
    const now = new Date().toISOString();
    const disbursementImages = withdrawalParsePermitImages(disbursementPermitImagesJson);
    if (disbursementImages == null) {
      return res.status(400).json({
        error: 'permit_images_required',
        message: 'يجب إرفاق أذن الصرف &التسليم (صورة أو صورتين كحد أقصى)',
      });
    }
    const existing = await pool.query('SELECT id FROM location_withdrawal WHERE location_id = $1 AND phase = $2', [locationId, phase]);
    if (existing.rows.length > 0) {
      return res.status(400).json({ error: 'already_withdrawn', message: 'تم سحب الخامات من هذا المكان مسبقاً' });
    }
    const loc = await pool.query('SELECT project_id FROM project_locations WHERE id = $1', [locationId]);
    if (loc.rows.length === 0) return res.status(404).json({ error: 'location not found' });
    const projectId = loc.rows[0].project_id;
    const materials = await pool.query('SELECT material_name, quantity, unit FROM location_materials WHERE location_id = $1 AND phase = $2', [locationId, phase]);
    for (const m of materials.rows) {
      const qtyNum = parseFloat(String(m.quantity).replace(/[^\d.]/g, '')) || 0;
      if (qtyNum <= 0) continue;
      const stock = await pool.query('SELECT id, quantity FROM project_stock WHERE project_id = $1 AND material_name = $2', [projectId, m.material_name]);
      if (stock.rows.length === 0) {
        return res.status(400).json({
          error: 'insufficient_stock',
          message: 'عملية سحب غير ناجحة الرصيد غير كافي',
        });
      }
      const current = parseFloat(String(stock.rows[0].quantity).replace(/[^\d.]/g, '')) || 0;
      if (current < qtyNum) {
        return res.status(400).json({
          error: 'insufficient_stock',
          message: 'عملية سحب غير ناجحة الرصيد غير كافي',
        });
      }
    }
    const storedImages = await storeInlineBlobList({
      keyPrefix: 'location-withdrawal',
      ownerId: userId,
      items: disbursementImages,
      fileNamePrefix: 'disbursement-permit',
    });
    const withdrawalIns = await pool.query(
      'INSERT INTO location_withdrawal (location_id, phase, user_id, user_name, created_at, disbursement_permit_images_json, delivery_permit_images_json) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
      [locationId, phase, userId, userName, now, JSON.stringify(storedImages), '[]']
    );
    const withdrawalId = parseInt(withdrawalIns.rows[0].id, 10);
    for (const m of materials.rows) {
      const qtyNum = parseFloat(String(m.quantity).replace(/[^\d.]/g, '')) || 0;
      if (qtyNum <= 0) continue;
      const stock = await pool.query('SELECT id, quantity FROM project_stock WHERE project_id = $1 AND material_name = $2', [projectId, m.material_name]);
      if (stock.rows.length > 0) {
        const current = parseFloat(String(stock.rows[0].quantity).replace(/[^\d.]/g, '')) || 0;
        const newQty = current - qtyNum;
        await pool.query('UPDATE project_stock SET quantity = $1 WHERE id = $2', [newQty.toString(), stock.rows[0].id]);
      }
      await pool.query(
        'INSERT INTO project_stock_ledger (project_id, material_name, unit, quantity_delta, type, created_at, user_id, user_name) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
        [projectId, m.material_name, m.unit || '', -qtyNum, 'withdraw_location', now, userId, userName]
      );
    }
    await pool.query(
      `UPDATE withdrawal_requests
       SET fulfilled_at = $1, updated_at = $1
       WHERE location_id = $2 AND phase = $3 AND engineer_user_id = $4
         AND overall_status = 'approved' AND fulfilled_at IS NULL`,
      [now, locationId, phase, userId]
    );
    const projRes = await pool.query('SELECT name FROM projects WHERE id = $1', [projectId]);
    const projectName = projRes.rows.length ? projRes.rows[0].name : null;
    await notifyAppAdminsIfSiteEngineer(pool, userId, {
      title: 'إتمام سحب خامات',
      body:
        `قام "${userName}" بإتمام سحب خامات من موقع فرعي — مشروع "${projectName || 'غير محدد'}" — مرحلة: ${phase}`,
      eventType: 'material_withdrawal_completed',
      actorUserId: userId,
      actorUserName: userName,
      projectName,
    });
    await notifyFileUpload(pool, userId, userName, {
      title: 'مرفقات سحب خامات',
      body:
        `قام "${userName}" بإرفاق أذن الصرف &التسليم مع سحب الخامات — مشروع "${projectName || 'غير محدد'}" — مرحلة: ${phase}`,
      eventType: 'withdrawal_permit_upload',
      projectName,
      attachmentSource: 'location_withdrawal',
      attachmentRecordId: withdrawalId,
      attachmentCount: disbursementImages.length,
    });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// إلغاء سحب الخامات لموقع فرعي: حذف السجل واسترجاع رصيد مخزن المشروع وسجل الاستهلاك (مسؤول التطبيق فقط من الواجهة)
app.delete('/location-withdrawal', async (req, res) => {
  try {
    const locationId = parseInt(String(req.query.locationId || ''), 10);
    const phase = String(req.query.phase || 'first_fix').trim().toLowerCase();
    if (!locationId) return res.status(400).json({ error: 'locationId required' });

    const wR = await pool.query(
      `SELECT id, location_id, phase, user_id, user_name, created_at,
              disbursement_permit_images_json, delivery_permit_images_json
       FROM location_withdrawal WHERE location_id = $1 AND phase = $2`,
      [locationId, phase]
    );
    if (wR.rows.length === 0) {
      return res.status(404).json({ error: 'not_found', message: 'لا يوجد سحب مسجل لهذا الموقع' });
    }
    const w = wR.rows[0];
    const createdAt = w.created_at instanceof Date ? w.created_at.toISOString() : String(w.created_at);

    const loc = await pool.query('SELECT project_id FROM project_locations WHERE id = $1', [locationId]);
    if (loc.rows.length === 0) return res.status(404).json({ error: 'location not found' });
    const projectId = loc.rows[0].project_id;

    const ledgers = await pool.query(
      `SELECT id, material_name, quantity_delta, unit FROM project_stock_ledger
       WHERE project_id = $1 AND type = 'withdraw_location' AND created_at = $2`,
      [projectId, createdAt]
    );

    for (const l of ledgers.rows) {
      const qtyNum = Math.abs(parseFloat(l.quantity_delta) || 0);
      if (qtyNum <= 0) continue;
      const stock = await pool.query(
        'SELECT id, quantity FROM project_stock WHERE project_id = $1 AND material_name = $2',
        [projectId, l.material_name]
      );
      if (stock.rows.length > 0) {
        const current = parseFloat(String(stock.rows[0].quantity).replace(/[^\d.]/g, '')) || 0;
        const newQty = current + qtyNum;
        await pool.query('UPDATE project_stock SET quantity = $1 WHERE id = $2', [newQty.toString(), stock.rows[0].id]);
      } else {
        await pool.query(
          'INSERT INTO project_stock (project_id, material_name, quantity, unit) VALUES ($1, $2, $3, $4)',
          [projectId, l.material_name, qtyNum.toFixed(2), l.unit || '']
        );
      }
    }

    if (ledgers.rows.length > 0) {
      await pool.query(
        `DELETE FROM project_stock_ledger WHERE project_id = $1 AND type = 'withdraw_location' AND created_at = $2`,
        [projectId, createdAt]
      );
    }

    await withdrawalDeletePermitBlobs(w);
    await pool.query('DELETE FROM location_withdrawal WHERE location_id = $1 AND phase = $2', [locationId, phase]);
    res.json({ ok: true, restoredLedgerRows: ledgers.rows.length });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

function withdrawalRequestRowToJson(row) {
  return {
    id: parseInt(row.id, 10),
    project_id: parseInt(row.project_id, 10),
    location_id: parseInt(row.location_id, 10),
    phase: row.phase || 'first_fix',
    engineer_user_id: parseInt(row.engineer_user_id, 10),
    engineer_user_name: row.engineer_user_name,
    location_path_label: row.location_path_label || '',
    sem_status: row.sem_status || 'pending',
    om_status: row.om_status || 'pending',
    sem_reason: row.sem_reason,
    om_reason: row.om_reason,
    sem_responded_at: row.sem_responded_at,
    om_responded_at: row.om_responded_at,
    overall_status: row.overall_status || 'pending',
    fulfilled_at: row.fulfilled_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

app.post('/withdrawal-requests', async (req, res) => {
  try {
    const projectId = parseInt(String(req.body?.projectId ?? req.body?.project_id ?? ''), 10);
    const locationId = parseInt(String(req.body?.locationId ?? req.body?.location_id ?? ''), 10);
    const userId = callerUserId(req, req.body?.userId ?? req.body?.user_id);
    const userName = String(req.body?.userName ?? req.body?.user_name ?? '').trim();
    const phase = String(req.body?.phase || 'first_fix').trim().toLowerCase();
    const locationPathLabel = String(req.body?.locationPathLabel ?? req.body?.location_path_label ?? '').trim();
    if (Number.isNaN(projectId) || Number.isNaN(locationId) || Number.isNaN(userId) || !userName) {
      return res.status(400).json({ error: 'missing fields' });
    }
    const loc = await pool.query(
      'SELECT id, project_id FROM project_locations WHERE id = $1',
      [locationId]
    );
    if (loc.rows.length === 0) return res.status(404).json({ error: 'location not found' });
    if (parseInt(loc.rows[0].project_id, 10) !== projectId) {
      return res.status(400).json({ error: 'project mismatch' });
    }
    const ex = await pool.query(
      `SELECT * FROM withdrawal_requests
       WHERE location_id = $1 AND phase = $2
         AND fulfilled_at IS NULL
         AND overall_status IN ('pending', 'approved')`,
      [locationId, phase]
    );
    if (ex.rows.length > 0) {
      const r = ex.rows[0];
      if (parseInt(r.engineer_user_id, 10) !== userId) {
        return res.status(409).json({ error: 'existing_request_other_engineer' });
      }
      if (String(r.overall_status) === 'approved') {
        return res.status(409).json({ error: 'already_approved_complete_flow' });
      }
      return res.json({ ...withdrawalRequestRowToJson(r), existing: true });
    }
    const now = new Date().toISOString();
    const proj = await pool.query('SELECT name FROM projects WHERE id = $1', [projectId]);
    const projectName = proj.rows.length ? proj.rows[0].name : '';
    const ins = await pool.query(
      `INSERT INTO withdrawal_requests (
        project_id, location_id, phase, engineer_user_id, engineer_user_name,
        location_path_label, sem_status, om_status, overall_status,
        created_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,'pending','pending','pending',$7,$7)
      RETURNING *`,
      [projectId, locationId, phase, userId, userName, locationPathLabel || '', now]
    );
    const row = ins.rows[0];
    const idNum = parseInt(row.id, 10);
    const bodyN = wrBuildSemNewRequestBody(
      userName,
      projectName,
      locationPathLabel || '',
      idNum,
      now,
    );
    await withdrawalInsertNotificationsForRoles(pool, ['site_engineer_manager', 'projects_manager'], {
      title: 'طلب سحب خامات',
      body: bodyN,
      event_type: 'withdrawal_request_new',
      actor_user_id: userId,
      actor_user_name: userName,
      project_name: projectName,
      withdrawal_request_id: idNum,
    });
    res.json({ ...withdrawalRequestRowToJson(row), existing: false });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/withdrawal-requests/for-engineer-project', async (req, res) => {
  try {
    const projectId = parseInt(String(req.query.projectId ?? ''), 10);
    const engineerUserId = parseInt(String(req.query.engineerUserId ?? ''), 10);
    if (Number.isNaN(projectId) || Number.isNaN(engineerUserId)) {
      return res.status(400).json({ error: 'projectId and engineerUserId required' });
    }
    const r = await pool.query(
      `SELECT * FROM withdrawal_requests
       WHERE project_id = $1 AND engineer_user_id = $2 AND fulfilled_at IS NULL
       ORDER BY id DESC`,
      [projectId, engineerUserId]
    );
    res.json(r.rows.map(withdrawalRequestRowToJson));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// طلبات سحب الخامات ضمن فترة (لتقرير متابعة خطة اليوم — عمود سحب الخامات)
app.get('/withdrawal-requests-for-period', async (req, res) => {
  try {
    const { dateFrom, dateTo, projectId, engineerUserId } = req.query;
    if (!dateFrom || !dateTo) {
      return res.status(400).json({ error: 'dateFrom and dateTo required' });
    }
    const fromD = String(dateFrom).slice(0, 10);
    const toD = String(dateTo).slice(0, 10);
    let sql = `
      SELECT wr.*, p.name AS project_name
      FROM withdrawal_requests wr
      LEFT JOIN projects p ON p.id = wr.project_id
      WHERE substring(wr.created_at from 1 for 10)::date >= $1::date
        AND substring(wr.created_at from 1 for 10)::date <= $2::date
    `;
    const params = [fromD, toD];
    if (projectId !== undefined && projectId !== '') {
      params.push(parseInt(String(projectId), 10));
      sql += ` AND wr.project_id = $${params.length}`;
    }
    if (engineerUserId !== undefined && engineerUserId !== '') {
      params.push(parseInt(String(engineerUserId), 10));
      sql += ` AND wr.engineer_user_id = $${params.length}`;
    }
    sql += ' ORDER BY wr.id ASC';
    const r = await pool.query(sql, params);
    res.json(
      r.rows.map((row) => ({
        ...withdrawalRequestRowToJson(row),
        project_name: row.project_name,
      }))
    );
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/withdrawal-requests/open', async (req, res) => {
  try {
    const locationId = parseInt(String(req.query.locationId ?? ''), 10);
    const phase = String(req.query.phase || 'first_fix').trim().toLowerCase();
    if (Number.isNaN(locationId)) return res.status(400).json({ error: 'locationId required' });
    const r = await pool.query(
      `SELECT * FROM withdrawal_requests
       WHERE location_id = $1 AND phase = $2
         AND fulfilled_at IS NULL
         AND overall_status IN ('pending', 'approved')`,
      [locationId, phase]
    );
    if (r.rows.length === 0) return res.json(null);
    res.json(withdrawalRequestRowToJson(r.rows[0]));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/withdrawal-requests/action-count', async (req, res) => {
  try {
    const userId = callerUserId(req, req.query.userId);
    const role = String(req.query.role || '').trim();
    if (Number.isNaN(userId) || !role) return res.status(400).json({ error: 'userId and role required' });
    const u = await pool.query('SELECT role FROM users WHERE id = $1', [userId]);
    if (u.rows.length === 0 || String(u.rows[0].role) !== role) {
      return res.json({ count: 0 });
    }
    let q;
    if (isSemLikeRole(role)) {
      q = `SELECT (
        (SELECT COUNT(*)::int FROM withdrawal_requests
           WHERE overall_status = 'pending' AND sem_status = 'pending' AND fulfilled_at IS NULL)
        +
        (SELECT COUNT(*)::int FROM executed_plans
           WHERE status = 'postponed' AND sem_resolved_at IS NULL)
      ) AS c`;
    } else if (role === 'operation_manager') {
      q = `SELECT COUNT(*)::int AS c FROM withdrawal_requests
           WHERE overall_status = 'pending' AND om_status = 'pending'
             AND sem_status = 'approved' AND fulfilled_at IS NULL`;
    } else {
      return res.json({ count: 0 });
    }
    const c = await pool.query(q);
    res.json({ count: parseInt(c.rows[0]?.c || '0', 10) });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/withdrawal-requests/pending-actions', async (req, res) => {
  try {
    const userId = callerUserId(req, req.query.userId);
    const role = String(req.query.role || '').trim();
    if (Number.isNaN(userId) || !role) return res.status(400).json({ error: 'userId and role required' });
    const u = await pool.query('SELECT role FROM users WHERE id = $1', [userId]);
    if (u.rows.length === 0 || String(u.rows[0].role) !== role) {
      return res.json([]);
    }
    let r;
    if (isSemLikeRole(role)) {
      r = await pool.query(
        `SELECT wr.*, p.name AS project_name FROM withdrawal_requests wr
         INNER JOIN projects p ON p.id = wr.project_id
         WHERE wr.sem_responded_at IS NOT NULL
            OR (wr.overall_status = 'pending' AND wr.sem_status = 'pending' AND wr.fulfilled_at IS NULL)
         ORDER BY COALESCE(wr.sem_responded_at, wr.created_at) DESC, wr.id DESC`
      );
    } else if (role === 'operation_manager') {
      r = await pool.query(
        `SELECT wr.*, p.name AS project_name FROM withdrawal_requests wr
         INNER JOIN projects p ON p.id = wr.project_id
         WHERE wr.om_responded_at IS NOT NULL
            OR (wr.overall_status = 'pending' AND wr.om_status = 'pending'
                AND wr.sem_status = 'approved' AND wr.fulfilled_at IS NULL)
         ORDER BY COALESCE(wr.om_responded_at, wr.created_at) DESC, wr.id DESC`
      );
    } else {
      return res.json([]);
    }
    res.json(
      r.rows.map((row) => ({
        ...withdrawalRequestRowToJson(row),
        project_name: row.project_name,
      }))
    );
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/withdrawal-requests/:id', async (req, res) => {
  try {
    const id = parseInt(String(req.params.id || ''), 10);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'invalid id' });
    const r = await pool.query(
      `SELECT wr.*, p.name AS project_name FROM withdrawal_requests wr
       LEFT JOIN projects p ON p.id = wr.project_id
       WHERE wr.id = $1`,
      [id]
    );
    if (r.rows.length === 0) return res.status(404).json({ error: 'not found' });
    res.json({
      ...withdrawalRequestRowToJson(r.rows[0]),
      project_name: r.rows[0].project_name,
    });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.put('/withdrawal-requests/:id/respond', async (req, res) => {
  try {
    const id = parseInt(String(req.params.id || ''), 10);
    const userId = callerUserId(req, req.body?.userId ?? req.body?.user_id);
    const decision = String(req.body?.decision || '').trim().toLowerCase();
    const reason = req.body?.reason != null ? String(req.body.reason).trim() : '';
    if (Number.isNaN(id) || Number.isNaN(userId) || (decision !== 'approve' && decision !== 'reject')) {
      return res.status(400).json({ error: 'invalid request' });
    }
    if (decision === 'reject' && !reason) {
      return res.status(400).json({ error: 'reason_required' });
    }
    const actorQ = await pool.query('SELECT id, email, role, name FROM users WHERE id = $1', [userId]);
    if (actorQ.rows.length === 0) return res.status(404).json({ error: 'user not found' });
    const actorRow = applyViewAsToUser(actorQ.rows[0], req);
    const actorRole = String(actorRow.role || '');
    if (!isSemLikeRole(actorRole) && actorRole !== 'operation_manager') {
      return res.status(403).json({ error: 'forbidden' });
    }
    const rq = await pool.query('SELECT * FROM withdrawal_requests WHERE id = $1', [id]);
    if (rq.rows.length === 0) return res.status(404).json({ error: 'not found' });
    const row = rq.rows[0];
    if (row.fulfilled_at != null || String(row.overall_status) === 'rejected') {
      return res.status(400).json({ error: 'closed' });
    }
    if (String(row.overall_status) === 'approved') {
      return res.status(400).json({ error: 'already_approved' });
    }
    const now = new Date().toISOString();
    const proj = await pool.query('SELECT name FROM projects WHERE id = $1', [row.project_id]);
    const projectName = proj.rows.length ? proj.rows[0].name : '';
    const pathLabel = row.location_path_label || '';
    const engId = parseInt(row.engineer_user_id, 10);
    const engName = row.engineer_user_name;

    if (isSemLikeRole(actorRole)) {
      if (String(row.sem_status) !== 'pending') {
        return res.status(400).json({ error: 'already_responded' });
      }
      if (decision === 'reject') {
        await pool.query(
          `UPDATE withdrawal_requests SET sem_status = 'rejected', sem_reason = $1, sem_responded_at = $2,
           overall_status = 'rejected', updated_at = $2 WHERE id = $3`,
          [reason, now, id]
        );
        await wrAppendAndMarkActionTaken(pool, {
          withdrawalRequestId: id,
          recipientRole: 'site_engineer_manager',
          appendLine: `تم رفض الطلب — ${withdrawalFormatSubmittedAt(now)}\nالسبب: ${reason}`,
        });
        await withdrawalNotifyEngineer(pool, engId, {
          title: 'رفض طلب سحب خامات',
          body: `تم رفض طلبك بسبب: ${reason}`,
          event_type: 'withdrawal_request_rejected',
          actor_user_id: userId,
          actor_user_name: actorRow.name,
          project_name: projectName,
          withdrawal_request_id: id,
        });
        return res.json({ ok: true });
      }
      await pool.query(
        `UPDATE withdrawal_requests SET sem_status = 'approved', sem_responded_at = $1, updated_at = $1 WHERE id = $2`,
        [now, id]
      );
      await wrAppendAndMarkActionTaken(pool, {
        withdrawalRequestId: id,
        recipientRole: 'site_engineer_manager',
        appendLine: `تم الموافقة على الطلب — ${withdrawalFormatSubmittedAt(now)}`,
      });
      const omBody = wrBuildOmRequestBody(
        engName,
        projectName,
        pathLabel,
        id,
        row.created_at,
        now,
      );
      await withdrawalInsertNotificationsForRoles(pool, ['operation_manager'], {
        title: 'طلب سحب خامات',
        body: omBody,
        event_type: 'withdrawal_request_pending_om',
        actor_user_id: engId,
        actor_user_name: engName,
        project_name: projectName,
        withdrawal_request_id: id,
      });
      return res.json({ ok: true });
    }

    if (actorRole === 'operation_manager') {
      if (String(row.sem_status) !== 'approved') {
        return res.status(400).json({ error: 'sem_approval_required' });
      }
      if (String(row.om_status) !== 'pending') {
        return res.status(400).json({ error: 'already_responded' });
      }
      if (decision === 'reject') {
        await pool.query(
          `UPDATE withdrawal_requests SET om_status = 'rejected', om_reason = $1, om_responded_at = $2,
           overall_status = 'rejected', updated_at = $2 WHERE id = $3`,
          [reason, now, id]
        );
        await wrAppendAndMarkActionTaken(pool, {
          withdrawalRequestId: id,
          recipientRole: 'operation_manager',
          appendLine: `تم رفض الطلب — ${withdrawalFormatSubmittedAt(now)}\nالسبب: ${reason}`,
        });
        await wrAppendToWithdrawalNotification(pool, {
          withdrawalRequestId: id,
          recipientRole: 'site_engineer_manager',
          appendLine: `رُفض من مدير العمليات — ${withdrawalFormatSubmittedAt(now)}\nالسبب: ${reason}`,
        });
        await withdrawalNotifyEngineer(pool, engId, {
          title: 'رفض طلب سحب خامات',
          body: `تم رفض طلبك بسبب: ${reason}`,
          event_type: 'withdrawal_request_rejected',
          actor_user_id: userId,
          actor_user_name: actorRow.name,
          project_name: projectName,
          withdrawal_request_id: id,
        });
        return res.json({ ok: true });
      }
      await pool.query(
        `UPDATE withdrawal_requests SET om_status = 'approved', om_responded_at = $1, updated_at = $1 WHERE id = $2`,
        [now, id]
      );
      await pool.query(
        `UPDATE withdrawal_requests SET overall_status = 'approved', updated_at = $1 WHERE id = $2`,
        [now, id]
      );
      await wrAppendAndMarkActionTaken(pool, {
        withdrawalRequestId: id,
        recipientRole: 'operation_manager',
        appendLine: `تم الموافقة على الطلب — ${withdrawalFormatSubmittedAt(now)}`,
      });
      await wrAppendToWithdrawalNotification(pool, {
        withdrawalRequestId: id,
        recipientRole: 'site_engineer_manager',
        appendLine: `وافق مدير العمليات على الطلب — ${withdrawalFormatSubmittedAt(now)}`,
      });
      await withdrawalNotifyEngineer(pool, engId, {
        title: 'تمت الموافقة على طلب سحب الخامات',
        body:
          `تمت الموافقة على طلب السحب — يمكنك إكمال عملية السحب وإرفاق الملفات المطلوبة ` +
          `(إذن الصرف وإذن التسليم).\n` +
          `الموقع: ${pathLabel || '—'} — مشروع "${projectName}"`,
        event_type: 'withdrawal_request_approved',
        actor_user_id: userId,
        actor_user_name: actorRow.name,
        project_name: projectName,
        withdrawal_request_id: id,
      });
      return res.json({ ok: true });
    }
    return res.status(403).json({ error: 'forbidden' });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.put('/withdrawal-requests/:id/fulfill', async (req, res) => {
  try {
    const id = parseInt(String(req.params.id || ''), 10);
    const userId = callerUserId(req, req.body?.userId ?? req.body?.user_id);
    if (Number.isNaN(id) || Number.isNaN(userId)) return res.status(400).json({ error: 'invalid' });
    const rq = await pool.query('SELECT * FROM withdrawal_requests WHERE id = $1', [id]);
    if (rq.rows.length === 0) return res.status(404).json({ error: 'not found' });
    const row = rq.rows[0];
    if (parseInt(row.engineer_user_id, 10) !== userId) {
      return res.status(403).json({ error: 'forbidden' });
    }
    if (String(row.overall_status) !== 'approved') {
      return res.status(400).json({ error: 'not_approved' });
    }
    if (row.fulfilled_at != null) return res.json({ ok: true });
    const now = new Date().toISOString();
    await pool.query(
      `UPDATE withdrawal_requests SET fulfilled_at = $1, updated_at = $1 WHERE id = $2`,
      [now, id]
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// ——— Reports-SYS (circulated reports workflow) ———
app.get('/reports-sys/check-name', async (req, res) => {
  try {
    const name = String(req.query.name || '').trim();
    const excludeId = parseInt(String(req.query.excludeId || ''), 10);
    if (!name) return res.json({ available: false, error: 'name_required' });
    const r = await pool.query(
      `SELECT id FROM reports_sys WHERE LOWER(TRIM(report_name)) = LOWER(TRIM($1)) LIMIT 1`,
      [name],
    );
    if (r.rows.length === 0) return res.json({ available: true });
    const existingId = parseInt(r.rows[0].id, 10);
    if (!Number.isNaN(excludeId) && existingId === excludeId) {
      return res.json({ available: true });
    }
    return res.json({ available: false });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/reports-sys/pending-count', async (req, res) => {
  try {
    const userId = callerUserId(req, req.query.userId);
    if (Number.isNaN(userId)) return res.status(400).json({ error: 'userId required' });
    const r = await pool.query(
      `SELECT COUNT(*)::int AS count FROM reports_sys
       WHERE current_assignee_user_id = $1 AND status = 'pending_review'`,
      [userId],
    );
    res.json({ count: r.rows[0]?.count ?? 0 });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/reports-sys/inbox', async (req, res) => {
  try {
    const userId = callerUserId(req, req.query.userId);
    const tab = String(req.query.tab || 'pending').trim().toLowerCase();
    const requesterEmail = String(req.query.requesterEmail || '').trim().toLowerCase();
    const searchQ = String(req.query.q || req.query.search || '').trim();
    if (Number.isNaN(userId)) return res.status(400).json({ error: 'userId required' });

    let sql;
    let params;
    if (tab === 'pending') {
      sql = `SELECT * FROM reports_sys
             WHERE current_assignee_user_id = $1 AND status IN ('pending_review', 'returned_for_edit')
             ORDER BY updated_at DESC`;
      params = [userId];
    } else if (tab === 'sent') {
      sql = `SELECT DISTINCT r.* FROM reports_sys r
             INNER JOIN reports_sys_actions a ON a.report_id = r.id
             WHERE a.actor_user_id = $1
             ORDER BY r.updated_at DESC`;
      params = [userId];
    } else if (tab === 'created') {
      sql = `SELECT * FROM reports_sys WHERE created_by_user_id = $1 ORDER BY updated_at DESC`;
      params = [userId];
    } else if (tab === 'archive') {
      const actor = await pool.query('SELECT role, email FROM users WHERE id = $1', [userId]);
      if (actor.rows.length === 0) return res.status(404).json({ error: 'user not found' });
      const canViewArchive = reportsSysHasFullAccess(String(actor.rows[0].role || ''));
      if (!canViewArchive) return res.status(403).json({ error: 'forbidden' });
      let archiveSql = `SELECT * FROM reports_sys WHERE status = 'archived'`;
      let archiveParams = [];
      ({ sql: archiveSql, params: archiveParams } = reportsSysAppendTextSearch(
        archiveSql,
        archiveParams,
        searchQ,
      ));
      sql = `${archiveSql} ORDER BY archived_at DESC NULLS LAST, updated_at DESC`;
      params = archiveParams;
    } else if (tab === 'rejected') {
      const actor = await pool.query('SELECT role, email FROM users WHERE id = $1', [userId]);
      if (actor.rows.length === 0) return res.status(404).json({ error: 'user not found' });
      if (!reportsSysHasFullAccess(String(actor.rows[0].role || ''))) {
        let rejectedSql = `SELECT * FROM reports_sys
               WHERE status = 'rejected' AND created_by_user_id = $1`;
        let rejectedParams = [userId];
        ({ sql: rejectedSql, params: rejectedParams } = reportsSysAppendTextSearch(
          rejectedSql,
          rejectedParams,
          searchQ,
        ));
        sql = `${rejectedSql} ORDER BY rejected_at DESC NULLS LAST, updated_at DESC`;
        params = rejectedParams;
      } else {
        let rejectedSql = `SELECT * FROM reports_sys WHERE status = 'rejected'`;
        let rejectedParams = [];
        ({ sql: rejectedSql, params: rejectedParams } = reportsSysAppendTextSearch(
          rejectedSql,
          rejectedParams,
          searchQ,
        ));
        sql = `${rejectedSql} ORDER BY rejected_at DESC NULLS LAST, updated_at DESC`;
        params = rejectedParams;
      }
    } else if (tab === 'all') {
      const actor = await pool.query('SELECT role FROM users WHERE id = $1', [userId]);
      if (actor.rows.length === 0) return res.status(404).json({ error: 'user not found' });
      if (!reportsSysHasFullAccess(String(actor.rows[0].role || ''))) {
        return res.status(403).json({ error: 'forbidden' });
      }
      sql = `SELECT * FROM reports_sys ORDER BY updated_at DESC`;
      params = [];
    } else if (tab === 'activity') {
      const actor = await pool.query('SELECT role, email FROM users WHERE id = $1', [userId]);
      if (actor.rows.length === 0) return res.status(404).json({ error: 'user not found' });
      if (!reportsSysCanViewActivityLog(actor.rows[0].role, actor.rows[0].email)) {
        return res.status(403).json({ error: 'forbidden' });
      }
      const act = await pool.query(
        `SELECT a.id, a.report_id, a.actor_user_id, a.actor_user_name, a.action, a.comment,
                a.from_user_id, a.to_user_id, a.to_user_name, a.created_at,
                r.report_name, r.report_type, r.project_name
         FROM reports_sys_actions a
         INNER JOIN reports_sys r ON r.id = a.report_id
         ORDER BY a.created_at DESC, a.id DESC
         LIMIT 3000`,
      );
      return res.json(act.rows.map((row) => ({
        id: parseInt(row.id, 10),
        report_id: parseInt(row.report_id, 10),
        report_name: row.report_name || '',
        report_type: row.report_type || '',
        project_name: row.project_name || '',
        actor_user_id: parseInt(row.actor_user_id, 10),
        actor_user_name: row.actor_user_name || '',
        action: row.action || '',
        comment: row.comment || null,
        from_user_id: row.from_user_id != null ? parseInt(row.from_user_id, 10) : null,
        to_user_id: row.to_user_id != null ? parseInt(row.to_user_id, 10) : null,
        to_user_name: row.to_user_name || null,
        created_at: row.created_at,
      })));
    } else {
      return res.status(400).json({ error: 'invalid tab' });
    }

    const r = params.length
      ? await pool.query(sql, params)
      : await pool.query(sql);
    res.json(r.rows.map((row) => reportsSysMapRow(row)));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/reports-sys/:id', async (req, res) => {
  try {
    const id = parseInt(String(req.params.id || ''), 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: 'invalid id' });
    const detail = await reportsSysLoadDetail(pool, id);
    if (!detail) return res.status(404).json({ error: 'not found' });
    res.json(detail);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.delete('/reports-sys/:id', async (req, res) => {
  try {
    const id = parseInt(String(req.params.id || ''), 10);
    const userId = callerUserId(req, req.query.userId || req.body?.userId);
    if (Number.isNaN(id) || Number.isNaN(userId)) {
      return res.status(400).json({ error: 'invalid' });
    }

    const actor = await pool.query('SELECT id, name, email FROM users WHERE id = $1', [userId]);
    if (actor.rows.length === 0) return res.status(404).json({ error: 'user not found' });
    const actorEmail = String(actor.rows[0].email || '').trim().toLowerCase();
    if (actorEmail !== REPORTS_SYS_PRIMARY_ADMIN_EMAIL.toLowerCase()) {
      return res.status(403).json({ error: 'forbidden_delete' });
    }

    const existing = await pool.query(
      'SELECT id, report_name FROM reports_sys WHERE id = $1',
      [id],
    );
    if (existing.rows.length === 0) return res.status(404).json({ error: 'not found' });

    await reportsSysDeleteAttachments(pool, id);
    await pool.query('DELETE FROM reports_sys WHERE id = $1', [id]);

    await reportsSysNotifyPrimaryAdmin(pool, {
      title: 'Reports-SYS — حذف تقرير',
      body: `${actor.rows[0].name} حذف التقرير «${existing.rows[0].report_name}» نهائياً`,
      eventType: `reports_sys_${id}`,
      actorUserId: userId,
      actorUserName: actor.rows[0].name,
      reportName: existing.rows[0].report_name,
    });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/reports-sys/:id/attachments/:attachmentId', async (req, res) => {
  try {
    const reportId = parseInt(String(req.params.id || ''), 10);
    const attachmentId = parseInt(String(req.params.attachmentId || ''), 10);
    if (Number.isNaN(reportId) || Number.isNaN(attachmentId)) {
      return res.status(400).json({ error: 'invalid' });
    }
    const r = await pool.query(
      `SELECT file_name, mime_type, data_base64, storage_backend, storage_key
       FROM reports_sys_attachments
       WHERE id = $1 AND report_id = $2`,
      [attachmentId, reportId],
    );
    if (r.rows.length === 0) return res.status(404).json({ error: 'not found' });
    const dataBase64 = await reportsSysLoadAttachmentBase64(r.rows[0]);
    res.json({
      file_name: r.rows[0].file_name,
      mime_type: r.rows[0].mime_type,
      data_base64: dataBase64,
    });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.post('/reports-sys', async (req, res) => {
  try {
    const b = req.body || {};
    const userId = parseInt(String(b.userId ?? b.user_id ?? ''), 10);
    const reportName = String(b.reportName ?? b.report_name ?? '').trim();
    const reportType = String(b.reportType ?? b.report_type ?? '').trim();
    const summary = String(b.summary ?? '').trim();
    const notes = b.notes != null ? String(b.notes).trim() : '';
    const sourceReportId = b.sourceReportId != null
      ? parseInt(String(b.sourceReportId), 10)
      : null;
    if (Number.isNaN(userId) || !reportName || !reportType || !summary) {
      return res.status(400).json({ error: 'missing fields' });
    }
    if (!REPORTS_SYS_TYPES.includes(reportType)) {
      return res.status(400).json({ error: 'invalid_report_type' });
    }
    const actor = await pool.query('SELECT id, name, email FROM users WHERE id = $1', [userId]);
    if (actor.rows.length === 0) return res.status(404).json({ error: 'user not found' });
    const dup = await pool.query(
      `SELECT id FROM reports_sys WHERE LOWER(TRIM(report_name)) = LOWER(TRIM($1)) LIMIT 1`,
      [reportName],
    );
    if (dup.rows.length > 0) return res.status(409).json({ error: 'name_taken' });

    const project = await reportsSysResolveProject(pool, b);
    if (project.error) return res.status(400).json({ error: project.error });

    const now = new Date().toISOString();
    const ins = await pool.query(
      `INSERT INTO reports_sys (
        report_name, report_type, summary, notes, status,
        created_by_user_id, created_by_user_name,
        current_assignee_user_id, current_assignee_user_name,
        source_report_id, project_id, project_name,
        created_at, updated_at
      ) VALUES ($1,$2,$3,$4,'draft',$5,$6,$5,$6,$7,$8,$9,$10,$10) RETURNING id`,
      [
        reportName,
        reportType,
        summary,
        notes || null,
        userId,
        actor.rows[0].name,
        Number.isNaN(sourceReportId) ? null : sourceReportId,
        project.project_id,
        project.project_name,
        now,
      ],
    );
    const reportId = parseInt(ins.rows[0].id, 10);
    await reportsSysInsertAction(pool, {
      reportId,
      actorUserId: userId,
      actorUserName: actor.rows[0].name,
      action: 'created',
      comment: sourceReportId ? `من تقرير سابق #${sourceReportId}` : null,
    });
    await reportsSysNotifyPrimaryAdmin(pool, {
      title: 'Reports-SYS — تقرير جديد',
      body: `أنشأ ${actor.rows[0].name} مسودة تقرير «${reportName}» (${reportType})`,
      eventType: `reports_sys_${reportId}`,
      actorUserId: userId,
      actorUserName: actor.rows[0].name,
      reportName,
    });
    const detail = await reportsSysLoadDetail(pool, reportId);
    res.status(201).json(detail);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.put('/reports-sys/:id', async (req, res) => {
  try {
    const id = parseInt(String(req.params.id || ''), 10);
    const b = req.body || {};
    const userId = parseInt(String(b.userId ?? b.user_id ?? ''), 10);
    if (Number.isNaN(id) || Number.isNaN(userId)) return res.status(400).json({ error: 'invalid' });

    const rq = await pool.query('SELECT * FROM reports_sys WHERE id = $1', [id]);
    if (rq.rows.length === 0) return res.status(404).json({ error: 'not found' });
    const row = rq.rows[0];
    const status = String(row.status);
    const creatorId = parseInt(row.created_by_user_id, 10);
    const assigneeId = row.current_assignee_user_id != null
      ? parseInt(row.current_assignee_user_id, 10)
      : null;

    if (userId !== creatorId) return res.status(403).json({ error: 'forbidden' });
    if (status === 'pending_review') {
      const actions = await reportsSysLoadActions(pool, id);
      if (reportsSysAssigneeActedAfterLastSend(actions)) {
        return res.status(400).json({ error: 'not_editable' });
      }
    } else if (status === 'draft' || status === 'returned_for_edit') {
      if (assigneeId !== userId) return res.status(403).json({ error: 'not_current_holder' });
    } else {
      return res.status(400).json({ error: 'not_editable' });
    }

    const reportName = String(b.reportName ?? b.report_name ?? row.report_name).trim();
    const reportType = String(b.reportType ?? b.report_type ?? row.report_type).trim();
    const summary = String(b.summary ?? row.summary ?? '').trim();
    const notes = b.notes != null ? String(b.notes).trim() : (row.notes || '');
    if (!reportName || !reportType || !summary) {
      return res.status(400).json({ error: 'missing fields' });
    }
    if (!REPORTS_SYS_TYPES.includes(reportType)) {
      return res.status(400).json({ error: 'invalid_report_type' });
    }
    const dup = await pool.query(
      `SELECT id FROM reports_sys WHERE LOWER(TRIM(report_name)) = LOWER(TRIM($1)) AND id <> $2 LIMIT 1`,
      [reportName, id],
    );
    if (dup.rows.length > 0) return res.status(409).json({ error: 'name_taken' });

    const project = await reportsSysResolveProject(pool, b, row);
    if (project.error) return res.status(400).json({ error: project.error });

    const now = new Date().toISOString();
    await pool.query(
      `UPDATE reports_sys SET report_name=$1, report_type=$2, summary=$3, notes=$4,
       project_id=$5, project_name=$6, updated_at=$7 WHERE id=$8`,
      [
        reportName,
        reportType,
        summary,
        notes || null,
        project.project_id,
        project.project_name,
        now,
        id,
      ],
    );

    const actor = await pool.query('SELECT name FROM users WHERE id = $1', [userId]);
    const actorName = actor.rows.length ? actor.rows[0].name : '';

    let savedAttachmentsCount = 0;
    if (Array.isArray(b.attachments)) {
      await reportsSysDeleteAttachments(pool, id);
      try {
        for (const att of b.attachments) {
          const inserted = await reportsSysInsertAttachment(pool, id, att, now);
          if (inserted) savedAttachmentsCount += 1;
        }
      } catch (attErr) {
        if (attErr && attErr.code === 'attachment_too_large') {
          return res.status(400).json({ error: 'attachment_too_large' });
        }
        throw attErr;
      }
    }

    await reportsSysNotifyPrimaryAdmin(pool, {
      title: 'Reports-SYS — تعديل تقرير',
      body: `عدّل ${actorName} التقرير «${reportName}»`,
      eventType: `reports_sys_${id}`,
      actorUserId: userId,
      actorUserName: actorName,
      reportName,
    });

    if (savedAttachmentsCount > 0) {
      await notifyFileUpload(pool, userId, actorName, {
        title: 'مرفقات Reports-SYS',
        body:
          `قام "${actorName}" بإرفاق ${savedAttachmentsCount} ملف مع التقرير «${reportName}»\n` +
          `رقم التقرير: ${id}`,
        eventType: 'reports_sys_attachment',
        projectName: project.project_name || null,
        attachmentSource: 'reports_sys',
        attachmentRecordId: id,
        attachmentCount: savedAttachmentsCount,
      });
    }

    const detail = await reportsSysLoadDetail(pool, id);
    res.json(detail);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.post('/reports-sys/:id/submit', async (req, res) => {
  try {
    const id = parseInt(String(req.params.id || ''), 10);
    const b = req.body || {};
    const userId = parseInt(String(b.userId ?? b.user_id ?? ''), 10);
    const toUserId = parseInt(String(b.toUserId ?? b.to_user_id ?? ''), 10);
    const comment = b.comment != null ? String(b.comment).trim() : '';
    if (Number.isNaN(id) || Number.isNaN(userId) || Number.isNaN(toUserId)) {
      return res.status(400).json({ error: 'invalid' });
    }
    if (userId === toUserId) return res.status(400).json({ error: 'cannot_send_to_self' });

    const rq = await pool.query('SELECT * FROM reports_sys WHERE id = $1', [id]);
    if (rq.rows.length === 0) return res.status(404).json({ error: 'not found' });
    const row = rq.rows[0];
    const status = String(row.status);
    const creatorId = parseInt(row.created_by_user_id, 10);
    const assigneeId = row.current_assignee_user_id != null
      ? parseInt(row.current_assignee_user_id, 10)
      : null;

    let actionType;
    const prevAssigneeId = assigneeId;
    if (status === 'pending_review') {
      if (userId !== creatorId) return res.status(403).json({ error: 'forbidden' });
      const actions = await reportsSysLoadActions(pool, id);
      if (reportsSysAssigneeActedAfterLastSend(actions)) {
        return res.status(400).json({ error: 'invalid_status' });
      }
      actionType = 'creator_edit_resubmit';
    } else if (status === 'draft' || status === 'returned_for_edit') {
      if (userId !== creatorId || assigneeId !== userId) {
        return res.status(403).json({ error: 'forbidden' });
      }
      actionType = status === 'returned_for_edit' ? 'resubmit' : 'submit';
    } else {
      return res.status(400).json({ error: 'invalid_status' });
    }

    const toUser = await pool.query('SELECT id, name, role FROM users WHERE id = $1', [toUserId]);
    if (toUser.rows.length === 0) return res.status(404).json({ error: 'recipient not found' });
    const actor = await pool.query('SELECT name FROM users WHERE id = $1', [userId]);
    const actorName = actor.rows.length ? actor.rows[0].name : '';
    const now = new Date().toISOString();
    const toUserName = toUser.rows[0].name;
    const actionComment = actionType === 'creator_edit_resubmit'
      ? (`${actorName} قام بتعديل التقرير وأعاد إرساله لـ ${toUserName}`
        + (comment ? `\n${comment}` : ''))
      : (comment || null);

    await pool.query(
      `UPDATE reports_sys SET status='pending_review', current_assignee_user_id=$1,
       current_assignee_user_name=$2, updated_at=$3 WHERE id=$4`,
      [toUserId, toUserName, now, id],
    );
    await reportsSysInsertAction(pool, {
      reportId: id,
      actorUserId: userId,
      actorUserName: actorName,
      action: actionType,
      comment: actionComment,
      fromUserId: userId,
      toUserId,
      toUserName,
    });

    const reportName = row.report_name;
    await reportsSysNotifyUser(pool, toUserId, {
      title: actionType === 'creator_edit_resubmit'
        ? 'Reports-SYS — إعادة إرسال بعد تعديل'
        : 'Reports-SYS — تقرير بانتظار مراجعتك',
      body: actionType === 'creator_edit_resubmit'
        ? `${actorName} قام بتعديل التقرير «${reportName}» وأعاد إرساله إليك`
        : `أرسل إليك ${actorName} التقرير «${reportName}» للاطلاع والتوجيه`,
      eventType: `reports_sys_${id}`,
      actorUserId: userId,
      actorUserName: actorName,
      reportName,
    });
    if (
      actionType === 'creator_edit_resubmit'
      && prevAssigneeId != null
      && prevAssigneeId !== toUserId
    ) {
      await reportsSysNotifyUser(pool, prevAssigneeId, {
        title: 'Reports-SYS — سحب تقرير من حوزتك',
        body: `${actorName} عدّل التقرير «${reportName}» وأعاد إرساله إلى ${toUserName}`,
        eventType: `reports_sys_${id}`,
        actorUserId: userId,
        actorUserName: actorName,
        reportName,
      });
    }
    await reportsSysNotifyPrimaryAdmin(pool, {
      title: actionType === 'creator_edit_resubmit'
        ? 'Reports-SYS — تعديل وإعادة إرسال'
        : 'Reports-SYS — إرسال تقرير',
      body: actionType === 'creator_edit_resubmit'
        ? `${actorName} قام بتعديل التقرير «${reportName}» وأعاد إرساله لـ ${toUserName}`
        : `${actorName} أرسل التقرير «${reportName}» إلى ${toUserName}`,
      eventType: `reports_sys_${id}`,
      actorUserId: userId,
      actorUserName: actorName,
      reportName,
    });

    res.json(await reportsSysLoadDetail(pool, id));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.post('/reports-sys/:id/respond', async (req, res) => {
  try {
    const id = parseInt(String(req.params.id || ''), 10);
    const b = req.body || {};
    const userId = parseInt(String(b.userId ?? b.user_id ?? ''), 10);
    const action = String(b.action || '').trim().toLowerCase();
    const toUserId = b.toUserId != null ? parseInt(String(b.toUserId ?? b.to_user_id), 10) : null;
    const comment = b.comment != null ? String(b.comment).trim() : '';
    if (Number.isNaN(id) || Number.isNaN(userId)) return res.status(400).json({ error: 'invalid' });
    if (!['forward', 'return', 'reject', 'archive'].includes(action)) {
      return res.status(400).json({ error: 'invalid_action' });
    }

    const rq = await pool.query('SELECT * FROM reports_sys WHERE id = $1', [id]);
    if (rq.rows.length === 0) return res.status(404).json({ error: 'not found' });
    const row = rq.rows[0];
    const status = String(row.status);
    if (status !== 'pending_review') return res.status(400).json({ error: 'not_pending' });
    const assigneeId = row.current_assignee_user_id != null
      ? parseInt(row.current_assignee_user_id, 10)
      : null;
    if (assigneeId !== userId) return res.status(403).json({ error: 'not_current_holder' });

    const actor = await pool.query('SELECT id, name, role, email FROM users WHERE id = $1', [userId]);
    if (actor.rows.length === 0) return res.status(404).json({ error: 'user not found' });
    const actorName = actor.rows[0].name;
    const creatorId = parseInt(row.created_by_user_id, 10);
    const reportName = row.report_name;
    const now = new Date().toISOString();

    if (action === 'reject') {
      if (!comment) return res.status(400).json({ error: 'reason_required' });
      await pool.query(
        `UPDATE reports_sys SET status='rejected', rejection_reason=$1, rejected_at=$2,
         current_assignee_user_id=$3, current_assignee_user_name=$4, updated_at=$2 WHERE id=$5`,
        [comment, now, creatorId, row.created_by_user_name, id],
      );
      await reportsSysInsertAction(pool, {
        reportId: id,
        actorUserId: userId,
        actorUserName: actorName,
        action: 'reject',
        comment,
        fromUserId: userId,
        toUserId: creatorId,
        toUserName: row.created_by_user_name,
      });
      await reportsSysNotifyUser(pool, creatorId, {
        title: 'Reports-SYS — رُفض التقرير',
        body: `رُفض التقرير «${reportName}». السبب: ${comment}`,
        eventType: `reports_sys_${id}`,
        actorUserId: userId,
        actorUserName: actorName,
        reportName,
      });
      await reportsSysNotifyPrimaryAdmin(pool, {
        title: 'Reports-SYS — رفض تقرير',
        body: `${actorName} رفض التقرير «${reportName}». السبب: ${comment}`,
        eventType: `reports_sys_${id}`,
        actorUserId: userId,
        actorUserName: actorName,
        reportName,
      });
      return res.json(await reportsSysLoadDetail(pool, id));
    }

    if (action === 'return') {
      if (!comment) return res.status(400).json({ error: 'comment_required' });
      await pool.query(
        `UPDATE reports_sys SET status='returned_for_edit', current_assignee_user_id=$1,
         current_assignee_user_name=$2, updated_at=$3 WHERE id=$4`,
        [creatorId, row.created_by_user_name, now, id],
      );
      await reportsSysInsertAction(pool, {
        reportId: id,
        actorUserId: userId,
        actorUserName: actorName,
        action: 'return',
        comment,
        fromUserId: userId,
        toUserId: creatorId,
        toUserName: row.created_by_user_name,
      });
      await reportsSysNotifyUser(pool, creatorId, {
        title: 'Reports-SYS — أُعيد التقرير للتعديل',
        body: `أعاد ${actorName} التقرير «${reportName}» للتعديل. الملاحظة: ${comment}`,
        eventType: `reports_sys_${id}`,
        actorUserId: userId,
        actorUserName: actorName,
        reportName,
      });
      await reportsSysNotifyPrimaryAdmin(pool, {
        title: 'Reports-SYS — إرجاع للتعديل',
        body: `${actorName} أعاد التقرير «${reportName}» إلى المنشئ للتعديل`,
        eventType: `reports_sys_${id}`,
        actorUserId: userId,
        actorUserName: actorName,
        reportName,
      });
      return res.json(await reportsSysLoadDetail(pool, id));
    }

    if (action === 'archive') {
      const canArchive = await reportsSysCanArchive(
        String(actor.rows[0].role || ''),
        String(actor.rows[0].email || ''),
      );
      if (!canArchive) return res.status(403).json({ error: 'forbidden_archive' });
      await pool.query(
        `UPDATE reports_sys SET status='archived', archived_at=$1, current_assignee_user_id=NULL,
         current_assignee_user_name=NULL, updated_at=$1 WHERE id=$2`,
        [now, id],
      );
      await reportsSysInsertAction(pool, {
        reportId: id,
        actorUserId: userId,
        actorUserName: actorName,
        action: 'archive',
        comment: comment || null,
        fromUserId: userId,
      });
      await reportsSysNotifyUser(pool, creatorId, {
        title: 'Reports-SYS — أُرشف التقرير',
        body: `تم قبول وأرشفة التقرير «${reportName}» بواسطة ${actorName}`,
        eventType: `reports_sys_${id}`,
        actorUserId: userId,
        actorUserName: actorName,
        reportName,
      });
      await reportsSysNotifyPrimaryAdmin(pool, {
        title: 'Reports-SYS — أرشفة',
        body: `${actorName} أرشف التقرير «${reportName}»`,
        eventType: `reports_sys_${id}`,
        actorUserId: userId,
        actorUserName: actorName,
        reportName,
      });
      return res.json(await reportsSysLoadDetail(pool, id));
    }

    if (action === 'forward') {
      if (Number.isNaN(toUserId) || toUserId == null) {
        return res.status(400).json({ error: 'to_user_required' });
      }
      if (toUserId === userId) return res.status(400).json({ error: 'cannot_send_to_self' });
      const toUser = await pool.query('SELECT id, name FROM users WHERE id = $1', [toUserId]);
      if (toUser.rows.length === 0) return res.status(404).json({ error: 'recipient not found' });
      await pool.query(
        `UPDATE reports_sys SET current_assignee_user_id=$1, current_assignee_user_name=$2, updated_at=$3 WHERE id=$4`,
        [toUserId, toUser.rows[0].name, now, id],
      );
      await reportsSysInsertAction(pool, {
        reportId: id,
        actorUserId: userId,
        actorUserName: actorName,
        action: 'forward',
        comment: comment || null,
        fromUserId: userId,
        toUserId,
        toUserName: toUser.rows[0].name,
      });
      await reportsSysNotifyUser(pool, toUserId, {
        title: 'Reports-SYS — تقرير موجّه إليك',
        body: `وجّه ${actorName} إليك التقرير «${reportName}» بعد الاطلاع`,
        eventType: `reports_sys_${id}`,
        actorUserId: userId,
        actorUserName: actorName,
        reportName,
      });
      await reportsSysNotifyPrimaryAdmin(pool, {
        title: 'Reports-SYS — توجيه تقرير',
        body: `${actorName} وجّه التقرير «${reportName}» إلى ${toUser.rows[0].name}`,
        eventType: `reports_sys_${id}`,
        actorUserId: userId,
        actorUserName: actorName,
        reportName,
      });
      return res.json(await reportsSysLoadDetail(pool, id));
    }

    return res.status(400).json({ error: 'invalid_action' });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.post('/reports-sys/:id/relaunch', async (req, res) => {
  try {
    const sourceId = parseInt(String(req.params.id || ''), 10);
    const b = req.body || {};
    const userId = parseInt(String(b.userId ?? b.user_id ?? ''), 10);
    const reportName = String(b.reportName ?? b.report_name ?? '').trim();
    if (Number.isNaN(sourceId) || Number.isNaN(userId) || !reportName) {
      return res.status(400).json({ error: 'invalid' });
    }
    const src = await pool.query('SELECT * FROM reports_sys WHERE id = $1', [sourceId]);
    if (src.rows.length === 0) return res.status(404).json({ error: 'not found' });
    const source = src.rows[0];
    if (!['rejected', 'archived'].includes(String(source.status))) {
      return res.status(400).json({ error: 'invalid_source_status' });
    }
    const dup = await pool.query(
      `SELECT id FROM reports_sys WHERE LOWER(TRIM(report_name)) = LOWER(TRIM($1)) LIMIT 1`,
      [reportName],
    );
    if (dup.rows.length > 0) return res.status(409).json({ error: 'name_taken' });
    const actor = await pool.query('SELECT name FROM users WHERE id = $1', [userId]);
    const actorName = actor.rows.length ? actor.rows[0].name : '';
    const now = new Date().toISOString();
    const ins = await pool.query(
      `INSERT INTO reports_sys (
        report_name, report_type, summary, notes, status,
        created_by_user_id, created_by_user_name,
        current_assignee_user_id, current_assignee_user_name,
        source_report_id, project_id, project_name,
        created_at, updated_at
      ) VALUES ($1,$2,$3,$4,'draft',$5,$6,$5,$6,$7,$8,$9,$10,$10) RETURNING id`,
      [
        reportName,
        source.report_type,
        source.summary,
        source.notes,
        userId,
        actorName,
        sourceId,
        source.project_id ?? null,
        source.project_name || '',
        now,
      ],
    );
    const newId = parseInt(ins.rows[0].id, 10);
    const oldAtt = await pool.query(
      `SELECT file_name, mime_type, data_base64, size_bytes, storage_backend, storage_key
       FROM reports_sys_attachments WHERE report_id = $1`,
      [sourceId],
    );
    for (const a of oldAtt.rows) {
      const dataBase64 = await reportsSysLoadAttachmentBase64(a);
      if (!dataBase64) continue;
      await reportsSysInsertAttachment(
        pool,
        newId,
        {
          file_name: a.file_name,
          mime_type: a.mime_type,
          data_base64: dataBase64,
          size_bytes: a.size_bytes,
        },
        now,
      );
    }
    await reportsSysInsertAction(pool, {
      reportId: newId,
      actorUserId: userId,
      actorUserName: actorName,
      action: 'created',
      comment: `إعادة إطلاق من تقرير #${sourceId}`,
    });
    await reportsSysNotifyPrimaryAdmin(pool, {
      title: 'Reports-SYS — إعادة إطلاق تقرير',
      body: `${actorName} أنشأ تقريراً جديداً «${reportName}» من تقرير سابق #${sourceId}`,
      eventType: `reports_sys_${newId}`,
      actorUserId: userId,
      actorUserName: actorName,
      reportName,
    });
    res.status(201).json(await reportsSysLoadDetail(pool, newId));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

async function ensureOperationReportsTable() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS operation_reports (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        user_name TEXT NOT NULL,
        project_id INTEGER REFERENCES projects(id),
        project_name TEXT,
        report_type TEXT NOT NULL,
        details TEXT NOT NULL DEFAULT '',
        images_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      )
    `);
    await pool.query(
      'CREATE INDEX IF NOT EXISTS idx_operation_reports_user_created ON operation_reports(user_id, created_at DESC)',
    ).catch(() => {});
    console.log('ensureOperationReportsTable: ok');
  } catch (e) {
    console.warn('ensureOperationReportsTable:', e.message);
  }
}

const OPERATION_REPORT_MAX_IMAGE_BYTES = 5 * 1024 * 1024;

app.post('/operation-reports', async (req, res) => {
  try {
    const b = req.body || {};
    const userId = parseInt(String(b.userId ?? b.user_id ?? ''), 10);
    const userName = String(b.userName ?? b.user_name ?? '').trim();
    const reportType = String(b.reportType ?? b.report_type ?? '').trim();
    const details = String(b.details ?? '').trim();
    const projectId = b.projectId != null ? parseInt(String(b.projectId), 10) : null;
    const projectName = b.projectName != null ? String(b.projectName).trim() : null;
    const images = Array.isArray(b.images) ? b.images.map((v) => String(v ?? '').trim()) : [];

    if (!Number.isInteger(userId) || !userName || !reportType || !details) {
      return res.status(400).json({ error: 'missing required fields' });
    }
    if (images.length === 0 || images.some((v) => !v.startsWith('data:'))) {
      return res.status(400).json({ error: 'images_required' });
    }
    for (const img of images) {
      if (_estimateBase64PayloadBytes(img) > OPERATION_REPORT_MAX_IMAGE_BYTES) {
        return res.status(400).json({ error: 'image_too_large' });
      }
    }

    const now = new Date().toISOString();
    const storedImages = await storeInlineBlobList({
      keyPrefix: 'operation-reports',
      ownerId: userId,
      items: images,
      fileNamePrefix: 'op-image',
    });
    const ins = await pool.query(
      `INSERT INTO operation_reports (
        user_id, user_name, project_id, project_name, report_type, details, images_json, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [
        userId,
        userName,
        Number.isInteger(projectId) && projectId > 0 ? projectId : null,
        projectName || null,
        reportType,
        details,
        JSON.stringify(storedImages),
        now,
      ],
    );
    const reportId = parseInt(ins.rows[0].id, 10);
    await notifyFileUpload(pool, userId, userName, {
      title: 'مرفقات تقرير عمليات',
      body:
        `قام "${userName}" بإرسال ${reportType} مع ${images.length} صورة — مشروع "${projectName || 'غير محدد'}"\n` +
        `رقم التقرير: ${reportId}`,
      eventType: 'operation_report_attachment',
      projectName: projectName || null,
      attachmentSource: 'operation_report',
      attachmentRecordId: reportId,
      attachmentCount: images.length,
    });
    res.json(reportId);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});


app.post('/executed-plans', async (req, res) => {
  try {
    const b = req.body || {};
    const status = String(b.status || '').trim();
    if (!['confirmed', 'confirmed_edited', 'postponed'].includes(status)) {
      return res.status(400).json({ error: 'invalid status' });
    }
    const userId = parseInt(b.userId, 10);
    if (Number.isNaN(userId)) return res.status(400).json({ error: 'invalid userId' });
    const userName = String(b.userName || '').trim();
    if (!userName) return res.status(400).json({ error: 'userName required' });
    const planDate = String(b.planDate || '').trim();
    if (!planDate) return res.status(400).json({ error: 'planDate required' });
    const planJson = JSON.stringify(b.plan || {});
    const sourcePlanId = b.sourcePlanId != null ? parseInt(b.sourcePlanId, 10) : null;
    const projectId = b.projectId != null ? parseInt(b.projectId, 10) : null;
    const projectName = b.projectName != null ? String(b.projectName) : null;
    const modificationSummary = b.modificationSummary != null ? String(b.modificationSummary) : null;
    let postponeReasonKey = b.postponeReasonKey != null ? String(b.postponeReasonKey).trim() : null;
    let postponeReasonLabel = b.postponeReasonLabel != null ? String(b.postponeReasonLabel).trim() : null;
    let postponeCustomReason = b.postponeCustomReason != null ? String(b.postponeCustomReason).trim() : null;
    let postponeNotes = b.postponeNotes != null ? String(b.postponeNotes).trim() : null;
    let postponeReopenDate = b.postponeReopenDate != null ? String(b.postponeReopenDate).trim() : null;
    let engineerFineTarget =
      b.engineerFineTarget != null ? String(b.engineerFineTarget).trim().toLowerCase() : null;
    if (b.engineer_fine_target != null && engineerFineTarget == null) {
      engineerFineTarget = String(b.engineer_fine_target).trim().toLowerCase();
    }
    const allowedFine = new Set(['owner', 'contractor', 'none']);
    if (status === 'postponed') {
      if (!postponeReasonKey) {
        return res.status(400).json({ error: 'postponeReasonKey required for postponed status' });
      }
      if (!postponeReopenDate) {
        return res.status(400).json({ error: 'postponeReopenDate required for postponed status' });
      }
      if (!engineerFineTarget || !allowedFine.has(engineerFineTarget)) {
        return res.status(400).json({ error: 'engineerFineTarget required (owner|contractor|none)' });
      }
      if (postponeReasonKey === 'other' && (!postponeCustomReason || postponeCustomReason.trim() === '')) {
        return res.status(400).json({ error: 'custom reason required when postponeReasonKey is other' });
      }
      if (postponeReasonKey === 'other' && postponeCustomReason) {
        const normalized = postponeCustomReason.trim();
        const customKey = `custom:${normalized.toLowerCase()}`;
        await pool.query(
          `INSERT INTO postpone_reasons (reason_key, label, requires_custom, is_system, created_at)
           VALUES ($1,$2,FALSE,FALSE,$3)
           ON CONFLICT (reason_key) DO NOTHING`,
          [customKey, normalized, new Date().toISOString()]
        );
      }
    } else {
      postponeReasonKey = null;
      postponeReasonLabel = null;
      postponeCustomReason = null;
      postponeNotes = null;
      postponeReopenDate = null;
      engineerFineTarget = null;
    }
    const createdAt = new Date().toISOString();
    const r = await pool.query(
      `INSERT INTO executed_plans
      (source_plan_id, user_id, user_name, project_id, project_name, plan_date, status, modification_summary, postpone_reason_key, postpone_reason_label, postpone_custom_reason, postpone_notes, postpone_reopen_date, engineer_fine_target, plan_json, created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
      RETURNING id`,
      [
        Number.isNaN(sourcePlanId) ? null : sourcePlanId,
        userId,
        userName,
        Number.isNaN(projectId) ? null : projectId,
        projectName,
        planDate,
        status,
        modificationSummary,
        postponeReasonKey,
        postponeReasonLabel,
        postponeCustomReason,
        postponeNotes,
        postponeReopenDate,
        engineerFineTarget,
        planJson,
        createdAt,
      ]
    );
    if (status === 'postponed') {
      const displayProject = String(projectName || '').trim() || 'غير محدد';
      const reasonText =
        (postponeCustomReason && postponeCustomReason.trim()) ||
        (postponeReasonLabel && postponeReasonLabel.trim()) ||
        postponeReasonKey ||
        'غير محدد';
      const reopenDay = postponeReopenDate ? String(postponeReopenDate).slice(0, 10) : '';
      const fineSuggestion =
        engineerFineTarget === 'owner'
          ? 'المالك'
          : engineerFineTarget === 'contractor'
            ? 'المقاول'
            : 'لا تستدعي غرامة';
      const notesLine =
        postponeNotes && postponeNotes.trim() !== ''
          ? `\nملاحظات المهندس: ${postponeNotes.trim()}`
          : '';
      const execId = parseInt(r.rows[0].id, 10);
      const body =
        `المشروع: ${displayProject}\n` +
        `المهندس: ${userName}\n` +
        `تاريخ الخطة: ${String(planDate).slice(0, 10)}\n` +
        `سبب التأجيل: ${reasonText}\n` +
        `تاريخ إعادة فتح الخطة: ${reopenDay}${notesLine}\n` +
        `اقتراح توقيع غرامة (من المهندس): ${fineSuggestion}\n` +
        `رقم المرجع: ${execId}`;
      await withdrawalInsertNotificationsForRoles(pool, ['site_engineer_manager', 'projects_manager'], {
        title: 'تأجيل خطة عمل اليوم — يتطلب قرار الغرامة',
        body,
        eventType: 'work_plan_postponed',
        actorUserId: userId,
        actorUserName: userName,
        projectName: projectName,
      });
      await notifyAppAdminsIfSiteEngineer(pool, userId, {
        title: 'تأجيل خطة عمل اليوم',
        body,
        eventType: 'work_plan_postponed',
        actorUserId: userId,
        actorUserName: userName,
        projectName: projectName,
      });
    } else if (status === 'confirmed') {
      const displayProject = String(projectName || '').trim() || 'غير محدد';
      await notifyAppAdminsIfSiteEngineer(pool, userId, {
        title: 'تأكيد تنفيذ خطة اليوم',
        body:
          `قام "${userName}" بتأكيد تنفيذ خطة اليوم — مشروع "${displayProject}"\n` +
          `تاريخ الخطة: ${formatDateYmd(planDate)}`,
        eventType: 'work_plan_confirmed',
        actorUserId: userId,
        actorUserName: userName,
        projectName: projectName,
      });
    } else if (status === 'confirmed_edited') {
      const displayProject = String(projectName || '').trim() || 'غير محدد';
      const modLine =
        modificationSummary && String(modificationSummary).trim() !== ''
          ? `\nملخص التعديل: ${String(modificationSummary).trim()}`
          : '';
      await notifyAppAdminsIfSiteEngineer(pool, userId, {
        title: 'تعديل وتنفيذ خطة اليوم',
        body:
          `قام "${userName}" بتعديل خطة اليوم وتنفيذها — مشروع "${displayProject}"\n` +
          `تاريخ الخطة: ${formatDateYmd(planDate)}${modLine}`,
        eventType: 'work_plan_confirmed_edited',
        actorUserId: userId,
        actorUserName: userName,
        projectName: projectName,
      });
    }
    res.json(parseInt(r.rows[0].id));
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/executed-plans/pending-sem-fine-actions', async (req, res) => {
  try {
    const userId = callerUserId(req, req.query.userId);
    if (Number.isNaN(userId)) return res.status(400).json({ error: 'userId required' });
    const u = await pool.query('SELECT role FROM users WHERE id = $1', [userId]);
    if (u.rows.length === 0 || !isSemLikeRole(String(u.rows[0].role))) {
      return res.json([]);
    }
    const r = await pool.query(
      `SELECT id, user_id, user_name, project_id, project_name, plan_date, status,
              postpone_reason_key, postpone_reason_label, postpone_custom_reason, postpone_notes, postpone_reopen_date,
              engineer_fine_target, created_at
       FROM executed_plans
       WHERE status = 'postponed' AND sem_resolved_at IS NULL
       ORDER BY created_at DESC, id DESC`
    );
    res.json(
      r.rows.map((row) => ({
        id: parseInt(row.id, 10),
        user_id: parseInt(row.user_id, 10),
        user_name: row.user_name,
        project_id: row.project_id != null ? parseInt(row.project_id, 10) : null,
        project_name: row.project_name,
        plan_date: row.plan_date,
        postpone_reason_key: row.postpone_reason_key,
        postpone_reason_label: row.postpone_reason_label,
        postpone_custom_reason: row.postpone_custom_reason,
        postpone_notes: row.postpone_notes,
        postpone_reopen_date: row.postpone_reopen_date,
        engineer_fine_target: row.engineer_fine_target,
        created_at: row.created_at,
      }))
    );
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

async function assertPostponeFinesReportAccess(actorUserId) {
  const r = await pool.query(
    `SELECT role, lower(trim(email::text)) AS email FROM users WHERE id = $1`,
    [actorUserId]
  );
  if (!r.rows.length) return false;
  const role = String(r.rows[0].role || '');
  const email = String(r.rows[0].email || '');
  if (role === 'operation_manager') return true;
  if (role === 'app_admin' && email === PRIMARY_APP_ADMIN_EMAIL) return true;
  return false;
}

function contractorIdsFromExecutedPlanJson(planJsonStr) {
  try {
    const j = JSON.parse(planJsonStr || '{}');
    const lines = Array.isArray(j.lines) ? j.lines : [];
    const ids = new Set();
    for (const line of lines) {
      const cid = line.contractorId ?? line.contractor_id;
      if (cid == null || cid === '') continue;
      const n = parseInt(String(cid), 10);
      if (!Number.isNaN(n)) ids.add(n);
    }
    return [...ids];
  } catch (_) {
    return [];
  }
}

app.get('/executed-plans/postpone-fines-report', async (req, res) => {
  try {
    const actorUserId = parseInt(String(req.query.actorUserId || ''), 10);
    if (Number.isNaN(actorUserId)) return res.status(400).json({ error: 'actorUserId required' });
    const allowed = await assertPostponeFinesReportAccess(actorUserId);
    if (!allowed) return res.status(403).json({ error: 'forbidden' });

    const dateFrom = String(req.query.dateFrom || '').trim().slice(0, 10);
    const dateTo = String(req.query.dateTo || '').trim().slice(0, 10);
    if (!dateFrom || !dateTo || dateFrom.length < 10 || dateTo.length < 10) {
      return res.status(400).json({ error: 'dateFrom and dateTo required (YYYY-MM-DD)' });
    }

    let engineerUserId = null;
    if (req.query.engineerUserId != null && String(req.query.engineerUserId).trim() !== '') {
      engineerUserId = parseInt(String(req.query.engineerUserId), 10);
      if (Number.isNaN(engineerUserId)) return res.status(400).json({ error: 'invalid engineerUserId' });
    }
    let projectId = null;
    if (req.query.projectId != null && String(req.query.projectId).trim() !== '') {
      projectId = parseInt(String(req.query.projectId), 10);
      if (Number.isNaN(projectId)) return res.status(400).json({ error: 'invalid projectId' });
    }
    let contractorFilter = null;
    if (req.query.contractorId != null && String(req.query.contractorId).trim() !== '') {
      contractorFilter = parseInt(String(req.query.contractorId), 10);
      if (Number.isNaN(contractorFilter)) return res.status(400).json({ error: 'invalid contractorId' });
    }
    let reasonKey = null;
    if (req.query.reasonKey != null && String(req.query.reasonKey).trim() !== '') {
      reasonKey = String(req.query.reasonKey).trim();
    }

    const params = [dateFrom, dateTo];
    let sql = `
      SELECT ep.id, ep.user_id, ep.user_name, ep.project_id, ep.project_name, ep.plan_date,
        ep.postpone_reason_key, ep.postpone_reason_label, ep.postpone_custom_reason, ep.postpone_notes, ep.postpone_reopen_date,
        ep.engineer_fine_target, ep.sem_fine_target, ep.sem_fine_amount, ep.sem_no_fine_reason, ep.sem_resolved_at,
        ep.plan_json
      FROM executed_plans ep
      WHERE ep.status = 'postponed'
        AND left(trim(ep.plan_date), 10) >= $1
        AND left(trim(ep.plan_date), 10) <= $2
    `;
    let i = 3;
    if (engineerUserId != null) {
      sql += ` AND ep.user_id = $${i}`;
      params.push(engineerUserId);
      i++;
    }
    if (projectId != null) {
      sql += ` AND ep.project_id = $${i}`;
      params.push(projectId);
      i++;
    }
    if (reasonKey != null) {
      sql += ` AND ep.postpone_reason_key = $${i}`;
      params.push(reasonKey);
      i++;
    }
    sql += ' ORDER BY left(trim(ep.plan_date), 10) DESC, ep.id DESC';

    const er = await pool.query(sql, params);
    const contractorsRes = await pool.query('SELECT id, name FROM contractors');
    const contractorById = new Map(
      contractorsRes.rows.map((row) => [parseInt(row.id, 10), String(row.name || '').trim()])
    );

    const out = [];
    for (const row of er.rows) {
      const lineCids = contractorIdsFromExecutedPlanJson(row.plan_json);
      if (contractorFilter != null && !lineCids.includes(contractorFilter)) continue;

      const contractorNames = lineCids.map((id) => contractorById.get(id) || `#${id}`);
      const contractorDisplay =
        contractorNames.length === 0 ? '—' : [...new Set(contractorNames)].join('، ');

      out.push({
        id: parseInt(row.id, 10),
        user_id: parseInt(row.user_id, 10),
        user_name: row.user_name,
        project_id: row.project_id != null ? parseInt(row.project_id, 10) : null,
        project_name: row.project_name,
        plan_date: row.plan_date,
        postpone_reason_key: row.postpone_reason_key,
        postpone_reason_label: row.postpone_reason_label,
        postpone_custom_reason: row.postpone_custom_reason,
        postpone_notes: row.postpone_notes,
        postpone_reopen_date: row.postpone_reopen_date,
        engineer_fine_target: row.engineer_fine_target,
        sem_fine_target: row.sem_fine_target,
        sem_fine_amount: row.sem_fine_amount,
        sem_no_fine_reason: row.sem_no_fine_reason,
        sem_resolved_at: row.sem_resolved_at,
        contractors_in_plan_label: contractorDisplay,
      });
    }
    res.json(out);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.post('/executed-plans/:id/sem-fine-resolution', async (req, res) => {
  try {
    const id = parseInt(String(req.params.id || ''), 10);
    const managerUserId = parseInt(String(req.body?.managerUserId ?? req.body?.manager_user_id ?? ''), 10);
    const fineTargetRaw = String(req.body?.fineTarget ?? req.body?.fine_target ?? '').trim().toLowerCase();
    const fineAmount = req.body?.fineAmount != null ? String(req.body.fineAmount).trim() : '';
    const noFineReason = req.body?.noFineReason != null ? String(req.body.noFineReason).trim() : '';
    if (Number.isNaN(id) || Number.isNaN(managerUserId)) {
      return res.status(400).json({ error: 'invalid id or managerUserId' });
    }
    const actor = await pool.query('SELECT id, role, name FROM users WHERE id = $1', [managerUserId]);
    if (actor.rows.length === 0 || !isSemLikeRole(String(actor.rows[0].role))) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const semName = String(actor.rows[0].name || '').trim() || 'مدير المشروعات';
    const allowed = new Set(['owner', 'contractor', 'none']);
    if (!allowed.has(fineTargetRaw)) {
      return res.status(400).json({ error: 'fineTarget must be owner|contractor|none' });
    }
    if (fineTargetRaw === 'none') {
      if (!noFineReason) return res.status(400).json({ error: 'noFineReason required when fineTarget is none' });
    } else if (!fineAmount) {
      return res.status(400).json({ error: 'fineAmount required when fineTarget is owner or contractor' });
    }
    const ep = await pool.query(
      `SELECT id, user_id, user_name, project_name, plan_date, status,
              postpone_reason_key, postpone_reason_label, postpone_custom_reason, postpone_notes, postpone_reopen_date,
              engineer_fine_target
       FROM executed_plans WHERE id = $1`,
      [id]
    );
    if (ep.rows.length === 0) return res.status(404).json({ error: 'not found' });
    const row = ep.rows[0];
    if (String(row.status) !== 'postponed') return res.status(400).json({ error: 'not_postponed' });
    const chk = await pool.query('SELECT sem_resolved_at FROM executed_plans WHERE id = $1', [id]);
    if (chk.rows.length && chk.rows[0].sem_resolved_at != null) {
      return res.status(400).json({ error: 'already_resolved' });
    }
    const now = new Date().toISOString();
    await pool.query(
      `UPDATE executed_plans SET
        sem_fine_target = $1,
        sem_fine_amount = $2,
        sem_no_fine_reason = $3,
        sem_resolved_at = $4,
        sem_resolved_by_user_id = $5
       WHERE id = $6`,
      [
        fineTargetRaw,
        fineTargetRaw === 'none' ? null : fineAmount,
        fineTargetRaw === 'none' ? noFineReason : null,
        now,
        managerUserId,
        id,
      ]
    );
    const engName = String(row.user_name || '').trim();
    const postponeReason =
      (row.postpone_custom_reason && String(row.postpone_custom_reason).trim()) ||
      (row.postpone_reason_label && String(row.postpone_reason_label).trim()) ||
      String(row.postpone_reason_key || '').trim() ||
      'غير محدد';
    const proj = String(row.project_name || '').trim() || 'غير محدد';
    let omBody = '';
    if (fineTargetRaw === 'none') {
      omBody =
        `قام "${engName}" بتأجيل العمل في مشروع "${proj}" لسبب "${postponeReason}". ` +
        `قام "${semName}" بعدم استدعاء غرامة للسبب: "${noFineReason}".`;
    } else {
      const onWhom = fineTargetRaw === 'owner' ? 'المالك' : 'المقاول';
      omBody =
        `قام "${engName}" بتأجيل العمل في مشروع "${proj}" لسبب "${postponeReason}". ` +
        `قام "${semName}" بتوقيع غرامة على "${onWhom}" بقيمة = "${fineAmount}".`;
    }
    await withdrawalInsertNotificationsForRoles(pool, ['operation_manager'], {
      title: 'تقرير تأجيل خطة عمل وقرار الغرامة',
      body: omBody,
      eventType: 'work_plan_postpone_sem_resolved',
      actorUserId: managerUserId,
      actorUserName: semName,
      projectName: row.project_name,
    });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/executed-plans/latest', async (req, res) => {
  try {
    const sourcePlanId = parseInt(String(req.query.sourcePlanId || ''), 10);
    const userId = parseInt(String(req.query.userId || ''), 10);
    if (Number.isNaN(sourcePlanId) || Number.isNaN(userId)) {
      return res.status(400).json({ error: 'sourcePlanId and userId are required' });
    }
    const r = await pool.query(
      `SELECT id, source_plan_id, user_id, plan_date, status, modification_summary, postpone_reason_key, postpone_reason_label, postpone_custom_reason, postpone_notes, postpone_reopen_date, engineer_fine_target, created_at
       FROM executed_plans
       WHERE source_plan_id = $1 AND user_id = $2
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [sourcePlanId, userId]
    );
    if (r.rows.length === 0) return res.json(null);
    const row = r.rows[0];
    res.json({
      id: parseInt(row.id),
      source_plan_id: parseInt(row.source_plan_id),
      user_id: parseInt(row.user_id),
      plan_date: row.plan_date,
      status: row.status,
      modification_summary: row.modification_summary,
      postpone_reason_key: row.postpone_reason_key,
      postpone_reason_label: row.postpone_reason_label,
      postpone_custom_reason: row.postpone_custom_reason,
      postpone_notes: row.postpone_notes,
      postpone_reopen_date: row.postpone_reopen_date,
      engineer_fine_target: row.engineer_fine_target,
      created_at: row.created_at,
    });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/executed-plans/postponed-reopens', async (req, res) => {
  try {
    const userId = parseInt(String(req.query.userId || ''), 10);
    const reopenDateRaw = String(req.query.reopenDate || '').trim();
    if (Number.isNaN(userId) || !reopenDateRaw) {
      return res.status(400).json({ error: 'userId and reopenDate are required' });
    }
    const reopenDate = reopenDateRaw.slice(0, 10);
    const r = await pool.query(
      `
      WITH latest_per_source AS (
        SELECT DISTINCT ON (source_plan_id)
          id, source_plan_id, user_id, plan_date, status,
          postpone_reason_key, postpone_reason_label, postpone_custom_reason, postpone_notes, postpone_reopen_date, plan_json, created_at
        FROM executed_plans
        WHERE user_id = $1 AND source_plan_id IS NOT NULL
        ORDER BY source_plan_id, created_at DESC, id DESC
      )
      SELECT *
      FROM latest_per_source
      WHERE status = 'postponed'
        AND postpone_reopen_date IS NOT NULL
        AND substring(postpone_reopen_date from 1 for 10) = $2
      ORDER BY created_at DESC, id DESC
      `,
      [userId, reopenDate]
    );
    res.json(
      r.rows.map((row) => {
        let plan = {};
        try {
          plan = row.plan_json ? JSON.parse(row.plan_json) : {};
        } catch (_) {}
        return {
          id: parseInt(row.id),
          source_plan_id: parseInt(row.source_plan_id),
          user_id: parseInt(row.user_id),
          plan_date: row.plan_date,
          status: row.status,
          postpone_reason_key: row.postpone_reason_key,
          postpone_reason_label: row.postpone_reason_label,
          postpone_custom_reason: row.postpone_custom_reason,
          postpone_notes: row.postpone_notes,
          postpone_reopen_date: row.postpone_reopen_date,
          plan,
          created_at: row.created_at,
        };
      })
    );
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/executed-plans/daily-summary', async (req, res) => {
  try {
    const requesterEmail = String(req.query.requesterEmail || '').trim().toLowerCase();
    if (requesterEmail !== PRIMARY_APP_ADMIN_EMAIL) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const dateStr = String(req.query.date || '').trim();
    const baseDate = dateStr ? new Date(dateStr) : new Date();
    if (Number.isNaN(baseDate.getTime())) return res.status(400).json({ error: 'invalid date' });
    const dayStart = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate()).toISOString();
    const dayEnd = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), 23, 59, 59, 999).toISOString();

    const r = await pool.query(
      `
      SELECT
        COUNT(DISTINCT CASE WHEN status = 'confirmed' THEN COALESCE(CAST(project_id AS TEXT), project_name, CONCAT('unknown-', id)) END) AS confirmed_projects,
        COUNT(DISTINCT CASE WHEN status = 'confirmed_edited' THEN COALESCE(CAST(project_id AS TEXT), project_name, CONCAT('unknown-', id)) END) AS confirmed_edited_projects,
        COUNT(DISTINCT CASE WHEN status = 'postponed' THEN COALESCE(CAST(project_id AS TEXT), project_name, CONCAT('unknown-', id)) END) AS postponed_projects,
        COUNT(DISTINCT COALESCE(CAST(project_id AS TEXT), project_name, CONCAT('unknown-', id))) AS total_projects
      FROM executed_plans
      WHERE created_at >= $1 AND created_at <= $2
      `,
      [dayStart, dayEnd]
    );
    const row = r.rows[0] || {};
    res.json({
      date: dayStart,
      confirmed_projects: parseInt(row.confirmed_projects || '0', 10),
      confirmed_edited_projects: parseInt(row.confirmed_edited_projects || '0', 10),
      postponed_projects: parseInt(row.postponed_projects || '0', 10),
      total_projects: parseInt(row.total_projects || '0', 10),
    });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// تقرير المقاول من خطط اليوم المنفذة فقط:
// المصدر الوحيد: executed_plans (confirmed / confirmed_edited) مع تجاهل postponed.
app.get('/executed-plans/contractor-report', async (req, res) => {
  try {
    const contractorName = String(req.query.contractorName || '').trim();
    const dateFromRaw = String(req.query.dateFrom || '').trim();
    const dateToRaw = String(req.query.dateTo || '').trim();
    if (!contractorName) return res.status(400).json({ error: 'contractorName required' });
    if (!dateFromRaw || !dateToRaw) return res.status(400).json({ error: 'dateFrom and dateTo required' });

    const fromDay = dateFromRaw.slice(0, 10);
    const toDay = dateToRaw.slice(0, 10);
    const isAll = contractorName === 'الجميع';

    let contractorId = null;
    const contractorsMap = new Map();
    if (isAll) {
      const allC = await pool.query('SELECT id, name FROM contractors');
      for (const row of allC.rows) {
        contractorsMap.set(parseInt(row.id, 10), String(row.name || '').trim());
      }
    } else {
      const c = await pool.query('SELECT id FROM contractors WHERE name = $1 LIMIT 1', [contractorName]);
      if (c.rows.length === 0) return res.json([]);
      contractorId = parseInt(c.rows[0].id, 10);
    }

    const rows = await pool.query(
      `SELECT id, user_id, user_name, project_id, project_name, plan_date, status, plan_json
       FROM executed_plans
       WHERE status IN ('confirmed', 'confirmed_edited')
         AND substring(plan_date from 1 for 10) >= $1
         AND substring(plan_date from 1 for 10) <= $2
       ORDER BY plan_date DESC, id DESC`,
      [fromDay, toDay]
    );

    const out = [];
    const locationsCache = new Map();
    async function getLocationsMap(projectId) {
      if (projectId == null || Number.isNaN(projectId)) return new Map();
      if (locationsCache.has(projectId)) return locationsCache.get(projectId);
      const lr = await pool.query(
        'SELECT id, parent_id, name FROM project_locations WHERE project_id = $1',
        [projectId]
      );
      const map = new Map();
      for (const l of lr.rows) {
        map.set(parseInt(l.id, 10), {
          id: parseInt(l.id, 10),
          parentId: l.parent_id != null ? parseInt(l.parent_id, 10) : null,
          name: String(l.name || '').trim(),
        });
      }
      locationsCache.set(projectId, map);
      return map;
    }

    function formatLocation(projectLocations, locationId) {
      if (locationId == null || Number.isNaN(locationId)) return '—';
      const node = projectLocations.get(locationId);
      if (!node || !node.name) return '—';
      if (node.parentId == null) return node.name;
      const parent = projectLocations.get(node.parentId);
      if (!parent || !parent.name) return node.name;
      return `${parent.name} (${node.name})`;
    }

    for (const row of rows.rows) {
      let plan = null;
      try {
        plan = row.plan_json ? JSON.parse(row.plan_json) : null;
      } catch (_) {
        plan = null;
      }
      const lines = Array.isArray(plan?.lines) ? plan.lines : [];
      const byLocation = new Map();
      for (const line of lines) {
        const cidRaw = line?.contractorId ?? line?.contractor_id;
        const cid = cidRaw != null ? parseInt(cidRaw, 10) : null;
        if (cid == null || Number.isNaN(cid)) continue;
        if (isAll) {
          if (!contractorsMap.has(cid)) continue;
        } else if (cid !== contractorId) {
          continue;
        }
        const locationId = line?.locationId != null ? parseInt(line.locationId, 10) : null;
        const locKey = Number.isNaN(locationId) || locationId == null ? 'none' : String(locationId);
        const key = isAll ? `${cid}:${locKey}` : locKey;
        const craftsman = parseInt(String(line.contractorWorkersCount ?? 0), 10);
        const assistant = parseInt(String(line.selfWorkersCount ?? 0), 10);
        let workers = parseInt(String(line.workersCount ?? 0), 10);
        const craftsmanSafe = Number.isNaN(craftsman) ? 0 : craftsman;
        const assistantSafe = Number.isNaN(assistant) ? 0 : assistant;
        if (Number.isNaN(workers) || workers <= 0) {
          workers = craftsmanSafe + assistantSafe;
        }
        const prev = byLocation.get(key) || {
          contractorId: cid,
          locationId: locKey === 'none' ? null : parseInt(locKey, 10),
          craftsmanCount: 0,
          assistantCount: 0,
          workersCount: 0,
        };
        prev.craftsmanCount += craftsmanSafe;
        prev.assistantCount += assistantSafe;
        prev.workersCount += Number.isNaN(workers) ? 0 : workers;
        byLocation.set(key, prev);
      }
      if (byLocation.size === 0) continue;
      const projectId = row.project_id != null ? parseInt(row.project_id, 10) : null;
      const projectLocations = await getLocationsMap(projectId);
      for (const g of byLocation.values()) {
        if (g.workersCount <= 0 && g.craftsmanCount <= 0 && g.assistantCount <= 0) {
          continue;
        }
        out.push({
          executed_plan_id: parseInt(row.id, 10),
          project_id: projectId,
          project_name: row.project_name ?? (plan?.projectName ?? null),
          user_id: parseInt(row.user_id, 10),
          user_name: row.user_name,
          contractor_name: isAll ? (contractorsMap.get(g.contractorId) || '—') : contractorName,
          plan_date: row.plan_date,
          status: row.status,
          work_place: formatLocation(projectLocations, g.locationId),
          craftsman_count: g.craftsmanCount,
          assistant_count: g.assistantCount,
          workers_count: g.workersCount,
        });
      }
    }
    res.json(out);
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/postpone-reasons', async (req, res) => {
  try {
    const systemOrder = [
      'site_not_ready',
      'weather',
      'contractor_absent',
      'other',
    ];
    const r = await pool.query(
      `SELECT reason_key, label, requires_custom, is_system
       FROM postpone_reasons
       WHERE is_system = TRUE AND reason_key = ANY($1::text[])`,
      [systemOrder]
    );
    const byKey = new Map(
      r.rows.map((row) => [String(row.reason_key), row]),
    );
    res.json(
      systemOrder
        .map((key) => byKey.get(key))
        .filter(Boolean)
        .map((row) => ({
          reason_key: row.reason_key,
          label: row.label,
          requires_custom: row.requires_custom === true,
          is_system: row.is_system === true,
        }))
    );
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/app-release/latest', async (req, res) => {
  try {
    const userId = callerUserId(req, req.query.userId);
    const r = await pool.query(
      `SELECT id, version_label, version_code, file_name, size_bytes, uploaded_by_email, created_at
       FROM app_releases
       ORDER BY version_code DESC, id DESC
       LIMIT 1`,
    );
    if (r.rows.length === 0) {
      return res.json({ hasRelease: false, hasUpdate: false });
    }
    const row = r.rows[0];
    const releaseId = parseInt(row.id, 10);
    let hasUpdate = true;
    if (Number.isInteger(userId)) {
      const dl = await pool.query(
        'SELECT 1 FROM app_release_downloads WHERE user_id = $1 AND release_id = $2 LIMIT 1',
        [userId, releaseId],
      );
      hasUpdate = dl.rows.length === 0;
    }
    res.json({
      hasRelease: true,
      hasUpdate,
      releaseId,
      versionLabel: row.version_label,
      versionCode: parseInt(row.version_code, 10),
      fileName: row.file_name,
      sizeBytes: parseInt(row.size_bytes, 10),
      uploadedByEmail: row.uploaded_by_email,
      createdAt: row.created_at,
    });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/app-release/download-info', async (req, res) => {
  try {
    const userId = callerUserId(req, req.query.userId);
    const row = await fetchLatestAppReleaseMeta();
    if (!row) {
      return res.json({ hasRelease: false });
    }
    const releaseId = parseInt(row.id, 10);
    const sizeBytes = parseInt(row.size_bytes, 10);
    const totalChunks = Math.max(1, Math.ceil(sizeBytes / APP_RELEASE_CHUNK_BYTES));
    let hasUpdate = true;
    if (Number.isInteger(userId)) {
      const dl = await pool.query(
        'SELECT 1 FROM app_release_downloads WHERE user_id = $1 AND release_id = $2 LIMIT 1',
        [userId, releaseId],
      );
      hasUpdate = dl.rows.length === 0;
    }
    res.json({
      hasRelease: true,
      hasUpdate,
      releaseId,
      versionLabel: row.version_label,
      fileName: row.file_name,
      sizeBytes,
      chunkSize: APP_RELEASE_CHUNK_BYTES,
      totalChunks,
    });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/app-release/download-chunk', async (req, res) => {
  try {
    const userId = callerUserId(req, req.query.userId);
    if (!Number.isInteger(userId)) {
      return res.status(400).json({ error: 'userId is required' });
    }
    const chunkIndex = parseInt(String(req.query.chunkIndex ?? ''), 10);
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0) {
      return res.status(400).json({ error: 'chunkIndex is required' });
    }
    const row = await fetchLatestAppReleaseMeta();
    if (!row) {
      return res.status(404).json({ error: 'No release available' });
    }
    const releaseId = parseInt(row.id, 10);
    const sizeBytes = parseInt(row.size_bytes, 10);
    const totalChunks = Math.max(1, Math.ceil(sizeBytes / APP_RELEASE_CHUNK_BYTES));
    if (chunkIndex >= totalChunks) {
      return res.status(400).json({ error: 'chunkIndex out of range' });
    }
    const byteOffset = chunkIndex * APP_RELEASE_CHUNK_BYTES;
    const chunkByteSize = Math.min(APP_RELEASE_CHUNK_BYTES, sizeBytes - byteOffset);
    const pgOffset = byteOffset + 1;
    const chunkR = await pool.query(
      `SELECT encode(
         substring(decode(file_data, 'base64') FROM $1 FOR $2),
         'base64'
       ) AS chunk_data
       FROM app_releases
       WHERE id = $3`,
      [pgOffset, chunkByteSize, releaseId],
    );
    const chunkData = String(chunkR.rows[0]?.chunk_data ?? '').replace(/\s/g, '');
    const isLast = chunkIndex === totalChunks - 1;
    if (isLast) {
      const now = new Date().toISOString();
      await pool.query(
        `INSERT INTO app_release_downloads (user_id, release_id, downloaded_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id, release_id) DO UPDATE SET downloaded_at = EXCLUDED.downloaded_at`,
        [userId, releaseId, now],
      );
    }
    res.json({
      releaseId,
      chunkIndex,
      totalChunks,
      chunkByteSize,
      isLast,
      chunkData,
    });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.get('/app-release/download', async (req, res) => {
  try {
    const userId = callerUserId(req, req.query.userId);
    if (!Number.isInteger(userId)) {
      return res.status(400).json({ error: 'userId is required' });
    }
    const row = await fetchLatestAppReleaseMeta();
    if (!row) {
      return res.status(404).json({ error: 'No release available' });
    }
    const sizeBytes = parseInt(row.size_bytes, 10);
    if (sizeBytes > APP_RELEASE_CHUNK_BYTES) {
      return res.status(400).json({
        error: 'Release too large for single download; use /app-release/download-chunk',
        chunkSize: APP_RELEASE_CHUNK_BYTES,
        useChunked: true,
      });
    }
    const r = await pool.query(
      `SELECT id, version_label, file_name, file_data, size_bytes
       FROM app_releases
       WHERE id = $1
       LIMIT 1`,
      [parseInt(row.id, 10)],
    );
    if (r.rows.length === 0) {
      return res.status(404).json({ error: 'No release available' });
    }
    const full = r.rows[0];
    const releaseId = parseInt(full.id, 10);
    const now = new Date().toISOString();
    await pool.query(
      `INSERT INTO app_release_downloads (user_id, release_id, downloaded_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, release_id) DO UPDATE SET downloaded_at = EXCLUDED.downloaded_at`,
      [userId, releaseId, now],
    );
    res.json({
      releaseId,
      versionLabel: full.version_label,
      fileName: full.file_name,
      sizeBytes: parseInt(full.size_bytes, 10),
      fileData: full.file_data,
    });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

app.post('/app-release/upload', async (req, res) => {
  try {
    const b = req.body || {};
    const requesterEmail = String(b.requesterEmail ?? b.requester_email ?? '')
      .trim()
      .toLowerCase();
    if (requesterEmail !== PRIMARY_APP_ADMIN_EMAIL) {
      return res.status(403).json({ error: 'غير مصرح برفع نسخ التطبيق' });
    }
    const versionLabel = String(b.versionLabel ?? b.version_label ?? '').trim();
    if (!versionLabel) {
      return res.status(400).json({ error: 'versionLabel is required (مثل V.10)' });
    }
    const versionCode = parseAppVersionCode(versionLabel);
    if (versionCode <= 0) {
      return res.status(400).json({ error: 'صيغة الإصدار غير صالحة (مثل V.10)' });
    }
    const fileName = String(b.fileName ?? b.file_name ?? '').trim();
    let fileData = String(b.fileData ?? b.file_data ?? '').trim();
    if (!fileName.toLowerCase().endsWith('.apk')) {
      return res.status(400).json({ error: 'يجب رفع ملف APK فقط' });
    }
    if (!fileData) {
      return res.status(400).json({ error: 'fileData is required' });
    }
    if (fileData.startsWith('data:')) {
      const comma = fileData.indexOf(',');
      if (comma >= 0) fileData = fileData.slice(comma + 1);
    }
    let sizeBytes = 0;
    try {
      sizeBytes = Buffer.from(fileData, 'base64').length;
    } catch (_) {
      return res.status(400).json({ error: 'fileData must be valid base64' });
    }
    if (sizeBytes <= 0) {
      return res.status(400).json({ error: 'ملف APK فارغ' });
    }
    if (sizeBytes > APP_RELEASE_MAX_BYTES) {
      return res.status(400).json({ error: 'حجم الملف يتجاوز الحد المسموح (100 ميجا)' });
    }
    const now = new Date().toISOString();
    await pool.query('DELETE FROM app_release_downloads');
    await pool.query('DELETE FROM app_releases');
    const ins = await pool.query(
      `INSERT INTO app_releases
        (version_label, version_code, file_name, file_data, size_bytes, uploaded_by_email, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [versionLabel, versionCode, fileName, fileData, sizeBytes, requesterEmail, now],
    );
    const releaseId = parseInt(ins.rows[0].id, 10);
    await notifyAppReleaseUpload(pool, {
      releaseId,
      versionLabel,
      fileName,
      sizeBytes,
      requesterEmail,
    });
    res.json({
      ok: true,
      releaseId,
      versionLabel,
      versionCode,
      sizeBytes,
    });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

function appReleaseChunkAuth(b) {
  const requesterEmail = String(b.requesterEmail ?? b.requester_email ?? '')
    .trim()
    .toLowerCase();
  return requesterEmail === PRIMARY_APP_ADMIN_EMAIL ? requesterEmail : null;
}

// Chunked upload: start a new upload session (clears any previous chunks for this uploadId).
app.post('/app-release/upload-init', async (req, res) => {
  try {
    const b = req.body || {};
    if (!appReleaseChunkAuth(b)) {
      return res.status(403).json({ error: 'غير مصرح برفع نسخ التطبيق' });
    }
    const uploadId = String(b.uploadId ?? b.upload_id ?? '').trim();
    if (!uploadId) {
      return res.status(400).json({ error: 'uploadId is required' });
    }
    await pool.query('DELETE FROM app_release_upload_chunks WHERE upload_id = $1', [uploadId]);
    res.json({ ok: true, uploadId, chunkSize: APP_RELEASE_CHUNK_BYTES });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// Chunked upload: store a single base64 string chunk.
app.post('/app-release/upload-chunk', async (req, res) => {
  try {
    const b = req.body || {};
    if (!appReleaseChunkAuth(b)) {
      return res.status(403).json({ error: 'غير مصرح برفع نسخ التطبيق' });
    }
    const uploadId = String(b.uploadId ?? b.upload_id ?? '').trim();
    const chunkIndex = parseInt(String(b.chunkIndex ?? b.chunk_index ?? ''), 10);
    let chunkData = String(b.chunkData ?? b.chunk_data ?? '');
    if (!uploadId) return res.status(400).json({ error: 'uploadId is required' });
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0) {
      return res.status(400).json({ error: 'chunkIndex is required' });
    }
    if (chunkData.startsWith('data:')) {
      const comma = chunkData.indexOf(',');
      if (comma >= 0) chunkData = chunkData.slice(comma + 1);
    }
    chunkData = chunkData.replace(/\s/g, '');
    if (!chunkData) return res.status(400).json({ error: 'chunkData is required' });
    const now = new Date().toISOString();
    await pool.query(
      `INSERT INTO app_release_upload_chunks (upload_id, chunk_index, chunk_data, created_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (upload_id, chunk_index) DO UPDATE SET chunk_data = EXCLUDED.chunk_data`,
      [uploadId, chunkIndex, chunkData, now],
    );
    res.json({ ok: true, chunkIndex });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

// Chunked upload: assemble all chunks, validate, and publish the release.
app.post('/app-release/upload-finalize', async (req, res) => {
  try {
    const b = req.body || {};
    if (!appReleaseChunkAuth(b)) {
      return res.status(403).json({ error: 'غير مصرح برفع نسخ التطبيق' });
    }
    const requesterEmail = appReleaseChunkAuth(b);
    const uploadId = String(b.uploadId ?? b.upload_id ?? '').trim();
    const versionLabel = String(b.versionLabel ?? b.version_label ?? '').trim();
    const fileName = String(b.fileName ?? b.file_name ?? '').trim();
    const totalChunks = parseInt(String(b.totalChunks ?? b.total_chunks ?? ''), 10);
    if (!uploadId) return res.status(400).json({ error: 'uploadId is required' });
    if (!versionLabel) return res.status(400).json({ error: 'versionLabel is required (مثل V.10)' });
    const versionCode = parseAppVersionCode(versionLabel);
    if (versionCode <= 0) {
      return res.status(400).json({ error: 'صيغة الإصدار غير صالحة (مثل V.10)' });
    }
    if (!fileName.toLowerCase().endsWith('.apk')) {
      return res.status(400).json({ error: 'يجب رفع ملف APK فقط' });
    }
    if (!Number.isInteger(totalChunks) || totalChunks <= 0) {
      return res.status(400).json({ error: 'totalChunks is required' });
    }

    const countR = await pool.query(
      'SELECT COUNT(*)::int AS n FROM app_release_upload_chunks WHERE upload_id = $1',
      [uploadId],
    );
    const have = countR.rows[0]?.n ?? 0;
    if (have !== totalChunks) {
      return res.status(400).json({
        error: `chunks_incomplete (received ${have}/${totalChunks})`,
      });
    }

    const chunksR = await pool.query(
      `SELECT string_agg(chunk_data, '' ORDER BY chunk_index) AS file_data
       FROM app_release_upload_chunks WHERE upload_id = $1`,
      [uploadId],
    );
    let fileData = String(chunksR.rows[0]?.file_data ?? '').replace(/\s/g, '');
    if (!fileData) {
      return res.status(400).json({ error: 'fileData is empty' });
    }

    let sizeBytes = 0;
    try {
      sizeBytes = Buffer.from(fileData, 'base64').length;
    } catch (_) {
      return res.status(400).json({ error: 'fileData must be valid base64' });
    }
    if (sizeBytes <= 0) return res.status(400).json({ error: 'ملف APK فارغ' });
    if (sizeBytes > APP_RELEASE_MAX_BYTES) {
      await pool.query('DELETE FROM app_release_upload_chunks WHERE upload_id = $1', [uploadId]);
      return res.status(400).json({ error: 'حجم الملف يتجاوز الحد المسموح (100 ميجا)' });
    }

    const now = new Date().toISOString();
    await pool.query('DELETE FROM app_release_downloads');
    await pool.query('DELETE FROM app_releases');
    const ins = await pool.query(
      `INSERT INTO app_releases
        (version_label, version_code, file_name, file_data, size_bytes, uploaded_by_email, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [versionLabel, versionCode, fileName, fileData, sizeBytes, requesterEmail, now],
    );
    await pool.query('DELETE FROM app_release_upload_chunks WHERE upload_id = $1', [uploadId]);
    const releaseId = parseInt(ins.rows[0].id, 10);
    await notifyAppReleaseUpload(pool, {
      releaseId,
      versionLabel,
      fileName,
      sizeBytes,
      requesterEmail,
    });

    res.json({
      ok: true,
      releaseId,
      versionLabel,
      versionCode,
      sizeBytes,
    });
  } catch (e) {
    res.status(500).json({ error: String(e.message) });
  }
});

const PORT = parseInt(process.env.PORT || '3000', 10);
registerShopDrawingRoutes(app, pool, { runNotificationSafely });
registerInvoicesOwnerRoutes(app, pool, { runNotificationSafely });
registerExpenseStatementsRoutes(app, pool, { runNotificationSafely, notifyFileUpload });

async function dropProjectsDashboardTables() {
  try {
    await pool.query('DROP TABLE IF EXISTS projects_dashboard_notes CASCADE');
    await pool.query('DROP TABLE IF EXISTS projects_dashboard_sheet CASCADE');
    await pool.query(
      `DELETE FROM notifications
       WHERE event_type ILIKE 'projects_dashboard%'
          OR attachment_source = 'projects_dashboard'`,
    );
    const orders = await pool.query(
      'SELECT user_id, icon_order_json FROM user_home_icon_orders',
    );
    for (const row of orders.rows) {
      let arr = [];
      try {
        arr = JSON.parse(String(row.icon_order_json || '[]'));
      } catch (_) {
        continue;
      }
      if (!Array.isArray(arr)) continue;
      const next = arr.filter(
        (id) =>
          id !== 'projects_dashboard' &&
          id !== 'projects_dashboard_plus1' &&
          id !== 'activity_logs',
      );
      if (next.length === arr.length) continue;
      await pool.query(
        'UPDATE user_home_icon_orders SET icon_order_json = $2 WHERE user_id = $1',
        [row.user_id, JSON.stringify(next)],
      );
    }
    console.log('dropProjectsDashboardTables: ok');
  } catch (e) {
    console.warn('dropProjectsDashboardTables:', e && e.message ? e.message : e);
  }
}

async function dropLegacyCatalogAndDailyReports() {
  try {
    await pool.query(
      `ALTER TABLE IF EXISTS detailed_report_lines
       DROP CONSTRAINT IF EXISTS detailed_report_lines_zone_id_fkey`,
    );
    await pool.query(
      `ALTER TABLE IF EXISTS detailed_report_lines
       DROP CONSTRAINT IF EXISTS detailed_report_lines_building_id_fkey`,
    );
    await pool.query('DROP TABLE IF EXISTS units CASCADE');
    await pool.query('DROP TABLE IF EXISTS building_materials CASCADE');
    await pool.query('DROP TABLE IF EXISTS building_cutlist_images CASCADE');
    await pool.query('DROP TABLE IF EXISTS daily_reports CASCADE');
    await pool.query('DROP TABLE IF EXISTS buildings CASCADE');
    await pool.query('DROP TABLE IF EXISTS zones CASCADE');
    await pool.query(
      `DELETE FROM notifications
       WHERE attachment_source IN ('unit', 'building_material', 'building_cutlist', 'daily_report')
          OR event_type ILIKE 'daily_report%'`,
    );
    const orders = await pool.query(
      'SELECT user_id, icon_order_json FROM user_home_icon_orders',
    );
    for (const row of orders.rows) {
      let arr = [];
      try {
        arr = JSON.parse(String(row.icon_order_json || '[]'));
      } catch (_) {
        continue;
      }
      if (!Array.isArray(arr)) continue;
      const next = arr.filter(
        (id) =>
          id !== 'reports' &&
          id !== 'engineer_projects' &&
          id !== 'activity_logs',
      );
      if (next.length === arr.length) continue;
      await pool.query(
        'UPDATE user_home_icon_orders SET icon_order_json = $2 WHERE user_id = $1',
        [row.user_id, JSON.stringify(next)],
      );
    }
    console.log('dropLegacyCatalogAndDailyReports: ok');
  } catch (e) {
    console.warn('dropLegacyCatalogAndDailyReports:', e && e.message ? e.message : e);
  }
}
registerAttachmentRoutes(app, pool);
registerWithdrawalFilesReportRoutes(app, pool);
registerMeetingsRoutes(app, pool, { runNotificationSafely });
registerContInvoicesRoutes(app, pool);
registerInvoiceStructureRoutes(app, pool);
registerContProgressRoutes(app, pool);

async function ensureProjectsMainContractor() {
  await pool.query(
    `ALTER TABLE projects ADD COLUMN IF NOT EXISTS main_contractor TEXT NOT NULL DEFAULT ''`
  );
  await pool.query(`
    CREATE TABLE IF NOT EXISTS disbursement_note_seq (
      id SERIAL PRIMARY KEY,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  // تعبئة Main Contractor للمشاريع الحالية حسب القائمة المعتمدة (مطابقة بالاسم بعد تطبيع بسيط)
  const seed = [
    ['Village Wes_CRC_ F', 'CRC DORRA'],
    ['Village West_CRC_ F', 'CRC DORRA'],
    ['Village West_CRC_F', 'CRC DORRA'],
    ['Up Town Cairo _Z5 _EMAAR_W', 'Emaar Misr'],
    ['Belle Vie _ EMAAR_W', 'Emaar Misr'],
    ['Village West _ CRC_ W', 'CRC DORRA'],
    ['UTC_Z5 _ CRC_ F', 'CRC DORRA'],
    ['UTC_Z5_CRC_F', 'CRC DORRA'],
    ['Zed east _ORASCOM _F', 'Orascom'],
    ['Zed east_ORASCOM_F', 'Orascom'],
    ['Belle Vie _El-Hazek _F', 'El-Hazek'],
    ['Belle Vie_El-Hazek_F', 'El-Hazek'],
    ['CAIRO GATE elain (02) _CRC_F', 'CRC DORRA'],
    ['CAIRO GATE elain (02)_CRC_F', 'CRC DORRA'],
    ['Cairo gate_ACC _W', 'ACC'],
    ['Cairo gate_ACC_W', 'ACC'],
    ['Z1 _ EMAAR _F', 'Emaar Misr'],
    ['Z1_EMAAR_F', 'Emaar Misr'],
    ['Community Center _CRC_W', 'CRC DORRA'],
    ['Community Center_CRC_W', 'CRC DORRA'],
    ['Terrace Zayed _CRC _W', 'CRC DORRA'],
    ['Terrace Zayed_CRC_W', 'CRC DORRA'],
    ['Silver Sands _REDCON _ D', 'Redcon'],
    ['Silver Sands_REDCON_D', 'Redcon'],
    ['CAR SHADE _W&M _W', 'W&M'],
    ['CAR SHADE_W&M_W', 'W&M'],
    ['OLD CITY _ORASCOM _W', 'Orascom'],
    ['OLD CITY_ORASCOM_W', 'Orascom'],
    ['Cairo gate-Eden _ ATRUM _ F', 'Atrum'],
    ['Cairo gate-Eden_ATRUM_F', 'Atrum'],
    ['AUC Campus Expansion', 'Ehaf'],
    ['City Gate', 'CCC'],
    ['UTC - 2 Villa- Link Enternational', 'Link Enternational'],
    ['UTC - 2 Villa- Link International', 'Link Enternational'],
    ['Village West _ club', 'DORRA Fit-out'],
    ['Ramla Villas', 'Not-Found'],
    ['Soul', 'Not-Found'],
    ['Alam Al Roum', 'CCC'],
    ['Alam alroum', 'CCC'],
    ['Mivida Gardens', 'INNOVO'],
    ['Mivida gardens', 'INNOVO'],
  ];
  const norm = (s) =>
    String(s || '')
      .toLowerCase()
      .replace(/[_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  // أسماء المشاريع غالباً بصيغة "(1)Name" أو "197- Name"
  const canonicalize = (s) =>
    norm(s)
      .replace(/^\(\d+\)\s*/, '')
      .replace(/^\d+\s*[-–.]?\s*/, '')
      .trim();
  const byCanon = new Map();
  for (const [n, c] of seed) {
    byCanon.set(canonicalize(n), c);
  }
  const resolveContractor = (projectName) => {
    const key = canonicalize(projectName);
    if (!key) return null;
    if (byCanon.has(key)) return byCanon.get(key);
    // تطابق جزئي: البذرة محتواة في اسم المشروع أو العكس
    let best = null;
    let bestLen = 0;
    for (const [seedKey, c] of byCanon.entries()) {
      if (!seedKey || seedKey.length < 4) continue;
      if (key === seedKey || key.startsWith(seedKey) || key.includes(seedKey) || seedKey.includes(key)) {
        if (seedKey.length > bestLen) {
          best = c;
          bestLen = seedKey.length;
        }
      }
    }
    return best;
  };
  const projects = await pool.query('SELECT id, name, main_contractor FROM projects');
  for (const row of projects.rows) {
    const contractor = resolveContractor(row.name);
    if (!contractor) continue;
    const current = String(row.main_contractor || '').trim();
    // لا نكتب فوق قيمة أدخلها المستخدم يدوياً إن اختلفت عن البذرة
    if (current && current !== contractor && current !== 'Not-Found') continue;
    if (current === contractor) continue;
    await pool.query('UPDATE projects SET main_contractor = $1 WHERE id = $2', [
      contractor,
      row.id,
    ]);
  }
}

async function ensureProjectsManagerRole() {
  // ترقية المستخدم ID=12 (Abdelrhman / Projects Manager) للدور الجديد إن وُجد
  await pool.query(
    `UPDATE users
     SET role = 'projects_manager'
     WHERE id = 12
        OR (LOWER(TRIM(email)) = 'abdelrhman' AND role = 'site_engineer_manager')`
  );
}

/**
 * حذف الحساب المكرر ID=683 مع الإبقاء على ID=12 دون تعديل بيانات 12.
 */
async function ensureRemoveDuplicateUser683() {
  const client = await pool.connect();
  try {
    const dup = await client.query(
      `SELECT id, email, name, role FROM users WHERE id = 683 LIMIT 1`,
    );
    if (dup.rows.length === 0) return;

    const keep = await client.query(`SELECT id FROM users WHERE id = 12 LIMIT 1`);
    if (keep.rows.length === 0) {
      console.warn('ensureRemoveDuplicateUser683: user 12 missing — skip deleting 683');
      return;
    }

    const id = 683;
    await client.query('BEGIN');

    // إعادة إسناد السجلات التاريخية إلى 12 بدل فقدانها، ثم تنظيف الارتباطات
    const reassignTo12 = [
      `UPDATE shop_drawings SET created_by_user_id = 12 WHERE created_by_user_id = $1`,
      `UPDATE shop_drawings SET current_assignee_user_id = 12 WHERE current_assignee_user_id = $1`,
      `UPDATE reports_sys SET created_by_user_id = 12 WHERE created_by_user_id = $1`,
      `UPDATE reports_sys SET current_assignee_user_id = 12 WHERE current_assignee_user_id = $1`,
      `UPDATE reports_sys_actions SET actor_user_id = 12 WHERE actor_user_id = $1`,
      `UPDATE reports_sys_actions SET from_user_id = 12 WHERE from_user_id = $1`,
      `UPDATE reports_sys_actions SET to_user_id = 12 WHERE to_user_id = $1`,
      `UPDATE expense_statements SET submitter_user_id = 12 WHERE submitter_user_id = $1`,
      `UPDATE expense_statements SET balance_user_id = 12 WHERE balance_user_id = $1`,
      `UPDATE expense_statements SET responded_by_user_id = 12 WHERE responded_by_user_id = $1`,
      `UPDATE meetings SET created_by_user_id = 12 WHERE created_by_user_id = $1`,
      `UPDATE meeting_files SET uploaded_by_user_id = 12 WHERE uploaded_by_user_id = $1`,
      `UPDATE notifications SET actor_user_id = 12 WHERE actor_user_id = $1`,
      `UPDATE engineer_custody SET actor_user_id = 12 WHERE actor_user_id = $1`,
    ];
    for (const sql of reassignTo12) {
      try {
        await client.query(sql, [id]);
      } catch (_) {}
    }

    await deleteUserAndDependencies(client, id);

    const extraDeletes = [
      `DELETE FROM shop_darwing_notifications WHERE recipient_user_id = $1`,
      `DELETE FROM meeting_notifications WHERE recipient_user_id = $1`,
      `DELETE FROM ms_sd_records WHERE user_id = $1`,
      `DELETE FROM mos_itp_records WHERE user_id = $1`,
      `DELETE FROM operation_reports WHERE user_id = $1`,
    ];
    for (const sql of extraDeletes) {
      try {
        await client.query(sql, [id]);
      } catch (_) {}
    }

    await client.query('DELETE FROM users WHERE id = $1', [id]);
    await client.query('COMMIT');
    console.log('ensureRemoveDuplicateUser683: deleted user 683; kept user 12');
  } catch (e) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {}
    console.warn('ensureRemoveDuplicateUser683:', e && e.message ? e.message : e);
  } finally {
    client.release();
  }
}

/** نقل صور أذن الصرف القديمة (data URL في Neon) إلى R2. الصفوف الجديدة تُكتب على R2 مباشرة. */
async function ensureLocationWithdrawalPermitsOnR2() {
  if (!isR2Configured()) return;
  const r = await pool.query(
    `SELECT id, user_id, disbursement_permit_images_json FROM location_withdrawal`,
  );
  let n = 0;
  for (const row of r.rows) {
    const ownerId = parseInt(row.user_id, 10) || parseInt(row.id, 10);
    let changed = false;
    const nextDis = [];
    for (const item of withdrawalParseStoredPermitArray(row.disbursement_permit_images_json)) {
      if (parseR2Ref(item) || !item.startsWith('data:')) {
        nextDis.push(item);
        continue;
      }
      try {
        const stored = await storeInlineBlob({
          keyPrefix: 'location-withdrawal',
          ownerId,
          raw: item,
          fileName: 'disbursement-permit',
        });
        nextDis.push(stored || item);
        if (stored && stored !== item) changed = true;
      } catch (e) {
        console.warn(
          'ensureLocationWithdrawalPermitsOnR2:',
          e && e.message ? e.message : e,
        );
        nextDis.push(item);
      }
    }
    if (!changed) continue;
    await pool.query(
      `UPDATE location_withdrawal SET disbursement_permit_images_json = $2 WHERE id = $1`,
      [row.id, JSON.stringify(nextDis)],
    );
    n++;
  }
  if (n) console.log(`ensureLocationWithdrawalPermitsOnR2: migrated ${n} rows`);
}

/** حذف مرفقات أذن التسليم فوراً — تم توحيد الأذن في أذن الصرف &التسليم فقط. */
async function ensureClearDeliveryPermitImages() {
  const r = await pool.query(`
    SELECT id, delivery_permit_images_json FROM location_withdrawal
    WHERE delivery_permit_images_json IS NOT NULL
      AND TRIM(delivery_permit_images_json) <> ''
      AND TRIM(delivery_permit_images_json) <> '[]'
  `);
  for (const row of r.rows) {
    await withdrawalDeletePermitBlobs({
      delivery_permit_images_json: row.delivery_permit_images_json,
    });
  }
  if (r.rows.length === 0) return;
  await pool.query(`
    UPDATE location_withdrawal
    SET delivery_permit_images_json = '[]'
    WHERE delivery_permit_images_json IS NOT NULL
      AND TRIM(delivery_permit_images_json) <> ''
      AND TRIM(delivery_permit_images_json) <> '[]'
  `);
}

async function runStartupMigrations() {
  const steps = [
    ensurePasswordColumn,
    () => ensureUserSessionsTable(pool),
    () => ensurePasswordResetRequestsTable(pool),
    () => migratePasswords(pool),
    ensureSystemLockTable,
    ensureHomeIconsVisibilitySetting,
    ensureUserHomeIconOrderTable,
    ensureAttendanceCalendarDateColumn,
    ensureDetailedReportsTables,
    ensureLocationMaterialsTables,
    dropActivityLogsTable,
    ensureExecutedPlansTable,
    ensurePostponeReasonsTable,
    ensureNotificationsTable,
    ensureShopDarwingNotificationsTable,
    () => ensureMeetingsTables(pool),
    ensureAppReleaseTables,
    () => ensureShopDrawingTables(pool),
    () => ensureInvoicesOwnerTables(pool),
    dropProjectsDashboardTables,
    dropLegacyCatalogAndDailyReports,
    () => ensureExpenseStatementsTable(pool),
    () => ensureContInvoicesTables(pool),
    () => ensureInvoiceStructureTables(pool),
    ensureEngineerCustodyActorColumns,
    ensureIrMirUploadsTable,
    ensureMsSdTables,
    ensureMosItpTables,
    ensureWithdrawalRequestsTable,
    ensureSelfExecTables,
    ensureReportsSysTables,
    ensureOperationReportsTable,
    ensureZ1EmaarFProjectLocationsSeeded,
    ensureProjectsMainContractor,
    ensureProjectsManagerRole,
    ensureRemoveDuplicateUser683,
    ensureLocationWithdrawalPermitsOnR2,
    ensureClearDeliveryPermitImages,
    // قفل حساب المسؤول الرئيسي على مستوى القاعدة (الإيميل من PRIMARY_ADMIN_EMAIL).
    () => ensurePrimaryAdminLock(pool),
  ];
  for (const step of steps) {
    try {
      await step();
    } catch (e) {
      console.warn('startup step failed:', e && e.message ? e.message : e);
    }
  }
}

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Wood & More API listening on ${PORT}`);
  const bootMigrate =
    String(process.env.RUN_STARTUP_MIGRATIONS_ON_BOOT || '').trim() === '1';
  if (bootMigrate) {
    console.log('RUN_STARTUP_MIGRATIONS_ON_BOOT=1: running DB ensures immediately.');
    ensureDbReady().catch((e) => {
      console.warn('Startup migrations failed:', e && e.message ? e.message : e);
    });
  } else {
    console.log(
      'DB migrations deferred until first real API request (saves Neon CU-hours from bot/health wakes).',
    );
  }
});
