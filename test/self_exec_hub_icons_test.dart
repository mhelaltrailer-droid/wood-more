import 'package:flutter_test/flutter_test.dart';
import 'package:wood_and_more_app/models/self_worker_model.dart';
import 'package:wood_and_more_app/models/user_model.dart';
import 'package:wood_and_more_app/services/home_icon_order_service.dart';
import 'package:wood_and_more_app/services/icon_visibility_service.dart';

UserModel _user(
  String role, {
  String email = 'user@example.com',
  bool isPrimaryAdmin = false,
}) {
  return UserModel(
    id: 1,
    name: 'User',
    email: email,
    role: role,
    isPrimaryAdmin: isPrimaryAdmin,
  );
}

void main() {
  group('self_exec_hub icon visibility', () {
    test('general_supervisor and app_admin include self_exec_hub', () {
      for (final role in ['general_supervisor', 'app_admin', 'sub_admin']) {
        final ids = IconVisibilityService.roleIcons[role]!
            .map((e) => e.id)
            .toList();
        expect(ids, contains('self_exec_hub'));
        final defaults = IconVisibilityService.defaultForRole(role);
        expect(defaults['self_exec_hub'], isTrue);
      }
    });

    test('self_exec_hub is eligible for general_supervisor when visible', () {
      final eligible = eligibleHomeIconIds(
        user: _user('general_supervisor'),
        iconConfig:
            IconVisibilityService.defaultForRole('general_supervisor'),
      );
      expect(eligible, contains('self_exec_hub'));
    });

    test('primary app_admin sees self_exec_hub', () {
      final eligible = eligibleHomeIconIds(
        user: _user(
          'app_admin',
          isPrimaryAdmin: true,
        ),
        iconConfig: IconVisibilityService.defaultForRole('app_admin'),
      );
      expect(eligible, contains('self_exec_hub'));
    });

    test('site_engineer does not get self_exec_hub', () {
      final ids = IconVisibilityService.roleIcons['site_engineer']!
          .map((e) => e.id)
          .toList();
      expect(ids, isNot(contains('self_exec_hub')));
    });
  });

  group('SelfWorkerModel', () {
    test('fromMap parses camelCase and snake_case', () {
      final a = SelfWorkerModel.fromMap({
        'id': 3,
        'name': 'عامل',
        'specialty': 'hdf',
        'isActive': true,
        'createdBy': 9,
      });
      expect(a.id, 3);
      expect(a.specialty, 'HDF');
      expect(a.isActive, isTrue);
      expect(a.createdBy, 9);

      final b = SelfWorkerModel.fromMap({
        'id': '4',
        'name': 'عامل 2',
        'specialty': 'WPC',
        'is_active': false,
        'created_by': '11',
      });
      expect(b.id, 4);
      expect(b.isActive, isFalse);
      expect(b.createdBy, 11);
    });
  });
}
