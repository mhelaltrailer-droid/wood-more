/**
 * إيميل المسؤول الأساسي — مصدره الوحيد متغير البيئة PRIMARY_ADMIN_EMAIL (على Render: خدمة wood-more-api).
 * لو المتغير مش متضبط: fail-safe — لا أحد يُعتبر مسؤولاً أساسياً (قيمة وهمية لا تطابق أي إيميل)،
 * والسيرفر يشتغل عادي، وقفل قاعدة البيانات الحالي يفضل زي ما هو.
 */
const NOT_SET = '__primary_admin_email_not_set__';

const raw = String(process.env.PRIMARY_ADMIN_EMAIL == null ? '' : process.env.PRIMARY_ADMIN_EMAIL)
  .trim()
  .toLowerCase();
const PRIMARY_ADMIN_EMAIL_SET = raw.length > 0;

if (!PRIMARY_ADMIN_EMAIL_SET) {
  console.error('[primary-admin] PRIMARY_ADMIN_EMAIL not set — no primary admin powers will be granted');
}

module.exports = {
  PRIMARY_ADMIN_EMAIL: PRIMARY_ADMIN_EMAIL_SET ? raw : NOT_SET,
  PRIMARY_ADMIN_EMAIL_SET,
};
