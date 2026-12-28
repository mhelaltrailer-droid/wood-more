import 'self_plan_model.dart';

class SelfAttendanceModel {
  final int? id;
  final int workerId;
  final String? workerName;
  final String? workerSpecialty;
  final bool workerIsActive;
  final String attendanceDate;
  final String? status; // present | absent | leave | null (not recorded)
  final int? projectId;
  final String? projectName;
  final String? workLocation;
  final String? plannedCheckin;
  final String? actualCheckin;
  final String? actualCheckout;
  final int? totalMinutes;
  final int? lateMinutes;
  final String? notes;
  final bool hasPlan;

  const SelfAttendanceModel({
    this.id,
    required this.workerId,
    this.workerName,
    this.workerSpecialty,
    this.workerIsActive = true,
    required this.attendanceDate,
    this.status,
    this.projectId,
    this.projectName,
    this.workLocation,
    this.plannedCheckin,
    this.actualCheckin,
    this.actualCheckout,
    this.totalMinutes,
    this.lateMinutes,
    this.notes,
    this.hasPlan = false,
  });

  factory SelfAttendanceModel.fromMap(Map<String, dynamic> m) {
    int? parseOptInt(dynamic v) {
      if (v == null || v.toString().trim().isEmpty) return null;
      if (v is int) return v;
      return int.tryParse(v.toString());
    }

    String? text(dynamic v) {
      final s = v?.toString().trim();
      return s == null || s.isEmpty ? null : s;
    }

    String? time(dynamic v) => SelfPlanTimeUtils.normalize(v?.toString());

    final checkin = time(m['actualCheckin'] ?? m['actual_checkin']);
    final checkout = time(m['actualCheckout'] ?? m['actual_checkout']);
    final planned = time(m['plannedCheckin'] ?? m['planned_checkin']);
    final checkinMins = SelfPlanTimeUtils.toMinutes(checkin);
    final checkoutMins = SelfPlanTimeUtils.toMinutes(checkout);
    final plannedMins = SelfPlanTimeUtils.toMinutes(planned);

    return SelfAttendanceModel(
      id: parseOptInt(m['id']),
      workerId: parseOptInt(m['workerId'] ?? m['worker_id']) ?? 0,
      workerName: text(m['workerName'] ?? m['worker_name']),
      workerSpecialty: text(m['workerSpecialty'] ?? m['worker_specialty']),
      workerIsActive: m['workerIsActive'] == true ||
          m['worker_is_active'] == true ||
          m['workerIsActive'] == 1 ||
          m['worker_is_active'] == 1,
      attendanceDate:
          (m['attendanceDate'] ?? m['attendance_date'] ?? '').toString().length >= 10
              ? (m['attendanceDate'] ?? m['attendance_date']).toString().substring(0, 10)
              : (m['attendanceDate'] ?? m['attendance_date'] ?? '').toString(),
      status: text(m['status']),
      projectId: parseOptInt(m['projectId'] ?? m['project_id']),
      projectName: text(m['projectName'] ?? m['project_name']),
      workLocation: text(m['workLocation'] ?? m['work_location']),
      plannedCheckin: planned,
      actualCheckin: checkin,
      actualCheckout: checkout,
      totalMinutes: parseOptInt(m['totalMinutes'] ?? m['total_minutes']) ??
          (checkinMins != null && checkoutMins != null && checkoutMins > checkinMins
              ? checkoutMins - checkinMins
              : null),
      lateMinutes: parseOptInt(m['lateMinutes'] ?? m['late_minutes']) ??
          (checkinMins != null && plannedMins != null
              ? (checkinMins > plannedMins ? checkinMins - plannedMins : 0)
              : null),
      notes: text(m['notes']),
      hasPlan: m['hasPlan'] == true || m['has_plan'] == true,
    );
  }

  String get statusLabel => selfAttendanceStatusLabel(status);

  String get displayStatusLabel {
    if (status == 'present' && actualCheckout == null) {
      return 'حاضر — لم ينصرف بعد';
    }
    return statusLabel;
  }

  String get totalHoursLabel => formatSelfAttendanceMinutes(totalMinutes);

  String get lateLabel {
    if (lateMinutes == null) return '—';
    if (lateMinutes == 0) return 'في الموعد';
    return formatSelfAttendanceMinutes(lateMinutes);
  }
}

String selfAttendanceStatusLabel(String? status) {
  switch ((status ?? '').trim().toLowerCase()) {
    case 'present':
      return 'حاضر';
    case 'absent':
      return 'غائب';
    case 'leave':
      return 'إجازة';
    default:
      return 'لم يُسجَّل';
  }
}

String formatSelfAttendanceMinutes(int? minutes) {
  if (minutes == null || minutes < 0) return '—';
  final h = minutes ~/ 60;
  final m = minutes % 60;
  if (h == 0) return '$m دقيقة';
  if (m == 0) return '$h ساعة';
  return '$h:${m.toString().padLeft(2, '0')}';
}
