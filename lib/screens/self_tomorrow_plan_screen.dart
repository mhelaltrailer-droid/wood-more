import 'package:flutter/material.dart';

import '../models/project_location_model.dart';
import '../models/project_model.dart';
import '../models/self_worker_model.dart';
import '../models/user_model.dart';
import '../models/work_phase_model.dart';
import '../services/api_storage_service.dart';
import '../services/storage_service.dart';
import '../utils/self_plan_dates.dart';
import '../widgets/self_plan_location_picker.dart';
import '../widgets/self_plan_stages_picker.dart';
import '../widgets/self_plan_time_field.dart';

/// خطة عمل الغد (الذاتي) — بطاقات متعددة، كل بطاقة صف self_plans.
class SelfTomorrowPlanScreen extends StatefulWidget {
  final UserModel currentUser;

  const SelfTomorrowPlanScreen({super.key, required this.currentUser});

  @override
  State<SelfTomorrowPlanScreen> createState() => _SelfTomorrowPlanScreenState();
}

class _PlanCardState {
  int? workerId;
  int? projectId;
  final otherProjectName = TextEditingController();
  DateTime planDate = selfPlanTomorrowOnly();
  final plannedCheckin = TextEditingController(text: '09:00');
  SelfPlanLocationValue location = const SelfPlanLocationValue(mode: 'structure');
  List<Map<String, dynamic>> stages = [];
  final executedToday = TextEditingController();
  final planDetails = TextEditingController();
  final notes = TextEditingController();
  List<ProjectLocationModel> locations = [];
  bool loadingLocations = false;

  void dispose() {
    otherProjectName.dispose();
    plannedCheckin.dispose();
    executedToday.dispose();
    planDetails.dispose();
    notes.dispose();
  }
}

class _SelfTomorrowPlanScreenState extends State<SelfTomorrowPlanScreen> {
  static final _otherProject = ProjectModel(id: 0, name: 'أخرى');

  final _formKey = GlobalKey<FormState>();
  final _cards = <_PlanCardState>[_PlanCardState()];
  List<SelfWorkerModel> _workers = [];
  List<ProjectModel> _projects = [];
  List<WorkPhaseModel> _phases = [];
  bool _loading = true;
  bool _saving = false;
  String? _error;

  bool get _canCreate => widget.currentUser.isGeneralSupervisor;

  @override
  void initState() {
    super.initState();
    _bootstrap();
  }

