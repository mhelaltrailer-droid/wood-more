import 'dart:convert';

import '../models/self_plan_model.dart';
import '../widgets/self_plan_location_picker.dart';
import 'work_plan_tracking_display.dart';

const String kSelfStatusFilterAll = 'all';
const String kSelfStatusFilterPending = 'pending';
const String kSelfStatusFilterConfirmed = 'confirmed';
const String kSelfStatusFilterCancelled = 'cancelled';

const Map<String, String> kSelfPlanStatusFilterLabels = {
  kSelfStatusFilterAll: 'الكل',
  kSelfStatusFilterPending: 'بانتظار الإجراء',
  kSelfStatusFilterConfirmed: 'تم التأكيد',
  kSelfStatusFilterCancelled: 'ملغي',
};

String selfPlanStatusDisplayLabel(String? status) {
  switch ((status ?? '').trim().toLowerCase()) {
    case 'pending':
      return 'بانتظار الإجراء';
    case 'confirmed':
      return 'تم التأكيد';
    case 'cancelled':
      return 'ملغي';
    default:
      final s = (status ?? '').trim();
      return s.isEmpty ? '—' : s;
  }
}

String selfPlanStagesText(List<Map<String, dynamic>> stages) {
  final names = <String>[];
  for (final s in stages) {
    final n = (s['phaseName'] ?? s['phase_name'] ?? s['name'] ?? '')
        .toString()
        .trim();
    if (n.isNotEmpty && !names.contains(n)) names.add(n);
  }
  return names.isEmpty ? '—' : names.join(' + ');
}

String selfPlanLocationText(Map<String, dynamic>? workLocation) {
  return SelfPlanLocationValue.fromJson(workLocation).displayLabel;
}

DateTime? selfPlanCreatedAtDate(String? createdAt) {
  if (createdAt == null || createdAt.trim().isEmpty) return null;
  return DateTime.tryParse(createdAt);
}

/// خلية «ما تم تنفيذه»: تاريخ حفظ الخطة + ملخص الخطة الأصلي (أو «لايوجد»).
ExecutedTodayCellContent selfPlanExecutedTodayCell(SelfPlanModel plan) {
  return executedTodayCellContent(
    planSavedAt: selfPlanCreatedAtDate(plan.createdAt),
    executedTodaySummary: plan.executedTodaySummary,
  );
}

String? selfPlanHoursWorkedLabel({
  required String? checkin,
  required String? checkout,
}) {
  final a = SelfPlanTimeUtils.toMinutes(checkin);
  final b = SelfPlanTimeUtils.toMinutes(checkout);
  if (a == null || b == null || b <= a) return null;
  final mins = b - a;
  final h = mins ~/ 60;
  final m = mins % 60;
  if (m == 0) return '$h';
  return '$h:${m.toString().padLeft(2, '0')}';
}

String selfPlanCombinedNotes({
  required String? planNotes,
  required String? executionNotes,
}) {
  final parts = <String>[];
  final p = (planNotes ?? '').trim();
  final e = (executionNotes ?? '').trim();
  if (p.isNotEmpty) parts.add(p);
  if (e.isNotEmpty && e != p) parts.add(e);
  return parts.isEmpty ? '—' : parts.join('\n——\n');
}

String _stableJson(dynamic v) {
  if (v == null) return '';
  if (v is String) return v.trim();
  if (v is num || v is bool) return v.toString();
  try {
    return jsonEncode(v);
  } catch (_) {
    return v.toString();
  }
}

bool _fieldChanged(dynamic original, dynamic edited) {
  return _stableJson(original) != _stableJson(edited);
}

/// حقول الخطة التي اختلفت في `editedPlan` عن الأصل.
List<String> selfPlanEditedFieldLabels(SelfPlanModel plan) {
  final edited = plan.execution?.editedPlan;
  if (edited == null || edited.isEmpty) return const [];

  final labels = <String>[];

  final editedWorker = edited['workerId'] ?? edited['worker_id'];
  if (editedWorker != null &&
      _fieldChanged(plan.workerId, editedWorker)) {
    labels.add('العامل');
  }

  final editedProjectName =
      (edited['projectName'] ?? edited['project_name'])?.toString().trim();
  final editedProjectId = edited['projectId'] ?? edited['project_id'];
  if ((editedProjectName != null &&
          _fieldChanged(plan.projectName ?? '', editedProjectName)) ||
      (editedProjectId != null &&
          _fieldChanged(plan.projectId, editedProjectId))) {
    labels.add('المشروع');
  }

  if (edited.containsKey('plannedCheckin') ||
      edited.containsKey('planned_checkin')) {
    final editedCheckin = SelfPlanTimeUtils.normalize(
      (edited['plannedCheckin'] ?? edited['planned_checkin'])?.toString(),
    );
    if (_fieldChanged(
      plan.plannedCheckin ?? '',
      editedCheckin ?? '',
    )) {
      labels.add('الحضور المخطط');
    }
  }

  if (edited.containsKey('workLocation') ||
      edited.containsKey('work_location')) {
    final loc = edited['workLocation'] ?? edited['work_location'];
    if (_fieldChanged(plan.workLocation, loc)) {
      labels.add('مكان العمل');
    }
  }

  if (edited.containsKey('stages') || edited.containsKey('stages_json')) {
    final stages = edited['stages'] ?? edited['stages_json'];
    if (_fieldChanged(plan.stages, stages)) {
      labels.add('المراحل');
    }
  }

  if (edited.containsKey('planDetails') ||
      edited.containsKey('plan_details')) {
    final details =
        (edited['planDetails'] ?? edited['plan_details'])?.toString() ?? '';
    if (_fieldChanged(plan.planDetails ?? '', details)) {
      labels.add('تفاصيل الخطة');
    }
  }

  if (edited.containsKey('notes')) {
    if (_fieldChanged(plan.notes ?? '', edited['notes']?.toString() ?? '')) {
      labels.add('ملاحظات الخطة');
    }
  }

  return labels;
}

/// نص عمود التنفيذ الفعلي مع علامة التعديل إن وُجدت.
String selfPlanActualExecutionDisplay(SelfPlanModel plan) {
  final summary = (plan.execution?.executedSummary ?? '').trim();
  final body = summary.isEmpty ? '—' : summary;
  final edited = selfPlanEditedFieldLabels(plan);
  if (edited.isEmpty) return body;
  return '$body\n(تم تعديل: ${edited.join('، ')})';
}

int selfPlanPhotoCount(SelfPlanModel plan) =>
    plan.execution?.photos.length ?? 0;
