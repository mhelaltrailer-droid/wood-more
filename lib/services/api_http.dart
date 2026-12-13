import 'dart:convert';

import 'package:http/http.dart' as http;

import 'auth_token_session.dart';

export 'package:http/http.dart' show Response;

/// غلاف رفيع حول package:http — نفس التوقيعات، ويراقب ردود 401 الخاصة بالتوكن.
Future<http.Response> _watch(Future<http.Response> f) async {
  final r = await f;
  if (r.statusCode == 401) {
    await AuthTokenSession.handleResponse(r.statusCode, r.body);
  }
  return r;
}

Future<http.Response> get(Uri url, {Map<String, String>? headers}) =>
    _watch(http.get(url, headers: headers));

Future<http.Response> post(Uri url,
        {Map<String, String>? headers, Object? body, Encoding? encoding}) =>
    _watch(http.post(url, headers: headers, body: body, encoding: encoding));

Future<http.Response> put(Uri url,
        {Map<String, String>? headers, Object? body, Encoding? encoding}) =>
    _watch(http.put(url, headers: headers, body: body, encoding: encoding));

Future<http.Response> patch(Uri url,
        {Map<String, String>? headers, Object? body, Encoding? encoding}) =>
    _watch(http.patch(url, headers: headers, body: body, encoding: encoding));

Future<http.Response> delete(Uri url,
        {Map<String, String>? headers, Object? body, Encoding? encoding}) =>
    _watch(http.delete(url, headers: headers, body: body, encoding: encoding));