  @override
  void dispose() {
    for (final c in _cards) {
      c.dispose();
    }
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
      final workers = await db.listSelfWorkers(
        actorUserId: widget.currentUser.id,
        activeOnly: true,
      );
      final projects = await db.getProjects();
      final phases = await db.getWorkPhases();
      if (!mounted) return;
      setState(() {
        _workers = workers;
        _projects = projects;
        _phases = phases;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = 'تعذر التحميل: $e';
      });
    }
  }

  List<ProjectModel> get _projectItems {
    final list = _projects.where((p) => p.name != 'أخرى').toList();
    list.add(_otherProject);
    return list;
  }

  Future<void> _onProjectChanged(_PlanCardState card, int? projectId) async {
    setState(() {
      card.projectId = projectId;
      card.location = const SelfPlanLocationValue(mode: 'structure');
      card.locations = [];
    });
    if (projectId == null || projectId <= 0) return;
    setState(() => card.loadingLocations = true);
    try {
      final locs = await getStorage().getProjectLocations(projectId);
      if (!mounted) return;
      setState(() {
        card.locations = locs;
        card.loadingLocations = false;
        if (locs.isEmpty) {
          card.location = const SelfPlanLocationValue(mode: 'manual');
        }
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        card.loadingLocations = false;
        card.location = const SelfPlanLocationValue(mode: 'manual');
      });
    }
  }

  Future<void> _pickDate(_PlanCardState card) async {
    final yesterday = selfPlanYesterdayOnly();
    final picked = await showDatePicker(
      context: context,
      initialDate: card.planDate,
      firstDate: yesterday,
      lastDate: DateTime.now().add(const Duration(days: 730)),
    );
    if (picked == null) return;
    setState(() => card.planDate = selfPlanDateOnly(picked));
  }

  void _addCard() {
    setState(() => _cards.add(_PlanCardState()));
  }

  void _removeCard(int index) {
    if (_cards.length <= 1) return;
    setState(() {
      _cards[index].dispose();
      _cards.removeAt(index);
    });
  }

  String? _validateCard(_PlanCardState card, int index) {
    if (card.workerId == null) return 'البطاقة ${index + 1}: اختر العامل';
    if (card.projectId == null) return 'البطاقة ${index + 1}: اختر المشروع';
    if (card.projectId == 0 && card.otherProjectName.text.trim().isEmpty) {
      return 'البطاقة ${index + 1}: أدخل اسم المشروع (أخرى)';
    }
    if (card.executedToday.text.trim().isEmpty) {
      return 'البطاقة ${index + 1}: ملخص ما تم تنفيذه اليوم مطلوب';
    }
    if (card.planDetails.text.trim().isEmpty) {
      return 'البطاقة ${index + 1}: تفاصيل خطة عمل الغد مطلوبة';
    }
    return null;
  }

  String _projectNameFor(_PlanCardState card) {
    if (card.projectId == 0) {
      return 'أخرى (${card.otherProjectName.text.trim()})';
    }
    for (final p in _projects) {
      if (p.id == card.projectId) return p.name;
    }
    return '';
  }

  Future<void> _save() async {
    if (!_canCreate) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('إنشاء خطط الذاتي للمشرف العام فقط')),
      );
      return;
    }
    if (!(_formKey.currentState?.validate() ?? false)) return;
    for (var i = 0; i < _cards.length; i++) {
      final err = _validateCard(_cards[i], i);
      if (err != null) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(err)));
        return;
      }
    }
    final db = getStorage();
    if (db is! ApiStorageService) return;
    setState(() => _saving = true);
    try {
      final payload = <Map<String, dynamic>>[];
      for (final card in _cards) {
        final isOther = card.projectId == 0;
        payload.add({
          'workerId': card.workerId,
          'projectId': isOther ? null : card.projectId,
          'projectName': _projectNameFor(card),
          'planDate': selfPlanFormatYmd(card.planDate),
          'plannedCheckin': card.plannedCheckin.text.trim().isEmpty
              ? '09:00'
              : card.plannedCheckin.text.trim(),
          'workLocation': card.location.toJson(),
          'stages': card.stages,
          'executedTodaySummary': card.executedToday.text.trim(),
          'planDetails': card.planDetails.text.trim(),
          'notes': card.notes.text.trim().isEmpty ? null : card.notes.text.trim(),
        });
      }
      await db.createSelfPlans(
        actorUserId: widget.currentUser.id,
        plans: payload,
      );
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('تم حفظ ${payload.length} خطة')),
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
      if (mounted) setState(() => _saving = false);
    }
  }

  Widget _buildCard(int index, _PlanCardState card) {
    return Card(
      margin: const EdgeInsets.only(bottom: 16),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Text(
                  'خطة ${index + 1}',
                  style: const TextStyle(
                    fontWeight: FontWeight.bold,
                    fontSize: 16,
                  ),
                ),
                const Spacer(),
                if (_cards.length > 1)
                  IconButton(
                    tooltip: 'حذف البطاقة',
                    onPressed: _saving ? null : () => _removeCard(index),
                    icon: const Icon(Icons.delete_outline, color: Colors.red),
                  ),
              ],
            ),
            const SizedBox(height: 8),
            DropdownButtonFormField<int>(
              value: card.workerId,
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
              onChanged: !_canCreate || _saving
                  ? null
                  : (id) => setState(() => card.workerId = id),
              validator: (v) => v == null ? 'مطلوب' : null,
            ),
            const SizedBox(height: 12),
            DropdownButtonFormField<int>(
              value: card.projectId,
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
                    child: Text(p.name, overflow: TextOverflow.ellipsis),
                  ),
              ],
              onChanged: !_canCreate || _saving
                  ? null
                  : (id) => _onProjectChanged(card, id),
              validator: (v) => v == null ? 'مطلوب' : null,
            ),
            if (card.projectId == 0) ...[
              const SizedBox(height: 12),
              TextFormField(
                controller: card.otherProjectName,
                enabled: _canCreate && !_saving,
                decoration: const InputDecoration(
                  labelText: 'اسم المشروع (أخرى) *',
                  border: OutlineInputBorder(),
                  isDense: true,
                ),
                validator: (v) =>
                    (v == null || v.trim().isEmpty) ? 'مطلوب' : null,
              ),
            ],
            const SizedBox(height: 12),
            InkWell(
              onTap: !_canCreate || _saving ? null : () => _pickDate(card),
              child: InputDecorator(
                decoration: const InputDecoration(
                  labelText: 'تاريخ تنفيذ الخطة *',
                  border: OutlineInputBorder(),
                  isDense: true,
                  suffixIcon: Icon(Icons.calendar_today),
                ),
                child: Text(selfPlanFormatYmd(card.planDate)),
              ),
            ),
            const SizedBox(height: 12),
            SelfPlanTimeField(
              label: 'وقت الحضور المخطط',
              controller: card.plannedCheckin,
              enabled: _canCreate && !_saving,
            ),
            const SizedBox(height: 12),
            if (card.loadingLocations)
              const Padding(
                padding: EdgeInsets.all(8),
                child: Center(child: CircularProgressIndicator()),
              )
            else
              SelfPlanLocationPicker(
                locations: card.locations,
                value: card.location,
                enabled: _canCreate && !_saving,
                onChanged: (v) => setState(() => card.location = v),
              ),
            const SizedBox(height: 12),
            SelfPlanStagesPicker(
              phases: _phases,
              selected: card.stages,
              enabled: _canCreate && !_saving,
              onChanged: (s) => setState(() => card.stages = s),
            ),
            const SizedBox(height: 12),
            TextFormField(
              controller: card.executedToday,
              enabled: _canCreate && !_saving,
              maxLines: 3,
              decoration: const InputDecoration(
                labelText: 'ملخص ما تم تنفيذه اليوم *',
                border: OutlineInputBorder(),
                alignLabelWithHint: true,
              ),
              validator: (v) =>
                  (v == null || v.trim().isEmpty) ? 'مطلوب' : null,
            ),
            const SizedBox(height: 12),
            TextFormField(
              controller: card.planDetails,
              enabled: _canCreate && !_saving,
              maxLines: 3,
              decoration: const InputDecoration(
                labelText: 'تفاصيل خطة عمل الغد *',
                border: OutlineInputBorder(),
                alignLabelWithHint: true,
              ),
              validator: (v) =>
                  (v == null || v.trim().isEmpty) ? 'مطلوب' : null,
            ),
            const SizedBox(height: 12),
            TextFormField(
              controller: card.notes,
              enabled: _canCreate && !_saving,
              maxLines: 2,
              decoration: const InputDecoration(
                labelText: 'ملاحظات',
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
        title: const Text('خطة عمل الغد (الذاتي)'),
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
                          onPressed: _bootstrap,
                          child: const Text('إعادة المحاولة'),
                        ),
                      ],
                    ),
                  ),
                )
              : Form(
                  key: _formKey,
                  child: ListView(
                    padding: const EdgeInsets.all(16),
                    children: [
                      if (!_canCreate)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 12),
                          child: Text(
                            'إنشاء الخطط متاح للمشرف العام فقط. يمكنك الاطلاع على الشاشة.',
                            style: TextStyle(color: Colors.orange.shade800),
                          ),
                        ),
                      for (var i = 0; i < _cards.length; i++)
                        _buildCard(i, _cards[i]),
                      if (_canCreate) ...[
                        OutlinedButton.icon(
                          onPressed: _saving ? null : _addCard,
                          icon: const Icon(Icons.add),
                          label: const Text('+ إضافة آخر'),
                        ),
                        const SizedBox(height: 16),
                        FilledButton(
                          onPressed: _saving ? null : _save,
                          style: FilledButton.styleFrom(
                            backgroundColor: const Color(0xFF1B5E20),
                            minimumSize: const Size.fromHeight(48),
                          ),
                          child: _saving
                              ? const SizedBox(
                                  width: 22,
                                  height: 22,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                    color: Colors.white,
                                  ),
                                )
                              : const Text('حفظ الخطط'),
                        ),
                      ],
                    ],
                  ),
                ),
    );
  }
}
