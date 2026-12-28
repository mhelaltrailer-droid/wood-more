import 'package:flutter_test/flutter_test.dart';
import 'package:wood_and_more_app/models/self_attendance_model.dart';
import 'package:wood_and_more_app/services/icon_visibility_service.dart';

void main() {
  group('SelfAttendanceModel', () {
    test('parses attendance and calculates hours and lateness', () {
      final row = SelfAttendanceModel.fromMap({
        'id': 7,
        'workerId': 3,
        'workerName': 'عامل',
        'workerSpecialty': 'HDF',
        'workerIsActive': true,
        'attendanceDate': '2026-12-28',
        'status': 'present',
        'projectId': 2,
        'projectName': 'مشروع',
        'plannedCheckin': '09:00',
        'actualCheckin': '09:20',
        'actualCheckout': '17:50',
      });

      expect(row.statusLabel, 'حاضر');
      expect(row.totalMinutes, 510);
      expect(row.totalHoursLabel, '8:30');
      expect(row.lateMinutes, 20);
      expect(row.lateLabel, '20 دقيقة');
    });

    test('unrecorded worker has no status or hours', () {
      final row = SelfAttendanceModel.fromMap({
        'workerId': 4,
        'attendanceDate': '2026-12-28',
        'status': null,
      });

      expect(row.statusLabel, 'لم يُسجَّل');
      expect(row.totalHoursLabel, '—');
      expect(row.lateLabel, '—');
    });
  });

  group('operation manager self reports icon', () {
    test('icon exists but is hidden by default', () {
      final ids = IconVisibilityService.roleIcons['operation_manager']!
          .map((item) => item.id)
          .toList();
      expect(ids, contains('self_exec_reports'));
      expect(
        IconVisibilityService.defaultForRole(
          'operation_manager',
        )['self_exec_reports'],
        isFalse,
      );
    });

    test('projects manager icon remains visible by default', () {
      expect(
        IconVisibilityService.defaultForRole(
          'projects_manager',
        )['self_exec_reports'],
        isTrue,
      );
    });
  });
}
