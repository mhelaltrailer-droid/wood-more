import 'package:flutter_test/flutter_test.dart';
import 'package:wood_and_more_app/services/notification_view_as_filter.dart';
import 'package:wood_and_more_app/services/password_reset_message.dart';

void main() {
  test('forgot-password message is the exact agreed text and shows no email', () {
    expect(
      kForgotPasswordSentMessage,
      'تم ارسال طلب تغيير كلمة السر لمسئول التطبيق -المسئول سوف يتواصل معك في اقرب وقت-',
    );
    expect(kForgotPasswordSentMessage.contains('@'), isFalse);
  });

  test('password reset notification stays visible for the primary admin in view-as', () {
    for (final role in [null, '', 'site_engineer', 'projects_manager', 'operation_manager', 'qs']) {
      expect(
        isNotificationVisibleForViewAsRole(
          eventType: kPasswordResetRequestEventType,
          viewAsRole: role,
        ),
        isTrue,
        reason: 'role=$role',
      );
    }
  });
}
