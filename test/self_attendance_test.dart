import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:wood_and_more_app/models/project_location_model.dart';
import 'package:wood_and_more_app/models/self_attendance_model.dart';
import 'package:wood_and_more_app/services/icon_visibility_service.dart';
import 'package:wood_and_more_app/widgets/self_plan_location_picker.dart';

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

    test('present without checkout is shown as not checked out yet', () {
      final row = SelfAttendanceModel.fromMap({
        'workerId': 5,
        'attendanceDate': '2026-12-28',
        'status': 'present',
        'actualCheckin': '08:00',
      });

      expect(row.displayStatusLabel, 'حاضر — لم ينصرف بعد');
      expect(row.totalHoursLabel, '—');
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

  group('attendance workplace picker', () {
    testWidgets('project structure hides manual toggle', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SelfPlanLocationPicker(
              locations: const [
                ProjectLocationModel(
                  id: 1,
                  projectId: 2,
                  name: 'Zone A',
                  type: 'folder',
                ),
              ],
              value: const SelfPlanLocationValue(mode: 'structure'),
              allowManualToggle: false,
              onChanged: (_) {},
            ),
          ),
        ),
      );

      expect(find.byType(SegmentedButton<String>), findsNothing);
      expect(find.text('موقع المشروع (المستوى 1)'), findsOneWidget);
    });

    testWidgets('project without structure uses manual workplace',
        (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SelfPlanLocationPicker(
              locations: const [],
              value: const SelfPlanLocationValue(
                mode: 'manual',
                manualText: '',
              ),
              allowManualToggle: false,
              onChanged: (_) {},
            ),
          ),
        ),
      );

      expect(find.byType(SegmentedButton<String>), findsNothing);
      expect(find.byType(TextField), findsOneWidget);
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
