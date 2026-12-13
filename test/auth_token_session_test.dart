import 'package:flutter_test/flutter_test.dart';
import 'package:wood_and_more_app/services/auth_token_session.dart';

void main() {
  tearDown(AuthTokenSession.clear);

  test('apiHeaders empty without token, Bearer with token', () {
    expect(AuthTokenSession.apiHeaders(), isEmpty);
    AuthTokenSession.setToken('abc');
    expect(AuthTokenSession.apiHeaders(), {'Authorization': 'Bearer abc'});
    AuthTokenSession.setToken('  ');
    expect(AuthTokenSession.hasToken, isFalse);
  });

  test('authErrorCode detects token errors only on 401', () {
    expect(AuthTokenSession.authErrorCode(401, '{"error":"token_expired"}'), 'token_expired');
    expect(AuthTokenSession.authErrorCode(401, '{"error": "update_required","message":"x"}'), 'update_required');
    expect(AuthTokenSession.authErrorCode(401, '{"error":"token_invalid"}'), 'token_invalid');
    expect(AuthTokenSession.authErrorCode(403, '{"error":"token_invalid"}'), isNull);
    expect(AuthTokenSession.authErrorCode(401, 'null'), isNull);
  });

  test('handleResponse calls onAuthFailure with updateRequired flag', () async {
    bool? got;
    AuthTokenSession.onAuthFailure = ({required bool updateRequired}) async {
      got = updateRequired;
    };
    await AuthTokenSession.handleResponse(401, '{"error":"update_required"}');
    expect(got, isTrue);
    got = null;
    await AuthTokenSession.handleResponse(401, '{"error":"token_expired"}');
    expect(got, isFalse);
    got = null;
    await AuthTokenSession.handleResponse(200, '{}');
    expect(got, isNull);
    AuthTokenSession.onAuthFailure = null;
  });
}
