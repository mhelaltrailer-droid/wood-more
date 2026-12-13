import 'dart:convert';
import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import '../models/project_location_model.dart';
import '../models/project_model.dart';
import '../models/self_plan_model.dart';
import '../models/self_worker_model.dart';
import '../models/user_model.dart';
import '../models/work_phase_model.dart';
import '../services/api_storage_service.dart';
import '../services/storage_service.dart';
import '../utils/image_upload_compress.dart';
import '../utils/self_plan_dates.dart';
import '../widgets/self_plan_location_picker.dart';
import '../widgets/self_plan_stages_picker.dart';
import '../widgets/self_plan_time_field.dart';

/// خطة عمل اليوم (الذاتي): قائمة خطط بتاريخ التنفيذ + تأكيد/إلغاء.
class SelfTodayPlanScreen extends StatefulWidget {
  final UserModel currentUser;

  const SelfTodayPlanScreen({super.key, required this.currentUser});

  @override
  State<SelfTodayPlanScreen> createState() => _SelfTodayPlanScreenState();
}

class _SelfTodayPlanScreenState extends State<SelfTodayPlanScreen> {
  DateTime _selectedDate = selfPlanTodayOnly();
  List<SelfPlanModel> _plans = [];
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final db = getStorage();
    if (db is! ApiStorageService) {
      setState(() {
        _loading = false;
        _error = 'هذه الشاشة تتطلب الاتصال بالخادم (وضع API).';
      });
      return;
    }
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final list = await db.listSelfPlans(
        actorUserId: widget.currentUser.id,
        date: selfPlanFormatYmd(_selectedDate),
      );
      if (!mounted) return;
      setState(() {
        _plans = list;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = 'تعذر تحميل الخطط: $e';
      });
    }
  }

  Future<void> _pickDate() async {
    final picked = await showDatePicker(
      context: context,
      initialDate: _selectedDate,
      firstDate: selfPlanYesterdayOnly(),
      lastDate: selfPlanTomorrowOnly(),
    );
    if (picked == null) return;
    setState(() => _selectedDate = selfPlanDateOnly(picked));
    await _load();
  }

  String _dateHelper() {
    final t = selfPlanTodayOnly();
    if (_selectedDate == t) return 'اليوم';
    if (_selectedDate == selfPlanYesterdayOnly()) return 'أمس';
    if (_selectedDate == selfPlanTomorrowOnly()) return 'غدًا';
    return '';
  }

  Color _statusColor(String status) {
    switch (status) {
      case 'confirmed':
        return Colors.green.shade700;
      case 'cancelled':
        return Colors.red.shade700;
      default:
        return Colors.orange.shade800;
    }
  }

  String _statusLabel(String status) {
    switch (status) {
      case 'confirmed':
        return 'مؤكّد';
      case 'cancelled':
        return 'ملغى';
      default:
        return 'قيد الانتظار';
    }
  }

  Future<void> _openPlan(SelfPlanModel plan) async {
    final changed = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => SelfPlanDetailScreen(
          currentUser: widget.currentUser,
          planId: plan.id,
        ),
      ),
    );
    if (changed == true) await _load();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('خطة عمل اليوم (الذاتي)'),
        backgroundColor: const Color(0xFF1B5E20),
        foregroundColor: Colors.white,
      ),
      body: Column(
        children: [
          Material(
            elevation: 1,
            child: ListTile(
              title: Text(
                'تاريخ التنفيذ: ${selfPlanFormatYmd(_selectedDate)}',
                style: const TextStyle(fontWeight: FontWeight.w600),
              ),
              subtitle: Text(_dateHelper()),
              trailing: const Icon(Icons.calendar_today),
              onTap: _pickDate,
            ),
          ),
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : _error != null
                    ? Center(
                        child: Padding(
                          padding: const EdgeInsets.all(24),
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Text(_error!, textAlign: TextAlign.center),
                              const SizedBox(height: 12),
                              FilledButton(
                                onPressed: _load,
                                child: const Text('إعادة المحاولة'),
                              ),
                            ],
                          ),
                        ),
                      )
                    : _plans.isEmpty
                        ? const Center(child: Text('لا توجد خطط لهذا التاريخ'))
                        : RefreshIndicator(
                            onRefresh: _load,
                            child: ListView.separated(
                              padding: const EdgeInsets.all(16),
                              itemCount: _plans.length,
                              separatorBuilder: (_, __) =>
                                  const SizedBox(height: 10),
                              itemBuilder: (ctx, i) {
                                final p = _plans[i];
                                return Card(
                                  child: ListTile(
                                    title: Text(
                                      p.workerName == null
                                          ? 'عامل #${p.workerId}'
                                          : '${p.workerName} (${p.workerSpecialty ?? ''})',
                                    ),
                                    subtitle: Text(p.projectName ?? '—'),
                                    trailing: Container(
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 8,
                                        vertical: 4,
                                      ),
                                      decoration: BoxDecoration(
                                        color: _statusColor(p.status)
                                            .withValues(alpha: 0.12),
                                        borderRadius: BorderRadius.circular(8),
                                      ),
                                      child: Text(
                                        _statusLabel(p.status),
                                        style: TextStyle(
                                          color: _statusColor(p.status),
                                          fontWeight: FontWeight.w600,
                                          fontSize: 12,
                                        ),
                                      ),
                                    ),
                                    onTap: () => _openPlan(p),
                                  ),
                                );
                              },
                            ),
                          ),
          ),
        ],
      ),
    );
  }
}

