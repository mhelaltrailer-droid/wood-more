/// Stub implementation for non-web platforms (Android, iOS, VM tests).
/// On these platforms, there is no URL hash to parse, so always returns null.
Future<String?> getInitialRoute() async {
  return null;
}
