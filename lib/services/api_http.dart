import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

import 'api_endpoint.dart';
import 'auth_token_session.dart';

export 'package:http/http.dart' show Response;

/// Ordered doors to the same API. Cloudflare is configured first for users in
/// Egypt, with direct Render as the fallback.
List<Uri> _apiBases = const [];
Uri? _activeBase;
DateTime? _activeCheckedAt;
Future<Uri?>? _selectingBase;

const _activeBaseTtl = Duration(minutes: 2);
const _healthTimeout = Duration(seconds: 6);

void configureApiEndpoints(List<String> baseUrls) {
  final normalized = <Uri>[];
  for (final value in baseUrls) {
    final clean = ApiEndpointConfig.normalize(value);
    if (clean == null) continue;
    final uri = Uri.parse(clean);
    if (!normalized.contains(uri)) normalized.add(uri);
  }
  _apiBases = normalized;
  _activeBase = null;
  _activeCheckedAt = null;
  _selectingBase = null;
}

Future<bool> _isHealthy(Uri base) async {
  try {
    final response = await http
        .get(base.resolve('healthz'))
        .timeout(_healthTimeout);
    return response.statusCode >= 200 && response.statusCode < 400;
  } catch (_) {
    return false;
  }
}

Future<Uri?> _selectBase({Uri? excluding}) async {
  if (_apiBases.isEmpty) return null;
  if (_apiBases.length == 1) return _apiBases.first;

  final active = _activeBase;
  final checkedAt = _activeCheckedAt;
  if (excluding == null &&
      active != null &&
      checkedAt != null &&
      DateTime.now().difference(checkedAt) < _activeBaseTtl) {
    return active;
  }

  if (excluding == null && _selectingBase != null) {
    return _selectingBase;
  }

  final selection = () async {
    for (final candidate in _apiBases) {
      if (candidate == excluding) continue;
      if (await _isHealthy(candidate)) {
        _activeBase = candidate;
        _activeCheckedAt = DateTime.now();
        return candidate;
      }
    }
    _activeBase = null;
    _activeCheckedAt = null;
    return null;
  }();

  if (excluding == null) {
    _selectingBase = selection;
    try {
      return await selection;
    } finally {
      if (identical(_selectingBase, selection)) _selectingBase = null;
    }
  }
  return selection;
}

bool _isGatewayFailure(int statusCode) =>
    statusCode == 502 || statusCode == 503 || statusCode == 504;

Future<http.Response> _watch(Future<http.Response> future) async {
  final response = await future;
  if (response.statusCode == 401) {
    await AuthTokenSession.handleResponse(response.statusCode, response.body);
  }
  return response;
}

Future<http.Response> _send(
  String method,
  Uri url, {
  Map<String, String>? headers,
  Object? body,
  Encoding? encoding,
}) async {
  Future<http.Response> direct(Uri target) {
    switch (method) {
      case 'GET':
        return _watch(http.get(target, headers: headers));
      case 'POST':
        return _watch(
          http.post(target, headers: headers, body: body, encoding: encoding),
        );
      case 'PUT':
        return _watch(
          http.put(target, headers: headers, body: body, encoding: encoding),
        );
      case 'PATCH':
        return _watch(
          http.patch(target, headers: headers, body: body, encoding: encoding),
        );
      case 'DELETE':
        return _watch(http.delete(target, headers: headers, body: body));
      default:
        throw ArgumentError.value(method, 'method', 'Unsupported HTTP method');
    }
  }

  if (_apiBases.length < 2) return direct(url);

  final selected = await _selectBase();
  if (selected == null) {
    // Neither health check answered. Preserve the original request/error path
    // instead of inventing a different failure for the caller.
    return direct(url);
  }

  final target = ApiEndpointConfig.rewrite(url, _apiBases, selected);
  if (target == null) return direct(url);

  try {
    final response = await direct(target);
    if (method == 'GET' && _isGatewayFailure(response.statusCode)) {
      final fallback = await _selectBase(excluding: selected);
      if (fallback != null) {
        final fallbackTarget =
            ApiEndpointConfig.rewrite(url, _apiBases, fallback);
        if (fallbackTarget != null) return direct(fallbackTarget);
      }
    }
    if (!_isGatewayFailure(response.statusCode)) {
      _activeBase = selected;
      _activeCheckedAt = DateTime.now();
    }
    return response;
  } catch (_) {
    _activeBase = null;
    _activeCheckedAt = null;

    // Reads are safe to retry through the other door. Writes are not retried:
    // a dropped connection can happen after the backend saved the operation,
    // and replaying it could duplicate financial or stock records. The next
    // request health-checks again and will choose the working door.
    if (method != 'GET') rethrow;

    final fallback = await _selectBase(excluding: selected);
    if (fallback == null) rethrow;
    final fallbackTarget = ApiEndpointConfig.rewrite(url, _apiBases, fallback);
    if (fallbackTarget == null) rethrow;
    return direct(fallbackTarget);
  }
}

Future<http.Response> get(Uri url, {Map<String, String>? headers}) =>
    _send('GET', url, headers: headers);

Future<http.Response> post(Uri url,
        {Map<String, String>? headers, Object? body, Encoding? encoding}) =>
    _send('POST', url, headers: headers, body: body, encoding: encoding);

Future<http.Response> put(Uri url,
        {Map<String, String>? headers, Object? body, Encoding? encoding}) =>
    _send('PUT', url, headers: headers, body: body, encoding: encoding);

Future<http.Response> patch(Uri url,
        {Map<String, String>? headers, Object? body, Encoding? encoding}) =>
    _send('PATCH', url, headers: headers, body: body, encoding: encoding);

Future<http.Response> delete(Uri url,
        {Map<String, String>? headers, Object? body, Encoding? encoding}) =>
    _send('DELETE', url, headers: headers, body: body, encoding: encoding);
