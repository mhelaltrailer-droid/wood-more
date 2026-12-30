const String maintenanceMessage =
    'النظام في وضع الصيانة. لا يمكن تنفيذ العملية الآن.';
const String systemLockedScreenMessage =
    'System Locked for maintainance please try again later';
const String technicalErrorMessage =
    'في مشكلة مؤقتة في الخدمة أو الاتصال. حاول مرة أخرى بعد قليل.';

class MaintenanceLockException implements Exception {
  const MaintenanceLockException();
  @override
  String toString() => maintenanceMessage;
}

class ApiTechnicalException implements Exception {
  final int? statusCode;
  const ApiTechnicalException([this.statusCode]);
  @override
  String toString() => technicalErrorMessage;
}

bool isMaintenanceLockError(Object error) =>
    error is MaintenanceLockException ||
    error.toString().contains('system_locked') ||
    error.toString().contains('System Locked') ||
    error.toString().contains(maintenanceMessage);

String friendlyErrorMessage(Object error, {String? fallback}) {
  if (isMaintenanceLockError(error)) return maintenanceMessage;
  final raw = error
      .toString()
      .replaceFirst(RegExp(r'^Exception:\s*'), '')
      .trim();
  // Keep already-friendly Arabic business messages, hide raw codes/stack-like text.
  if (RegExp(r'[\u0600-\u06FF]').hasMatch(raw) &&
      !raw.contains('HTTP ') &&
      !raw.contains('SocketException') &&
      !raw.contains('ClientException')) {
    return raw;
  }
  return fallback ?? technicalErrorMessage;
}