class SelfPlanDetailScreen extends StatefulWidget {
  final UserModel currentUser;
  final int planId;

  const SelfPlanDetailScreen({
    super.key,
    required this.currentUser,
    required this.planId,
  });

  @override
  State<SelfPlanDetailScreen> createState() => _SelfPlanDetailScreenState();
}

class _LocalPhoto {
  final Uint8List bytes;
  final String fileName;
  final String mime;
  final String? existingRef;
  final String? existingDataUrl;

  _LocalPhoto({
    required this.bytes,
    required this.fileName,
    required this.mime,
    this.existingRef,
    this.existingDataUrl,
  });
}

class _SelfPlanDetailScreenState extends State<SelfPlanDetailScreen> {
  static final _otherProject = ProjectModel(id: 0, name: 'أخرى');

  final _formKey = GlobalKey<FormState>();
  final _picker = ImagePicker();

  SelfPlanModel? _plan;
  bool _loading = true;
  bool _busy = false;
  String? _error;
  bool _adminEditMode = false;

  List<SelfWorkerModel> _workers = [];
  List<ProjectModel> _projects = [];
  List<WorkPhaseModel> _phases = [];
  List<ProjectLocationModel> _locations = [];

  int? _workerId;
  int? _projectId;
  final _otherProjectName = TextEditingController();
  final _plannedCheckin = TextEditingController();
  final _actualCheckin = TextEditingController();
  final _actualCheckout = TextEditingController();
  final _planDetails = TextEditingController();
  final _executedSummary = TextEditingController();
  final _notes = TextEditingController();
  SelfPlanLocationValue _location =
      const SelfPlanLocationValue(mode: 'structure');
  List<Map<String, dynamic>> _stages = [];
  final List<_LocalPhoto> _photos = [];

  bool get _canExecute => widget.currentUser.isGeneralSupervisor;
  bool get _isMainAdmin => widget.currentUser.isPrimaryAppAdmin;

  bool get _isReadOnly {
    final p = _plan;
    if (p == null) return true;
    if (_adminEditMode && _isMainAdmin && p.isConfirmed) return false;
    if (p.isConfirmed || p.isCancelled) return true;
    return !_canExecute;
  }

