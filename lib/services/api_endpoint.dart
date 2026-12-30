/// Ordered API endpoints: the first reachable endpoint is primary, and the
/// remaining endpoints are fallbacks for the same backend and database.
class ApiEndpointConfig {
  static List<String> parse(Map<String, dynamic> json) {
    final values = <String>[];

    void add(Object? value) {
      if (value is! String) return;
      final normalized = normalize(value);
      if (normalized != null && !values.contains(normalized)) {
        values.add(normalized);
      }
    }

    final configured = json['apiBaseUrls'];
    if (configured is List) {
      for (final value in configured) {
        add(value);
      }
    }
    add(json['apiBaseUrl']);
    return values;
  }

  static String? normalize(String value) {
    final trimmed = value.trim();
    if (trimmed.isEmpty) return null;
    final uri = Uri.tryParse(trimmed);
    if (uri == null || !uri.hasScheme || uri.host.isEmpty) return null;
    final path = uri.path.endsWith('/') ? uri.path : '${uri.path}/';
    return uri.replace(path: path, query: null, fragment: null).toString();
  }

  static Uri? rewrite(Uri url, List<Uri> bases, Uri targetBase) {
    for (final base in bases) {
      if (url.scheme != base.scheme ||
          url.host != base.host ||
          url.port != base.port ||
          !url.path.startsWith(base.path)) {
        continue;
      }
      final suffix = url.path.substring(base.path.length);
      return targetBase.replace(
        path: '${targetBase.path}$suffix',
        query: url.hasQuery ? url.query : null,
        fragment: url.hasFragment ? url.fragment : null,
      );
    }
    return null;
  }
}
