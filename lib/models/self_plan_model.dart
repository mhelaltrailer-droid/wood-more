/// خطة عمل الذاتي + تنفيذها (إن وُجد).
class SelfPlanModel {
  final int id;
  final int workerId;
  final String? workerName;
  final String? workerSpecialty;
  final int? projectId;
  final String? projectName;
  final String planDate; // YYYY-MM-DD
  final String? plannedCheckin; // HH:mm
  final Map<String, dynamic>? workLocation;
  final List<Map<String, dynamic>> stages;
  final String? executedTodaySummary;
  final String? planDetails;
  final String? notes;
  final String status; // pending | confirmed | cancelled
  final String? cancelReason;
  final int? createdBy;
  final String? createdAt;
  final String? updatedAt;
  final SelfPlanExecutionModel? execution;

  const SelfPlanModel({
    required this.id,
    required this.workerId,
    this.workerName,
    this.workerSpecialty,
    this.projectId,
    this.projectName,
    required this.planDate,
    this.plannedCheckin,
    this.workLocation,
    this.stages = const [],
    this.executedTodaySummary,
    this.planDetails,
    this.notes,
    this.status = 'pending',
    this.cancelReason,
    this.createdBy,
    this.createdAt,
    this.updatedAt,
    this.execution,
  });

  bool get isPending => status == 'pending';
  bool get isConfirmed => status == 'confirmed';
  bool get isCancelled => status == 'cancelled';

  factory SelfPlanModel.fromMap(Map<String, dynamic> m) {
    int parseId(dynamic v) {
      if (v == null) return 0;
      if (v is int) return v;
      return int.tryParse(v.toString()) ?? 0;
    }

    int? parseOptId(dynamic v) {
      if (v == null || v.toString().trim().isEmpty) return null;
      if (v is int) return v;
      return int.tryParse(v.toString());
    }

    Map<String, dynamic>? loc;
    final rawLoc = m['workLocation'] ?? m['work_location'] ?? m['work_location_json'];
    if (rawLoc is Map) {
      loc = Map<String, dynamic>.from(rawLoc);
    } else if (rawLoc is String && rawLoc.trim().isNotEmpty) {
      // ignore: avoid_dynamic_calls — parse handled by caller if needed
    }

    final rawStages = m['stages'] ?? m['stages_json'] ?? const [];
    final stages = <Map<String, dynamic>>[];
    if (rawStages is List) {
      for (final e in rawStages) {
        if (e is Map) stages.add(Map<String, dynamic>.from(e));
      }
    }

    SelfPlanExecutionModel? exec;
    final rawExec = m['execution'];
    if (rawExec is Map) {
      exec = SelfPlanExecutionModel.fromMap(Map<String, dynamic>.from(rawExec));
    }

    return SelfPlanModel(
      id: parseId(m['id']),
      workerId: parseId(m['workerId'] ?? m['worker_id']),
      workerName: (m['workerName'] ?? m['worker_name'])?.toString(),
      workerSpecialty:
          (m['workerSpecialty'] ?? m['worker_specialty'])?.toString(),
      projectId: parseOptId(m['projectId'] ?? m['project_id']),
      projectName: (m['projectName'] ?? m['project_name'])?.toString(),
      planDate: () {
        final raw = (m['planDate'] ?? m['plan_date'] ?? '').toString();
        return raw.length >= 10 ? raw.substring(0, 10) : raw;
      }(),
      plannedCheckin: _sliceTime(m['plannedCheckin'] ?? m['planned_checkin']),
      workLocation: loc,
      stages: stages,
      executedTodaySummary:
          (m['executedTodaySummary'] ?? m['executed_today_summary'])
              ?.toString(),
      planDetails: (m['planDetails'] ?? m['plan_details'])?.toString(),
      notes: m['notes']?.toString(),
      status: (m['status'] ?? 'pending').toString(),
      cancelReason: (m['cancelReason'] ?? m['cancel_reason'])?.toString(),
      createdBy: parseOptId(m['createdBy'] ?? m['created_by']),
      createdAt: (m['createdAt'] ?? m['created_at'])?.toString(),
      updatedAt: (m['updatedAt'] ?? m['updated_at'])?.toString(),
      execution: exec,
    );
  }

  static String? _sliceTime(dynamic v) {
    if (v == null) return null;
    final s = v.toString().trim();
    if (s.isEmpty) return null;
    return s.length >= 5 ? s.substring(0, 5) : s;
  }
}

class SelfPlanExecutionModel {
  final int id;
  final int planId;
  final String? actualCheckin;
  final String? actualCheckout;
  final String? executedSummary;
  final Map<String, dynamic>? editedPlan;
  final List<SelfPlanPhoto> photos;
  final String? notes;
  final int? confirmedBy;
  final String? confirmedAt;

