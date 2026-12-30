const SYSTEM_LOCK_ROLES = [
  'site_engineer',
  'site_engineer_manager',
  'projects_manager',
  'general_supervisor',
  'operation_manager',
  'app_admin',
  'sub_admin',
  'accountant',
  'document_controller',
  'technical_office',
  'top_management',
  'op_coordinator',
  'qs',
  'finance',
  'purchaser',
];

const ROLE_SET = new Set(SYSTEM_LOCK_ROLES);

function cleanIds(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((v) => parseInt(v, 10)).filter((v) => Number.isInteger(v) && v > 0))];
}

function normalizeSystemLockConfig(raw, legacyLocked = false) {
  let value = raw;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch (_) { value = null; }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {
      enabled: legacyLocked === true,
      lockAll: legacyLocked === true,
      lockedRoles: [],
      allowedUserIds: [],
      lockedUserIds: [],
    };
  }
  const allowedUserIds = cleanIds(value.allowedUserIds);
  const allowed = new Set(allowedUserIds);
  return {
    enabled: value.enabled === true,
    lockAll: value.lockAll === true,
    lockedRoles: [...new Set((Array.isArray(value.lockedRoles) ? value.lockedRoles : [])
      .map((r) => String(r || '').trim()).filter((r) => ROLE_SET.has(r)))],
    allowedUserIds,
    // A user cannot be in both exception lists; always-allowed wins.
    lockedUserIds: cleanIds(value.lockedUserIds).filter((id) => !allowed.has(id)),
  };
}

function isUserLocked(config, user, primaryAdminEmail) {
  if (!config?.enabled || !user) return false;
  const email = String(user.emailNorm || user.email || '').trim().toLowerCase();
  if (primaryAdminEmail && email === String(primaryAdminEmail).trim().toLowerCase()) return false;
  const id = parseInt(user.id, 10);
  if (config.allowedUserIds.includes(id)) return false;
  if (config.lockedUserIds.includes(id)) return true;
  if (config.lockAll) return true;
  return config.lockedRoles.includes(String(user.role || '').trim());
}

module.exports = { SYSTEM_LOCK_ROLES, normalizeSystemLockConfig, isUserLocked };
