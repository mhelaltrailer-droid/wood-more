import 'package:flutter_test/flutter_test.dart';
import 'package:wood_and_more_app/core/friendly_errors.dart';
import 'package:wood_and_more_app/core/invoice_verify_link.dart';
import 'package:wood_and_more_app/models/system_lock_config.dart';

void main() {
  test('invoice QR uses Cloudflare verify URL', () {
    expect(
      buildInvoiceVerifyUrl('abc123'),
      'https://wood-more.woodmore.workers.dev/#/verify/abc123',
    );
    expect(buildInvoiceVerifyUrl('  '), '');
  });

  test('system lock config removes conflicting locked exception', () {
    final config = SystemLockConfig.fromMap({
      'enabled': true,
      'lockedRoles': ['site_engineer'],
      'allowedUserIds': [2],
      'lockedUserIds': [2, 3],
    });
    expect(config.lockedUserIds, {3});
    expect(config.toMap()['lockedRoles'], ['site_engineer']);
  });

  test('maintenance and technical errors stay separate', () {
    expect(
      friendlyErrorMessage(const MaintenanceLockException()),
      maintenanceMessage,
    );
    expect(
      friendlyErrorMessage(Exception('SocketException: failed')),
      technicalErrorMessage,
    );
  });
}
