import 'package:flutter_test/flutter_test.dart';
import 'package:wood_and_more_app/models/self_plan_model.dart';

void main() {
  group('SelfPlanTimeUtils', () {
    test('normalize pads and validates HH:mm', () {
      expect(SelfPlanTimeUtils.normalize('9:05'), '09:05');
      expect(SelfPlanTimeUtils.normalize('09:00'), '09:00');
      expect(SelfPlanTimeUtils.normalize('23:59'), '23:59');
      expect(SelfPlanTimeUtils.normalize('24:00'), isNull);
      expect(SelfPlanTimeUtils.normalize('9:5'), isNull);
      expect(SelfPlanTimeUtils.normalize(''), isNull);
    });

    test('checkout must be after checkin', () {
      expect(
        SelfPlanTimeUtils.validateCheckoutAfterCheckin(
          checkin: '09:00',
          checkout: '17:30',
        ),
        isNull,
      );
      expect(
        SelfPlanTimeUtils.validateCheckoutAfterCheckin(
          checkin: '09:00',
          checkout: '09:00',
        ),
        'وقت الانصراف يجب أن يكون بعد وقت الحضور',
      );
      expect(
        SelfPlanTimeUtils.validateCheckoutAfterCheckin(
          checkin: '09:00',
          checkout: '',
        ),
        'وقت الانصراف مطلوب',
      );
    });
  });

  group('SelfPlanModel', () {
    test('fromMap parses camelCase and snake_case', () {
      final a = SelfPlanModel.fromMap({
        'id': 1,
        'workerId': 2,
        'workerName': 'عامل',
        'workerSpecialty': 'HDF',
        'projectId': 3,
        'projectName': 'مشروع',
        'planDate': '2026-12-14',
        'plannedCheckin': '09:00:00',
        'stages': [
          {'phaseId': 1, 'phaseName': 'دهان'},
        ],
        'status': 'pending',
        'executedTodaySummary': 'تم',
        'planDetails': 'خطة',
      });
      expect(a.id, 1);
      expect(a.workerId, 2);
      expect(a.plannedCheckin, '09:00');
      expect(a.stages.length, 1);
      expect(a.isPending, isTrue);

      final b = SelfPlanModel.fromMap({
        'id': '5',
        'worker_id': '6',
        'plan_date': '2026-12-15T00:00:00.000Z',
        'planned_checkin': '10:15',
        'status': 'confirmed',
        'execution': {
          'id': 9,
          'plan_id': 5,
          'actual_checkin': '10:20',
          'actual_checkout': '16:00',
          'executed_summary': 'نفّذ',
          'photos': [
            {'dataUrl': 'data:image/jpeg;base64,abc', 'fileName': 'a.jpg'},
          ],
        },
      });
      expect(b.id, 5);
      expect(b.planDate, '2026-12-15');
      expect(b.isConfirmed, isTrue);
      expect(b.execution?.actualCheckout, '16:00');
      expect(b.execution?.photos.length, 1);
    });
  });
}
