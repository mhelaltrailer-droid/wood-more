/// توكن الجلسة (Bearer) — يُحفظ مع بيانات المستخدم في auth_persistence.
class AuthTokenSession {
  AuthTokenSession._();

  static String? _token;

  /// يُستدعى عند رفض الخادم للتوكن (منتهي/ملغي) أو طلب تحديث التطبيق.
  /// [updateRequired] = true عند `update_required`.
  static Future<void> Function({required bool updateRequired})? onAuthFailure;

  static bool _handlingFailure = false;

  static String? get token {
    final t = _token?.trim();
    return (t == null || t.isEmpty) ? null : t;
  }

  static bool get hasToken => token != null;

  static void setToken(String? value) {
    final t = value?.trim();
    _token = (t == null || t.isEmpty) ? null : t;
  }

  static void clear() {
    _token = null;
  }

  static Map<String, String> apiHeaders() {
    final t = token;
    if (t == null) return const {};
    return {'Authorization': 'Bearer $t'};
  }

  /// يرجع كود خطأ المصادقة من رد 401 إن وُجد: token_invalid / token_expired / update_required.
  static String? authErrorCode(int statusCode, String body) {
    if (statusCode != 401) return null;
    final m = RegExp(r'"error"\s*:\s*"([a-z_]+)"').firstMatch(body);
    final code = m?.group(1);
    if (code == 'token_invalid' ||
        code == 'token_expired' ||
        code == 'update_required') {
      return code;
    }
    return null;
  }

  static Future<void> handleResponse(int statusCode, String body) async {
    final code = authErrorCode(statusCode, body);
    if (code == null) return;
    final cb = onAuthFailure;
    if (cb == null || _handlingFailure) return;
    _handlingFailure = true;
    try {
      await cb(updateRequired: code == 'update_required');
    } finally {
      _handlingFailure = false;
    }
  }
}
