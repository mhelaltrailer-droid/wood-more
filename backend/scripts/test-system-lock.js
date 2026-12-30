const assert = require('assert');
const { normalizeSystemLockConfig, isUserLocked } = require('../system_lock');
const { isSensitiveRoute } = require('../auth_tokens');

const primary = 'primary@example.com';
assert.deepStrictEqual(normalizeSystemLockConfig(null, true), {
  enabled: true, lockAll: true, lockedRoles: [], allowedUserIds: [], lockedUserIds: [],
});
const config = normalizeSystemLockConfig({
  enabled: true,
  lockedRoles: ['site_engineer', 'unknown', 'site_engineer'],
  allowedUserIds: [2, '2', -1],
  lockedUserIds: [2, 3],
});
assert.deepStrictEqual(config.lockedRoles, ['site_engineer']);
assert.deepStrictEqual(config.allowedUserIds, [2]);
assert.deepStrictEqual(config.lockedUserIds, [3]);
assert.strictEqual(isUserLocked(config, { id: 1, role: 'site_engineer', email: 'a@x' }, primary), true);
assert.strictEqual(isUserLocked(config, { id: 2, role: 'site_engineer', email: 'b@x' }, primary), false);
assert.strictEqual(isUserLocked(config, { id: 3, role: 'accountant', email: 'c@x' }, primary), true);
assert.strictEqual(isUserLocked(config, { id: 4, role: 'accountant', email: 'd@x' }, primary), false);
assert.strictEqual(isUserLocked({ ...config, lockAll: true }, { id: 9, role: 'app_admin', email: primary }, primary), false);
assert.strictEqual(isUserLocked({ ...config, enabled: false, lockAll: true }, { id: 1, role: 'site_engineer' }, primary), false);
assert.strictEqual(isSensitiveRoute('GET', '/system-lock/config'), true);
assert.strictEqual(isSensitiveRoute('PUT', '/system-lock/config'), true);
console.log('system-lock tests: ok');
