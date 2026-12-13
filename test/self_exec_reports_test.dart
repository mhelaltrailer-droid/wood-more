import 'package:flutter_test/flutter_test.dart';
import 'package:wood_and_more_app/models/self_plan_model.dart';
import 'package:wood_and_more_app/models/user_model.dart';
import 'package:wood_and_more_app/services/home_icon_order_service.dart';
import 'package:wood_and_more_app/services/icon_visibility_service.dart';
import 'package:wood_and_more_app/utils/self_exec_report_display.dart';
import 'package:wood_and_more_app/utils/work_plan_tracking_display.dart';

UserModel _user(String role, {String email = 'user@example.com'}) {
  return UserModel(
    id: 1,
    name: 'User',
    email: email,
    role: role,
  );
}

void main() {
  group('self_exec_reports icon visibility', () {
    test('projects_manager and app_admin include self_exec_reports', () {
      for (final role in ['projects_manager', 'app_admin', 'sub_admin']) {
        final ids =
            IconVisibilityService.roleIcons[role]!.map((e) => e.id).toList();
        expect(ids, contains('self_exec_reports'));
        final defaults = IconVisibilityService.defaultForRole(role);
        expect(defaults['self_exec_reports'], isTrue);
      }
    });

    test('general_supervisor does not get self_exec_reports home icon', () {
      final ids = IconVisibilityService.roleIcons['general_supervisor']!
          .map((e) => e.id)
          .toList();
      expect(ids, isNot(contains('self_exec_reports')));
    });

    test('self_exec_reports eligible for projects_manager when visible', () {
      final eligible = eligibleHomeIconIds(
        user: _user('projects_manager'),
        iconConfig:
            IconVisibilityService.defaultForRole('projects_manager'),
      );
      expect(eligible, contains('self_exec_reports'));
    });
  });

  group('self_exec_report_display', () {
    test('status labels', () {
      expect(selfPlanStatusDisplayLabel('pending'), 'بانتظار الإجراء');
      expect(selfPlanStatusDisplayLabel('confirmed'), 'تم التأكيد');
      expect(selfPlanStatusDisplayLabel('cancelled'), 'ملغي');
    });

    test('hours from check-in/out', () {
      expect(
        selfPlanHoursWorkedLabel(checkin: '09:00', checkout: '17:30'),
        '8:30',
      );
      expect(
        selfPlanHoursWorkedLabel(checkin: '08:00', checkout: '16:00'),
        '8',
      );
      expect(
        selfPlanHoursWorkedLabel(checkin: '09:00', checkout: '09:00'),
        isNull,
      );
    });

    test('executed today cell uses لايوجد when empty', () {
      final plan = SelfPlanModel.fromMap({
        'id': 1,
        'workerId': 2,
        'planDate': '2026-12-13',
        'createdAt': '2026-12-12T10:00:00.000Z',
        'executedTodaySummary': '',
        'status': 'pending',
      });
      final cell = selfPlanExecutedTodayCell(plan);
      expect(cell.body, kExecutedTodayTrackingEmptyLabel);
      expect(cell.dateLabel, isNot('—'));
    });

    test('actual execution marks edited fields', () {
      final plan = SelfPlanModel.fromMap({
        'id': 1,
        'workerId': 2,
        'planDate': '2026-12-13',
        'planDetails': 'أصل',
        'plannedCheckin': '09:00',
        'status': 'confirmed',
        'execution': {
          'id': 3,
          'plan_id': 1,
          'executed_summary': 'نُفّذ',
          'edited_plan': {
            'planDetails': 'معدّل',
            'plannedCheckin': '09:00',
            'workerId': 2,
          },
        },
      });
      final text = selfPlanActualExecutionDisplay(plan);
      expect(text, contains('نُفّذ'));
      expect(text, contains('تم تعديل'));
      expect(text, contains('تفاصيل الخطة'));
    });

    test('stages and location helpers', () {
      expect(
        selfPlanStagesText([
          {'phaseName': 'دهان'},
          {'phase_name': 'تركيب'},
        ]),
        'دهان + تركيب',
      );
      expect(
        selfPlanLocationText({
          'mode': 'manual',
          'manualText': 'ورشة أ',
        }),
        'ورشة أ',
      );
    });
  });
}
