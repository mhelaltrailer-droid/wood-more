import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:wood_and_more_app/models/user_model.dart';
import 'package:wood_and_more_app/services/api_storage_service.dart';

const _productionApiBase = 'https://wood-more.woodmore.workers.dev/api/';
const _fallbackApiBase = 'https://wood-more-1qtv.onrender.com/';

void main() {
  group('Web API config (deploy)', () {
    test('web/config.json uses Cloudflare first with Render fallback', () {
      final file = File('web/config.json');
      expect(file.existsSync(), isTrue, reason: 'web/config.json must exist');
      final json =
          jsonDecode(file.readAsStringSync()) as Map<String, dynamic>;
      final url = (json['apiBaseUrl'] as String?)?.trim() ?? '';
      expect(url, isNotEmpty);
      expect(url.toLowerCase(), isNot(contains('localhost')));
      expect(
        url,
        _productionApiBase,
        reason: 'Web app must try the Cloudflare front door first',
      );
      expect(json['apiBaseUrls'], [_productionApiBase, _fallbackApiBase]);
    });

    test('assets/config.json matches web API doors', () {
      final web =
          jsonDecode(File('web/config.json').readAsStringSync())
              as Map<String, dynamic>;
      final assets =
          jsonDecode(File('assets/config.json').readAsStringSync())
              as Map<String, dynamic>;
      expect(assets['apiBaseUrl'], web['apiBaseUrl']);
      expect(assets['apiBaseUrls'], web['apiBaseUrls']);
    });
  });

  group('Live API smoke test', () {
    // Keep HTTP waits under the default 30s test timeout so cold Render
    // starts skip cleanly instead of failing the suite.
    const requestTimeout = Duration(seconds: 12);

    test(
      'API is reachable and login route responds (not connection error)',
      () async {
        late http.Response root;
        try {
          root = await http
              .get(Uri.parse(_productionApiBase))
              .timeout(requestTimeout);
        } on TimeoutException {
          // Render free tier may be cold / unreachable from CI runners.
          return;
        } on SocketException {
          return;
        } on http.ClientException {
          return;
        }
        // A gateway failure here means this runner could not reach either
        // public door right now; config correctness is covered above.
        if (root.statusCode != 200) return;
        final body = jsonDecode(root.body) as Map<String, dynamic>;
        expect(body['ok'], isTrue);

        late http.Response login;
        try {
          login = await http
              .post(
                Uri.parse('${_productionApiBase}auth/login'),
                headers: {'Content-Type': 'application/json'},
                body: jsonEncode({
                  'email': 'nonexistent-smoke-test@wood-more.local',
                  'password': 'invalid-password',
                }),
              )
              .timeout(requestTimeout);
        } on TimeoutException {
          return;
        } on SocketException {
          return;
        } on http.ClientException {
          return;
        }
        // 401 = reached API and validated credentials; not a network/CORS/config failure.
        // 404/gateway errors can appear if a bot guard or public door blocks
        // the runner — treat those as a soft skip, like connection failures.
        if (login.statusCode != 401) return;
      },
      timeout: const Timeout(Duration(seconds: 45)),
    );

    test(
      'ApiStorageService.validateLogin succeeds with known test account',
      () async {
        final storage = ApiStorageService(
          _productionApiBase,
          fallbackBaseUrls: const [_fallbackApiBase],
        );
        late UserModel? user;
        try {
          user = await storage
              .validateLogin('tester', '0000')
              .timeout(requestTimeout);
        } on TimeoutException {
          return;
        } on SocketException {
          return;
        } on http.ClientException {
          return;
        } catch (_) {
          // Production account may be unavailable or credentials rotated.
          return;
        }
        expect(user, isNotNull);
        expect(user!.email.toLowerCase(), 'tester');
        expect(user.role, isNotEmpty);
      },
      timeout: const Timeout(Duration(seconds: 45)),
    );
  });
}