  bool get _showExecutionFields {
    final p = _plan;
    if (p == null) return false;
    if (p.isPending && _canExecute) return true;
    if (p.isConfirmed) return true;
    return false;
  }

  @override
  void initState() {
    super.initState();
    _bootstrap();
  }

  @override
  void dispose() {
    _otherProjectName.dispose();
    _plannedCheckin.dispose();
    _actualCheckin.dispose();
    _actualCheckout.dispose();
    _planDetails.dispose();
    _executedSummary.dispose();
    _notes.dispose();
    super.dispose();
  }

  Future<void> _bootstrap() async {
    final db = getStorage();
    if (db is! ApiStorageService) {
      setState(() {
        _loading = false;
        _error = 'هذه الشاشة تتطلب الاتصال بالخادم (وضع API).';
      });
      return;
    }
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final plan = await db.getSelfPlan(
        actorUserId: widget.currentUser.id,
        id: widget.planId,
      );
      final workers = await db.listSelfWorkers(
        actorUserId: widget.currentUser.id,
      );
      final projects = await db.getProjects();
      final phases = await db.getWorkPhases();
      await _applyPlan(plan, workers, projects, phases);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = 'تعذر التحميل: $e';
      });
    }
  }

  Future<void> _applyPlan(
    SelfPlanModel plan,
    List<SelfWorkerModel> workers,
    List<ProjectModel> projects,
    List<WorkPhaseModel> phases,
  ) async {
    final edited = plan.execution?.editedPlan;
    final workerId = (edited?['workerId'] as num?)?.toInt() ?? plan.workerId;
    final projectId = (edited?['projectId'] as num?)?.toInt() ?? plan.projectId;
    final projectName =
        (edited?['projectName'] ?? plan.projectName)?.toString() ?? '';
    final planned =
        (edited?['plannedCheckin'] ?? plan.plannedCheckin)?.toString() ??
            '09:00';
    final locMap = edited?['workLocation'] is Map
        ? Map<String, dynamic>.from(edited!['workLocation'] as Map)
        : plan.workLocation;
    final stagesRaw = edited?['stages'] ?? plan.stages;
    final stages = <Map<String, dynamic>>[];
    if (stagesRaw is List) {
      for (final e in stagesRaw) {
        if (e is Map) stages.add(Map<String, dynamic>.from(e));
      }
    }

    var locs = <ProjectLocationModel>[];
    if (projectId != null && projectId > 0) {
      try {
        locs = await getStorage().getProjectLocations(projectId);
      } catch (_) {}
    }

    final photos = <_LocalPhoto>[];
    for (final ph in plan.execution?.photos ?? const <SelfPlanPhoto>[]) {
      final dataUrl = ph.dataUrl;
      if (dataUrl == null || !dataUrl.contains(',')) continue;
      final b64 = dataUrl.split(',').last;
      try {
        final bytes = base64Decode(b64);
        photos.add(
          _LocalPhoto(
            bytes: bytes,
            fileName: ph.fileName ?? 'photo.jpg',
            mime: ph.mime ?? 'image/jpeg',
            existingRef: ph.ref,
            existingDataUrl: dataUrl,
          ),
        );
      } catch (_) {}
    }

    if (!mounted) return;
    setState(() {
      _plan = plan;
      _workers = workers;
      _projects = projects;
      _phases = phases;
      _locations = locs;
      _workerId = workerId;
      _projectId = (projectName.startsWith('أخرى') || projectId == null)
          ? 0
          : projectId;
      if (_projectId == 0 && projectName.startsWith('أخرى')) {
        final m = RegExp(r'أخرى\s*\((.*)\)').firstMatch(projectName);
        _otherProjectName.text = m?.group(1)?.trim() ?? '';
      } else {
        _otherProjectName.clear();
      }
      _plannedCheckin.text = SelfPlanTimeUtils.normalize(planned) ?? '09:00';
      _actualCheckin.text = SelfPlanTimeUtils.normalize(
            plan.execution?.actualCheckin,
          ) ??
          (SelfPlanTimeUtils.normalize(planned) ?? '09:00');
      _actualCheckout.text =
          SelfPlanTimeUtils.normalize(plan.execution?.actualCheckout) ?? '';
      _planDetails.text =
          (edited?['planDetails'] ?? plan.planDetails)?.toString() ?? '';
      _executedSummary.text = plan.execution?.executedSummary ??
          plan.executedTodaySummary ??
          '';
      _notes.text = plan.execution?.notes ?? plan.notes ?? '';
      _location = SelfPlanLocationValue.fromJson(locMap);
      _stages = stages;
      _photos
        ..clear()
        ..addAll(photos);
      _loading = false;
      _adminEditMode = false;
    });
  }

  List<ProjectModel> get _projectItems {
    final list = _projects.where((p) => p.name != 'أخرى').toList();
    list.add(_otherProject);
    return list;
  }

  Future<void> _onProjectIdChanged(int? id) async {
    setState(() {
      _projectId = id;
      _location = const SelfPlanLocationValue(mode: 'structure');
      _locations = [];
    });
    if (id == null || id <= 0) return;
    try {
      final locs = await getStorage().getProjectLocations(id);
      if (!mounted) return;
      setState(() {
        _locations = locs;
        if (locs.isEmpty) {
          _location = const SelfPlanLocationValue(mode: 'manual');
        }
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _location = const SelfPlanLocationValue(mode: 'manual');
      });
    }
  }

  String _resolveProjectName() {
    if (_projectId == 0) {
      return 'أخرى (${_otherProjectName.text.trim()})';
    }
    for (final p in _projects) {
      if (p.id == _projectId) return p.name;
    }
    return _plan?.projectName ?? '';
  }

  Map<String, dynamic> _editedPlanBody() {
    final isOther = _projectId == 0;
    return {
      'workerId': _workerId,
      'projectId': isOther ? null : _projectId,
      'projectName': _resolveProjectName(),
      'plannedCheckin': _plannedCheckin.text.trim(),
      'workLocation': _location.toJson(),
      'stages': _stages,
      'planDetails': _planDetails.text.trim(),
      'notes': _notes.text.trim().isEmpty ? null : _notes.text.trim(),
    };
  }

  List<Map<String, dynamic>> _photosPayload() {
    return _photos.map((p) {
      if (p.existingRef != null &&
          p.existingDataUrl != null &&
          p.existingRef!.isNotEmpty) {
        return {
          'ref': p.existingRef,
          'fileName': p.fileName,
          'mime': p.mime,
        };
      }
      final dataUrl =
          'data:${p.mime};base64,${base64Encode(p.bytes)}';
      return {
        'dataUrl': dataUrl,
        'fileName': p.fileName,
        'mime': p.mime,
      };
    }).toList();
  }

  Future<void> _addPhotoFromCamera() async {
    if (_photos.length >= 5) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('حد أقصى 5 صور')),
      );
      return;
    }
    try {
      final shot = await _picker.pickImage(
        source: ImageSource.camera,
        imageQuality: 85,
        maxWidth: 2000,
      );
      if (shot == null) return;
      final bytes = await shot.readAsBytes();
      if (bytes.isEmpty) return;
      final prep = prepareImageForUpload(
        bytes: bytes,
        fileName: shot.name.isNotEmpty ? shot.name : 'camera.jpg',
      );
      setState(() {
        _photos.add(
          _LocalPhoto(
            bytes: prep.bytes,
            fileName: prep.fileName,
            mime: prep.mime,
          ),
        );
      });
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            kIsWeb
                ? 'الكاميرا غير متاحة أو مرفوضة في هذا المتصفح. استخدم المعرض.'
                : 'تعذر فتح الكاميرا: $e',
          ),
          backgroundColor: Colors.orange,
        ),
      );
    }
  }

  Future<void> _addPhotoFromGallery() async {
    if (_photos.length >= 5) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('حد أقصى 5 صور')),
      );
      return;
    }
    try {
      final result = await FilePicker.pickFiles(
        allowMultiple: true,
        type: FileType.image,
        withData: true,
      );
      if (result == null) return;
      final remaining = 5 - _photos.length;
      var added = 0;
      for (final f in result.files) {
        if (added >= remaining) break;
        final bytes = f.bytes;
        if (bytes == null || bytes.isEmpty) continue;
        final prep = prepareImageForUpload(bytes: bytes, fileName: f.name);
        _photos.add(
          _LocalPhoto(
            bytes: prep.bytes,
            fileName: prep.fileName,
            mime: prep.mime,
          ),
        );
        added++;
      }
      setState(() {});
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('تعذر اختيار الصور: $e')),
      );
    }
  }

  void _viewPhoto(_LocalPhoto photo) {
    showDialog<void>(
      context: context,
      builder: (ctx) => Dialog(
        child: InteractiveViewer(
          child: Image.memory(photo.bytes, fit: BoxFit.contain),
        ),
      ),
    );
  }

  Future<void> _confirm() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    final timeErr = SelfPlanTimeUtils.validateCheckoutAfterCheckin(
      checkin: _actualCheckin.text,
      checkout: _actualCheckout.text,
    );
    if (timeErr != null) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(timeErr), backgroundColor: Colors.red),
      );
      return;
    }
    if (_executedSummary.text.trim().isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('ما تم تنفيذه اليوم مطلوب')),
      );
      return;
    }
    final db = getStorage();
    if (db is! ApiStorageService) return;
    setState(() => _busy = true);
    try {
      final body = {
        ..._editedPlanBody(),
        'editedPlan': _editedPlanBody(),
        'actualCheckin': _actualCheckin.text.trim(),
        'actualCheckout': _actualCheckout.text.trim(),
        'executedSummary': _executedSummary.text.trim(),
        'notes': _notes.text.trim().isEmpty ? null : _notes.text.trim(),
        'photos': _photosPayload(),
      };
      await db.confirmSelfPlan(
        actorUserId: widget.currentUser.id,
        id: widget.planId,
        body: body,
      );
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('تم التأكيد والإرسال')),
      );
      Navigator.of(context).pop(true);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('تعذر التأكيد: $e'),
          backgroundColor: Colors.red,
        ),
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _cancelPlan() async {
    final reasonCtrl = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('إلغاء الخطة'),
        content: TextField(
          controller: reasonCtrl,
          decoration: const InputDecoration(
            labelText: 'سبب الإلغاء *',
            border: OutlineInputBorder(),
          ),
          maxLines: 3,
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('رجوع'),
          ),
          FilledButton(
            onPressed: () {
              if (reasonCtrl.text.trim().isEmpty) return;
              Navigator.pop(ctx, true);
            },
            child: const Text('تأكيد الإلغاء'),
          ),
        ],
      ),
    );
    final reason = reasonCtrl.text.trim();
    reasonCtrl.dispose();
    if (ok != true || reason.isEmpty) return;
    final db = getStorage();
    if (db is! ApiStorageService) return;
    setState(() => _busy = true);
    try {
      await db.cancelSelfPlan(
        actorUserId: widget.currentUser.id,
        id: widget.planId,
        cancelReason: reason,
      );
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('تم إلغاء الخطة')),
      );
      Navigator.of(context).pop(true);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('تعذر الإلغاء: $e'),
          backgroundColor: Colors.red,
        ),
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _adminSaveExecution() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    final timeErr = SelfPlanTimeUtils.validateCheckoutAfterCheckin(
      checkin: _actualCheckin.text,
      checkout: _actualCheckout.text,
    );
    if (timeErr != null) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(timeErr), backgroundColor: Colors.red),
      );
      return;
    }
    final db = getStorage();
    if (db is! ApiStorageService) return;
    setState(() => _busy = true);
    try {
      final body = {
        ..._editedPlanBody(),
        'editedPlan': _editedPlanBody(),
        'actualCheckin': _actualCheckin.text.trim(),
        'actualCheckout': _actualCheckout.text.trim(),
        'executedSummary': _executedSummary.text.trim(),
        'notes': _notes.text.trim().isEmpty ? null : _notes.text.trim(),
        'photos': _photosPayload(),
      };
      await db.updateSelfPlanExecution(
        actorUserId: widget.currentUser.id,
        id: widget.planId,
        body: body,
      );
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('تم حفظ التعديل')),
      );
      Navigator.of(context).pop(true);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('تعذر الحفظ: $e'),
          backgroundColor: Colors.red,
        ),
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _adminDelete() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('حذف الخطة'),
        content: const Text('هل تريد حذف هذه الخطة نهائيًا؟'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('رجوع'),
          ),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: Colors.red),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('حذف'),
          ),
        ],
      ),
    );
    if (ok != true) return;
    final db = getStorage();
    if (db is! ApiStorageService) return;
    setState(() => _busy = true);
    try {
      await db.deleteSelfPlan(
        actorUserId: widget.currentUser.id,
        id: widget.planId,
      );
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('تم حذف الخطة')),
      );
      Navigator.of(context).pop(true);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('تعذر الحذف: $e'),
          backgroundColor: Colors.red,
        ),
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final plan = _plan;
    return Scaffold(
      appBar: AppBar(
        title: const Text('تفاصيل خطة الذاتي'),
        backgroundColor: const Color(0xFF1B5E20),
        foregroundColor: Colors.white,
        actions: [
          if (_isMainAdmin && plan != null) ...[
            if (plan.isConfirmed && !_adminEditMode)
              IconButton(
                tooltip: 'تعديل',
                onPressed: _busy
                    ? null
                    : () => setState(() => _adminEditMode = true),
                icon: const Icon(Icons.edit),
              ),
            IconButton(
              tooltip: 'حذف',
              onPressed: _busy ? null : _adminDelete,
              icon: const Icon(Icons.delete_forever),
            ),
          ],
        ],
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : _error != null
              ? Center(child: Text(_error!))
              : Form(
                  key: _formKey,
                  child: ListView(
                    padding: const EdgeInsets.all(16),
                    children: [
                      if (plan?.isCancelled == true) ...[
                        Text(
                          'ملغاة — السبب: ${plan?.cancelReason ?? '—'}',
                          style: TextStyle(color: Colors.red.shade700),
                        ),
                        const SizedBox(height: 12),
                      ],
                      if (plan != null)
                        Text(
                          'تاريخ التنفيذ: ${plan.planDate}',
                          style: const TextStyle(fontWeight: FontWeight.w600),
                        ),
                      if (plan?.executedTodaySummary != null &&
                          plan!.executedTodaySummary!.trim().isNotEmpty) ...[
                        const SizedBox(height: 8),
                        Text(
                          'أُنشئت: ${plan.createdAt ?? '—'}',
                          style: TextStyle(
                            color: Colors.grey.shade700,
                            fontSize: 12,
                          ),
                        ),
                        const SizedBox(height: 4),
                        Text(
                          'ملخص ما تم تنفيذه عند الإنشاء:\n${plan.executedTodaySummary}',
                          style: TextStyle(color: Colors.grey.shade800),
                        ),
                      ],
                      const SizedBox(height: 16),
                      DropdownButtonFormField<int>(
                        value: _workerId,
                        isExpanded: true,
                        decoration: const InputDecoration(
                          labelText: 'العامل *',
                          border: OutlineInputBorder(),
                          isDense: true,
                        ),
                        items: [
                          for (final w in _workers)
                            DropdownMenuItem(
                              value: w.id,
                              child: Text(
                                '${w.name} (${w.specialty})',
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                        ],
                        onChanged: _isReadOnly || _busy
                            ? null
                            : (id) => setState(() => _workerId = id),
                      ),
                      const SizedBox(height: 12),
                      DropdownButtonFormField<int>(
                        value: _projectId,
                        isExpanded: true,
                        decoration: const InputDecoration(
                          labelText: 'المشروع *',
                          border: OutlineInputBorder(),
                          isDense: true,
                        ),
                        items: [
                          for (final p in _projectItems)
                            DropdownMenuItem(
                              value: p.id,
                              child: Text(
                                p.name,
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                        ],
                        onChanged: _isReadOnly || _busy
                            ? null
                            : _onProjectIdChanged,
                      ),
                      if (_projectId == 0) ...[
                        const SizedBox(height: 12),
                        TextFormField(
                          controller: _otherProjectName,
                          enabled: !_isReadOnly && !_busy,
                          decoration: const InputDecoration(
                            labelText: 'اسم المشروع (أخرى) *',
                            border: OutlineInputBorder(),
                            isDense: true,
                          ),
                          validator: (v) {
                            if (_projectId != 0) return null;
                            return (v == null || v.trim().isEmpty)
                                ? 'مطلوب'
                                : null;
                          },
                        ),
                      ],
                      const SizedBox(height: 12),
                      SelfPlanTimeField(
                        label: 'وقت الحضور المخطط',
                        controller: _plannedCheckin,
                        enabled: !_isReadOnly && !_busy,
                      ),
                      const SizedBox(height: 12),
                      SelfPlanLocationPicker(
                        locations: _locations,
                        value: _location,
                        enabled: !_isReadOnly && !_busy,
                        onChanged: (v) => setState(() => _location = v),
                      ),
                      const SizedBox(height: 12),
                      SelfPlanStagesPicker(
                        phases: _phases,
                        selected: _stages,
                        enabled: !_isReadOnly && !_busy,
                        onChanged: (s) => setState(() => _stages = s),
                      ),
                      const SizedBox(height: 12),
                      TextFormField(
                        controller: _planDetails,
                        enabled: !_isReadOnly && !_busy,
                        maxLines: 3,
                        decoration: const InputDecoration(
                          labelText: 'تفاصيل خطة العمل *',
                          border: OutlineInputBorder(),
                          alignLabelWithHint: true,
                        ),
                        validator: (v) =>
                            (v == null || v.trim().isEmpty) ? 'مطلوب' : null,
                      ),
                      if (_showExecutionFields) ...[
                        const SizedBox(height: 20),
                        const Divider(),
                        const SizedBox(height: 8),
                        Text(
                          'التنفيذ',
                          style: Theme.of(context).textTheme.titleMedium,
                        ),
                        const SizedBox(height: 12),
                        SelfPlanTimeField(
                          label: 'وقت الحضور الفعلي',
                          controller: _actualCheckin,
                          enabled: !_isReadOnly && !_busy,
                          requiredField: true,
                        ),
                        const SizedBox(height: 12),
                        SelfPlanTimeField(
                          label: 'وقت الانصراف',
                          controller: _actualCheckout,
                          enabled: !_isReadOnly && !_busy,
                          requiredField: true,
                        ),
                        const SizedBox(height: 12),
                        TextFormField(
                          controller: _executedSummary,
                          enabled: !_isReadOnly && !_busy,
                          maxLines: 3,
                          decoration: const InputDecoration(
                            labelText: 'ما تم تنفيذه اليوم *',
                            border: OutlineInputBorder(),
                            alignLabelWithHint: true,
                          ),
                          validator: (v) =>
                              (v == null || v.trim().isEmpty) ? 'مطلوب' : null,
                        ),
                        const SizedBox(height: 12),
                        Text(
                          'صور التنفيذ (حتى 5)',
                          style: Theme.of(context).textTheme.titleSmall,
                        ),
                        const SizedBox(height: 8),
                        if (!_isReadOnly)
                          Row(
                            children: [
                              OutlinedButton.icon(
                                onPressed: _busy ? null : _addPhotoFromCamera,
                                icon: const Icon(Icons.photo_camera),
                                label: const Text('كاميرا'),
                              ),
                              const SizedBox(width: 8),
                              OutlinedButton.icon(
                                onPressed: _busy ? null : _addPhotoFromGallery,
                                icon: const Icon(Icons.photo_library),
                                label: const Text('معرض'),
                              ),
                            ],
                          ),
                        if (_photos.isNotEmpty) ...[
                          const SizedBox(height: 8),
                          SizedBox(
                            height: 96,
                            child: ListView.separated(
                              scrollDirection: Axis.horizontal,
                              itemCount: _photos.length,
                              separatorBuilder: (_, __) =>
                                  const SizedBox(width: 8),
                              itemBuilder: (ctx, i) {
                                final ph = _photos[i];
                                return Stack(
                                  children: [
                                    GestureDetector(
                                      onTap: () => _viewPhoto(ph),
                                      child: ClipRRect(
                                        borderRadius: BorderRadius.circular(8),
                                        child: Image.memory(
                                          ph.bytes,
                                          width: 96,
                                          height: 96,
                                          fit: BoxFit.cover,
                                        ),
                                      ),
                                    ),
                                    if (!_isReadOnly)
                                      Positioned(
                                        top: 0,
                                        left: 0,
                                        child: IconButton(
                                          visualDensity: VisualDensity.compact,
                                          style: IconButton.styleFrom(
                                            backgroundColor: Colors.black54,
                                            foregroundColor: Colors.white,
                                          ),
                                          icon: const Icon(Icons.close, size: 16),
                                          onPressed: () => setState(
                                            () => _photos.removeAt(i),
                                          ),
                                        ),
                                      ),
                                  ],
                                );
                              },
                            ),
                          ),
                        ],
                        const SizedBox(height: 12),
                        TextFormField(
                          controller: _notes,
                          enabled: !_isReadOnly && !_busy,
                          maxLines: 2,
                          decoration: const InputDecoration(
                            labelText: 'ملاحظات',
                            border: OutlineInputBorder(),
                            alignLabelWithHint: true,
                          ),
                        ),
                      ],
                      const SizedBox(height: 24),
                      if (plan?.isPending == true && _canExecute) ...[
                        FilledButton(
                          onPressed: _busy ? null : _confirm,
                          style: FilledButton.styleFrom(
                            backgroundColor: const Color(0xFF1B5E20),
                            minimumSize: const Size.fromHeight(48),
                          ),
                          child: _busy
                              ? const SizedBox(
                                  width: 22,
                                  height: 22,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                    color: Colors.white,
                                  ),
                                )
                              : const Text('تأكيد وإرسال'),
                        ),
                        const SizedBox(height: 12),
                        OutlinedButton(
                          onPressed: _busy ? null : _cancelPlan,
                          style: OutlinedButton.styleFrom(
                            foregroundColor: Colors.red,
                            minimumSize: const Size.fromHeight(48),
                          ),
                          child: const Text('إلغاء'),
                        ),
                      ],
                      if (_adminEditMode && _isMainAdmin) ...[
                        FilledButton(
                          onPressed: _busy ? null : _adminSaveExecution,
                          style: FilledButton.styleFrom(
                            minimumSize: const Size.fromHeight(48),
                          ),
                          child: const Text('حفظ التعديل'),
                        ),
                        const SizedBox(height: 8),
                        TextButton(
                          onPressed: _busy
                              ? null
                              : () => setState(() => _adminEditMode = false),
                          child: const Text('إلغاء التعديل'),
                        ),
                      ],
                    ],
                  ),
                ),
    );
  }
}
