import 'package:flutter/material.dart';

import '../models/project_model.dart';
import '../models/self_attendance_model.dart';
import '../models/self_plan_model.dart';
import '../models/user_model.dart';
import '../services/api_storage_service.dart';
import '../services/storage_service.dart';
import '../utils/self_plan_dates.dart';
import '../widgets/self_plan_time_field.dart';

class _AttendanceCardState {
  final SelfAttendanceModel record;
  String? status;
  int? projectId;
  final otherProjectName = TextEditingController();
  final workLocation = TextEditingController();
  final checkin = TextEditingController();
  final checkout = TextEditingController();
  final notes = TextEditingController();

  _AttendanceCardState(this.record)
      : status = record.status,
        projectId = record.projectId {
    workLocation.text = record.workLocation ?? '';
    checkin.text = record.actualCheckin ?? record.plannedCheckin ?? '';
    checkout.text = record.actualCheckout ?? '';
    notes.text = record.notes ?? '';
    if (record.projectId == null &&
        (record.projectName ?? '').trim().isNotEmpty) {
      projectId = 0;
      otherProjectName.text = record.projectName!.trim();
    }
  }

  void dispose() {
    otherProjectName.dispose();
    workLocation.dispose();
    checkin.dispose();
    checkout.dispose();
    notes.dispose();
  }
}

/// إدخال حضور وانصراف عمال الذاتي — المشرف العام، والمسؤول الأساسي للأيام الأقدم.
class SelfAttendanceEntryScreen extends StatefulWidget {
  final UserModel currentUser;

  const SelfAttendanceEntryScreen({super.key, required this.currentUser});

  @override
  State<SelfAttendanceEntryScreen> createState() =>
      _SelfAttendanceEntryScreenState();
}

class _SelfAttendanceEntryScreenState extends State<SelfAttendanceEntryScreen> {
  static final _otherProject = ProjectModel(id: 0, name: 'أخرى');

  DateTime _date = selfPlanTodayOnly();
  List<ProjectModel> _projects = [];
  List<_AttendanceCardState> _cards = [];
  bool _loading = true;
  bool _saving = false;
  String? _error;

  bool get _isPrimaryAdmin => widget.currentUser.isPrimaryAdmin;
  bool get _isSupervisor => widget.currentUser.isGeneralSupervisor;