  const SelfPlanExecutionModel({
    required this.id,
    required this.planId,
    this.actualCheckin,
    this.actualCheckout,
    this.executedSummary,
    this.editedPlan,
    this.photos = const [],
    this.notes,
    this.confirmedBy,
    this.confirmedAt,
  });

  factory SelfPlanExecutionModel.fromMap(Map<String, dynamic> m) {
    int parseId(dynamic v) {
      if (v == null) return 0;
      if (v is int) return v;
      return int.tryParse(v.toString()) ?? 0;
    }

    int? parseOptId(dynamic v) {
      if (v == null || v.toString().trim().isEmpty) return null;
      if (v is int) return v;
      return int.tryParse(v.toString());
    }

    Map<String, dynamic>? edited;
    final rawEdited = m['editedPlan'] ?? m['edited_plan'] ?? m['edited_plan_json'];
    if (rawEdited is Map) {
      edited = Map<String, dynamic>.from(rawEdited);
    }

    final photos = <SelfPlanPhoto>[];
    final rawPhotos = m['photos'] ?? m['photos_json'] ?? const [];
    if (rawPhotos is List) {
      for (final e in rawPhotos) {
        if (e is String) {
          photos.add(SelfPlanPhoto(dataUrl: e));
        } else if (e is Map) {
          photos.add(SelfPlanPhoto.fromMap(Map<String, dynamic>.from(e)));
        }
      }
    }

    return SelfPlanExecutionModel(
      id: parseId(m['id']),
      planId: parseId(m['planId'] ?? m['plan_id']),
      actualCheckin: SelfPlanModel._sliceTime(
        m['actualCheckin'] ?? m['actual_checkin'],
      ),
      actualCheckout: SelfPlanModel._sliceTime(
        m['actualCheckout'] ?? m['actual_checkout'],
      ),
      executedSummary:
          (m['executedSummary'] ?? m['executed_summary'])?.toString(),
      editedPlan: edited,
      photos: photos,
      notes: m['notes']?.toString(),
      confirmedBy: parseOptId(m['confirmedBy'] ?? m['confirmed_by']),
      confirmedAt: (m['confirmedAt'] ?? m['confirmed_at'])?.toString(),
    );
  }
}

class SelfPlanPhoto {
  final String? dataUrl;
  final String? ref;
  final String? fileName;
  final String? mime;

  const SelfPlanPhoto({
    this.dataUrl,
    this.ref,
    this.fileName,
    this.mime,
  });

  factory SelfPlanPhoto.fromMap(Map<String, dynamic> m) {
    return SelfPlanPhoto(
      dataUrl: (m['dataUrl'] ?? m['data_url'])?.toString(),
      ref: (m['ref'] ?? m['storage_ref'])?.toString(),
      fileName: (m['fileName'] ?? m['file_name'])?.toString(),
      mime: (m['mime'] ?? m['mime_type'])?.toString(),
    );
  }

  Map<String, dynamic> toUploadMap() {
    final out = <String, dynamic>{};
    if (dataUrl != null && dataUrl!.isNotEmpty) out['dataUrl'] = dataUrl;
    if (ref != null && ref!.isNotEmpty) out['ref'] = ref;
    if (fileName != null) out['fileName'] = fileName;
    if (mime != null) out['mime'] = mime;
    return out;
  }
}

/// أدوات وقت HH:mm لخطط الذاتي (اختيار + إدخال يدوي).
class SelfPlanTimeUtils {
  static final RegExp hhmmRe = RegExp(r'^(\d{1,2}):(\d{2})$');

  static String? normalize(String? raw) {
    final s = (raw ?? '').trim();
    if (s.isEmpty) return null;
    final m = hhmmRe.firstMatch(s);
    if (m == null) return null;
    final h = int.tryParse(m.group(1)!);
    final min = int.tryParse(m.group(2)!);
    if (h == null || min == null || h < 0 || h > 23 || min < 0 || min > 59) {
      return null;
    }
    return '${h.toString().padLeft(2, '0')}:${min.toString().padLeft(2, '0')}';
  }

  static int? toMinutes(String? raw) {
    final n = normalize(raw);
    if (n == null) return null;
    final parts = n.split(':');
    return int.parse(parts[0]) * 60 + int.parse(parts[1]);
  }

  /// الانصراف بعد الحضور.
  static String? validateCheckoutAfterCheckin({
    required String? checkin,
    required String? checkout,
  }) {
    final cin = normalize(checkin);
    final cout = normalize(checkout);
    if (cout == null) return 'وقت الانصراف مطلوب';
    if (cin == null) return 'وقت الحضور غير صالح';
    final a = toMinutes(cin)!;
    final b = toMinutes(cout)!;
    if (b <= a) return 'وقت الانصراف يجب أن يكون بعد وقت الحضور';
    return null;
  }
}