  bool get _canEditSelectedDate {
    if (_isPrimaryAdmin) return !_date.isAfter(selfPlanTodayOnly());
    if (!_isSupervisor) return false;
    final today = selfPlanTodayOnly();
    final yesterday = today.subtract(const Duration(days: 1));
    return _date == today || _date == yesterday;
  }

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    for (final card in _cards) {
      card.dispose();
    }
    super.dispose();
  }

  Future<void> _load() async {
    final db = getStorage();
    if (db is! ApiStorageService) {
      setState(() {
        _loading = false;
        _error = 'حضور وانصراف الذاتي يتطلب الاتصال بالخادم.';
      });
      return;
    }
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final projects = await db.getProjects();
      final records = await db.getSelfAttendance(
        actorUserId: widget.currentUser.id,
        date: selfPlanFormatYmd(_date),
        includeActiveWorkers: true,
      );
      if (!mounted) return;
      for (final card in _cards) {
        card.dispose();
      }
      setState(() {
        _projects = projects;
        _cards = records.map(_AttendanceCardState.new).toList();
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = 'تعذر تحميل حضور الذاتي: $e';
      });
    }
  }

  Future<void> _pickDate() async {
    final today = selfPlanTodayOnly();
    final picked = await showDatePicker(
      context: context,
      initialDate: _date,
      firstDate: _isPrimaryAdmin
          ? today.subtract(const Duration(days: 3650))
          : today.subtract(const Duration(days: 1)),
      lastDate: today,
    );
    if (picked == null || !mounted) return;
    setState(() => _date = selfPlanDateOnly(picked));
    await _load();
  }

  String _nowTime() {
    final now = TimeOfDay.now();
    return '${now.hour.toString().padLeft(2, '0')}:${now.minute.toString().padLeft(2, '0')}';
  }

  void _markAllPresent() {
    if (!_canEditSelectedDate || _saving) return;
    setState(() {
      for (final card in _cards) {
        card.status = 'present';
        if (card.checkin.text.trim().isEmpty) {
          card.checkin.text = card.record.plannedCheckin ?? _nowTime();
        }
      }
    });
  }

  void _markPresentCheckedOut() {
    if (!_canEditSelectedDate || _saving) return;
    setState(() {
      for (final card in _cards) {
        if (card.status == 'present' && card.checkout.text.trim().isEmpty) {
          card.checkout.text = _nowTime();
        }
      }
    });
  }

  List<ProjectModel> get _projectItems {
    final list = _projects.where((p) => p.name != 'أخرى').toList();
    list.add(_otherProject);
    return list;
  }

  String? _projectNameFor(_AttendanceCardState card) {
    if (card.projectId == 0) {
      final name = card.otherProjectName.text.trim();
      return name.isEmpty ? null : name;
    }
    for (final project in _projects) {
      if (project.id == card.projectId) return project.name;
    }
    return card.record.projectName;
  }

  String? _validate() {
    if (_cards.isEmpty) return 'لا يوجد عمال ذاتي نشطون';
    for (final card in _cards) {
      final name = card.record.workerName ?? 'العامل';
      if (card.status == null) return 'اختر حالة $name';
      if (card.status == 'present') {
        final checkin = SelfPlanTimeUtils.normalize(card.checkin.text);
        if (checkin == null) return 'وقت حضور $name مطلوب بصيغة HH:mm';
        final checkoutText = card.checkout.text.trim();
        if (checkoutText.isNotEmpty) {
          final checkout = SelfPlanTimeUtils.normalize(checkoutText);
          if (checkout == null) return 'وقت انصراف $name بصيغة HH:mm';
          if (SelfPlanTimeUtils.toMinutes(checkout)! <=
              SelfPlanTimeUtils.toMinutes(checkin)!) {
            return 'وقت انصراف $name يجب أن يكون بعد وقت الحضور';
          }
        }
        if (card.projectId == 0 && card.otherProjectName.text.trim().isEmpty) {
          return 'أدخل اسم مشروع $name';
        }
      }
    }
    return null;
  }

  Future<void> _save() async {
    if (!_canEditSelectedDate) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'المشرف العام يعدل اليوم الحالي واليوم السابق فقط، وبعد ذلك المسؤول الأساسي',
          ),
        ),
      );
      return;
    }
    final error = _validate();
    if (error != null) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(error), backgroundColor: Colors.red),
      );
      return;
    }
    final db = getStorage();
    if (db is! ApiStorageService) return;
    setState(() => _saving = true);
    try {
      await db.saveSelfAttendanceDay(
        actorUserId: widget.currentUser.id,
        attendanceDate: selfPlanFormatYmd(_date),
        records: [
          for (final card in _cards)
            {
              'workerId': card.record.workerId,
              'status': card.status,
              'projectId': card.projectId == 0 ? null : card.projectId,
              'projectName': _projectNameFor(card),
              'workLocation': card.workLocation.text.trim().isEmpty
                  ? null
                  : card.workLocation.text.trim(),
              'plannedCheckin': card.record.plannedCheckin,
              'actualCheckin': card.status == 'present'
                  ? SelfPlanTimeUtils.normalize(card.checkin.text)
                  : null,
              'actualCheckout': card.status == 'present'
                  ? SelfPlanTimeUtils.normalize(card.checkout.text)
                  : null,
              'notes': card.notes.text.trim().isEmpty
                  ? null
                  : card.notes.text.trim(),
            },
        ],
      );
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('تم حفظ حضور وانصراف الذاتي')),
      );
      await _load();
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('تعذر الحفظ: $e'),
          backgroundColor: Colors.red,
        ),
      );
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Widget _buildCard(_AttendanceCardState card) {
    final record = card.record;
    final enabled = _canEditSelectedDate && !_saving;
    return Card(
      margin: const EdgeInsets.only(bottom: 14),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    record.workerName ?? 'عامل',
                    style: const TextStyle(
                      fontSize: 17,
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                ),
                Chip(label: Text(record.workerSpecialty ?? '—')),
                if (record.hasPlan) ...[
                  const SizedBox(width: 8),
                  const Chip(label: Text('له خطة')),
                ],
              ],
            ),
            if (record.plannedCheckin != null) ...[
              const SizedBox(height: 4),
              Text('الحضور المخطط: ${record.plannedCheckin}'),
            ],
            const SizedBox(height: 12),
            SegmentedButton<String>(
              segments: const [
                ButtonSegment(value: 'present', label: Text('حاضر')),
                ButtonSegment(value: 'absent', label: Text('غائب')),
                ButtonSegment(value: 'leave', label: Text('إجازة')),
              ],
              selected: card.status == null ? <String>{} : {card.status!},
              emptySelectionAllowed: true,
              onSelectionChanged: enabled
                  ? (selected) => setState(
                        () => card.status =
                            selected.isEmpty ? null : selected.first,
                      )
                  : null,
            ),
            const SizedBox(height: 12),
            DropdownButtonFormField<int?>(
              value: card.projectId,
              isExpanded: true,
              decoration: const InputDecoration(
                labelText: 'المشروع',
                border: OutlineInputBorder(),
                isDense: true,
              ),
              items: [
                const DropdownMenuItem<int?>(
                  value: null,
                  child: Text('— بدون مشروع —'),
                ),
                ..._projectItems.map(
                  (project) => DropdownMenuItem<int?>(
                    value: project.id,
                    child: Text(
                      project.name,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ),
              ],
              onChanged: enabled
                  ? (value) => setState(() => card.projectId = value)
                  : null,
            ),
            if (card.projectId == 0) ...[
              const SizedBox(height: 12),
              TextFormField(
                controller: card.otherProjectName,
                enabled: enabled,
                decoration: const InputDecoration(
                  labelText: 'اسم المشروع (أخرى)',
                  border: OutlineInputBorder(),
                  isDense: true,
                ),
              ),
            ],
            const SizedBox(height: 12),
            TextFormField(
              controller: card.workLocation,
              enabled: enabled,
              decoration: const InputDecoration(
                labelText: 'مكان العمل',
                border: OutlineInputBorder(),
                isDense: true,
              ),
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: SelfPlanTimeField(
                    label: 'وقت الحضور',
                    controller: card.checkin,
                    enabled: enabled && card.status == 'present',
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: SelfPlanTimeField(
                    label: 'وقت الانصراف',
                    controller: card.checkout,
                    enabled: enabled && card.status == 'present',
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            TextFormField(
              controller: card.notes,
              enabled: enabled,
              maxLines: 2,
              decoration: const InputDecoration(
                labelText: 'ملاحظات / نقل بين المشاريع',
                border: OutlineInputBorder(),
                alignLabelWithHint: true,
              ),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('حضور وانصراف الذاتي'),
        backgroundColor: const Color(0xFF1B5E20),
        foregroundColor: Colors.white,
      ),
      body: _loading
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
              : ListView(
                  padding: const EdgeInsets.all(16),
                  children: [
                    InkWell(
                      onTap: _saving ? null : _pickDate,
                      child: InputDecorator(
                        decoration: const InputDecoration(
                          labelText: 'التاريخ',
                          border: OutlineInputBorder(),
                          suffixIcon: Icon(Icons.calendar_today),
                        ),
                        child: Text(
                          selfPlanFormatYmd(_date),
                          style: const TextStyle(fontWeight: FontWeight.w600),
                        ),
                      ),
                    ),
                    if (!_canEditSelectedDate) ...[
                      const SizedBox(height: 10),
                      Text(
                        'هذا اليوم للعرض فقط. المشرف العام يعدل اليوم الحالي واليوم السابق، وبعد ذلك المسؤول الأساسي.',
                        style: TextStyle(color: Colors.orange.shade800),
                      ),
                    ],
                    const SizedBox(height: 12),
                    Row(
                      children: [
                        Expanded(
                          child: OutlinedButton.icon(
                            onPressed: _canEditSelectedDate && !_saving
                                ? _markAllPresent
                                : null,
                            icon: const Icon(Icons.done_all),
                            label: const Text('حضور الكل'),
                          ),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: OutlinedButton.icon(
                            onPressed: _canEditSelectedDate && !_saving
                                ? _markPresentCheckedOut
                                : null,
                            icon: const Icon(Icons.logout),
                            label: const Text('انصراف الحاضرين'),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 16),
                    if (_cards.isEmpty)
                      const Center(child: Text('لا يوجد عمال ذاتي نشطون'))
                    else
                      ..._cards.map(_buildCard),
                    const SizedBox(height: 8),
                    FilledButton.icon(
                      onPressed: _canEditSelectedDate && !_saving ? _save : null,
                      icon: _saving
                          ? const SizedBox(
                              width: 20,
                              height: 20,
                              child: CircularProgressIndicator(
                                strokeWidth: 2,
                                color: Colors.white,
                              ),
                            )
                          : const Icon(Icons.save),
                      label: Text(_saving ? 'جاري الحفظ...' : 'حفظ اليوم كله'),
                      style: FilledButton.styleFrom(
                        backgroundColor: const Color(0xFF1B5E20),
                        padding: const EdgeInsets.symmetric(vertical: 14),
                      ),
                    ),
                  ],
                ),
    );
  }
}
