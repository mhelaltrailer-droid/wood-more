import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:intl/intl.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:printing/printing.dart';

import '../models/project_model.dart';
import '../models/self_plan_model.dart';
import '../models/self_worker_model.dart';
import '../models/user_model.dart';
import '../services/api_storage_service.dart';
import '../services/storage_service.dart';
import '../utils/pdf_share.dart';
import '../utils/self_exec_report_display.dart';
import '../utils/self_plan_dates.dart';
import '../utils/work_plan_tracking_display.dart';
import 'self_attendance_report_view.dart';

class _SelfReportRow {
  final SelfPlanModel plan;
  final String planDateLabel;
  final String workerName;
  final String specialty;
  final String projectName;
  final String workplace;
  final String stages;
  final String executedTodayDateLabel;
  final String executedTodayBody;
  final String planDetails;
  final String actualExecution;
  final String plannedCheckin;
  final String actualCheckin;
  final String actualCheckout;
  final String hours;
  final int photoCount;
  final String notes;
  final String status;
  final String cancelReason;

  _SelfReportRow({
    required this.plan,
    required this.planDateLabel,
    required this.workerName,
    required this.specialty,
    required this.projectName,
    required this.workplace,
    required this.stages,
    required this.executedTodayDateLabel,
    required this.executedTodayBody,
    required this.planDetails,
    required this.actualExecution,
    required this.plannedCheckin,
    required this.actualCheckin,
    required this.actualCheckout,
    required this.hours,
    required this.photoCount,
    required this.notes,
    required this.status,
    required this.cancelReason,
  });

  factory _SelfReportRow.fromPlan(SelfPlanModel plan) {
    final executed = selfPlanExecutedTodayCell(plan);
    final hours = selfPlanHoursWorkedLabel(
      checkin: plan.execution?.actualCheckin,
      checkout: plan.execution?.actualCheckout,
    );
    return _SelfReportRow(
      plan: plan,
      planDateLabel: plan.planDate.replaceAll('-', '/'),
      workerName: (plan.workerName ?? '').trim().isEmpty
          ? '—'
          : plan.workerName!.trim(),
      specialty: (plan.workerSpecialty ?? '').trim().isEmpty
          ? '—'
          : plan.workerSpecialty!.trim().toUpperCase(),
      projectName: (plan.projectName ?? '').trim().isEmpty
          ? '—'
          : plan.projectName!.trim(),
      workplace: selfPlanLocationText(plan.workLocation),
      stages: selfPlanStagesText(plan.stages),
      executedTodayDateLabel: executed.dateLabel,
      executedTodayBody: executed.body,
      planDetails: (plan.planDetails ?? '').trim().isEmpty
          ? '—'
          : plan.planDetails!.trim(),
      actualExecution: selfPlanActualExecutionDisplay(plan),
      plannedCheckin: plan.plannedCheckin ?? '—',
      actualCheckin: plan.execution?.actualCheckin ?? '—',
      actualCheckout: plan.execution?.actualCheckout ?? '—',
      hours: hours ?? '—',
      photoCount: selfPlanPhotoCount(plan),
      notes: selfPlanCombinedNotes(
        planNotes: plan.notes,
        executionNotes: plan.execution?.notes,
      ),
      status: selfPlanStatusDisplayLabel(plan.status),
      cancelReason: (plan.cancelReason ?? '').trim().isEmpty
          ? '—'
          : plan.cancelReason!.trim(),
    );
  }
}

/// تقارير الذاتي — خطط وحضور، قراءة فقط لمدير المشروعات وOperations Manager وAdmin.
class SelfExecReportsScreen extends StatefulWidget {
  final UserModel currentUser;

  const SelfExecReportsScreen({super.key, required this.currentUser});

  @override
  State<SelfExecReportsScreen> createState() => _SelfExecReportsScreenState();
}

class _SelfExecReportsScreenState extends State<SelfExecReportsScreen> {
  final _db = getStorage();

  List<ProjectModel> _projects = [];
  List<SelfWorkerModel> _workers = [];

  /// false = خطة اليوم، true = خطة الغد
  bool _tomorrowPlan = false;
  bool _attendanceMode = false;

  /// مشترك بين الـ Scrollbar والسكرول الأفقي للجدول (مطلوب على الويب لسحب الشريط)
  final ScrollController _hScrollController = ScrollController();
  late DateTime _dateFrom;
  late DateTime _dateTo;
  ProjectModel? _selectedProject;
  SelfWorkerModel? _selectedWorker;
  String _specialtyFilter = 'all'; // all | HDF | WPC
  String _statusFilter = kSelfStatusFilterAll;

  List<_SelfReportRow> _rows = [];
  bool _loading = false;
  bool _hasSearched = false;

  @override
  void initState() {
    super.initState();
    final t = selfPlanTodayOnly();
    _dateFrom = t;
    _dateTo = t;
    _loadFilters();
  }

  @override
  void dispose() {
    _hScrollController.dispose();
    super.dispose();
  }

  Future<void> _loadFilters() async {
    try {
      final projects = await _db.getProjects();
      List<SelfWorkerModel> workers = [];
      if (_db is ApiStorageService) {
        workers = await _db.listSelfWorkers(
          actorUserId: widget.currentUser.id,
        );
      }
      if (!mounted) return;
      setState(() {
        _projects = projects;
        _workers = workers;
      });
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('تعذر تحميل الفلاتر: $e'),
          backgroundColor: Colors.orange,
        ),
      );
    }
  }

  Future<void> _pickDateFrom() async {
    final t = selfPlanTodayOnly();
    final first = t.subtract(const Duration(days: 30));
    final last = t.add(const Duration(days: 90));
    var initial = _dateFrom;
    if (initial.isBefore(first)) initial = first;
    if (initial.isAfter(last)) initial = last;
    final picked = await showDatePicker(
      context: context,
      initialDate: initial,
      firstDate: first,
      lastDate: last,
    );
    if (picked == null || !mounted) return;
    setState(() {
      _dateFrom = selfPlanDateOnly(picked);
      if (_dateTo.isBefore(_dateFrom)) _dateTo = _dateFrom;
    });
  }

  Future<void> _pickDateTo() async {
    final t = selfPlanTodayOnly();
    final first = t.subtract(const Duration(days: 30));
    final last = t.add(const Duration(days: 90));
    var initial = _dateTo;
    if (initial.isBefore(first)) initial = first;
    if (initial.isAfter(last)) initial = last;
    final picked = await showDatePicker(
      context: context,
      initialDate: initial,
      firstDate: first,
      lastDate: last,
    );
    if (picked == null || !mounted) return;
    setState(() {
      _dateTo = selfPlanDateOnly(picked);
      if (_dateTo.isBefore(_dateFrom)) _dateFrom = _dateTo;
    });
  }

  Future<void> _runReport() async {
    if (_db is! ApiStorageService) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('تقارير الذاتي تتطلب اتصالاً بالخادم'),
          backgroundColor: Colors.orange,
        ),
      );
      return;
    }
    setState(() {
      _loading = true;
      _hasSearched = true;
    });
    try {
      final api = _db;
      final plans = await api.getSelfPlansReport(
        actorUserId: widget.currentUser.id,
        from: selfPlanFormatYmd(_dateFrom),
        to: selfPlanFormatYmd(_dateTo),
        workerId: _selectedWorker?.id,
        specialty: _specialtyFilter == 'all' ? null : _specialtyFilter,
        projectId: _selectedProject?.id,
        status: _tomorrowPlan || _statusFilter == kSelfStatusFilterAll
            ? null
            : _statusFilter,
        includePhotos: false,
      );
      if (!mounted) return;
      setState(() {
        _rows = plans.map(_SelfReportRow.fromPlan).toList();
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _rows = [];
        _loading = false;
      });
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('تعذر تحميل التقرير: $e'),
          backgroundColor: Colors.red,
        ),
      );
    }
  }

  Future<void> _openPhotoGallery(_SelfReportRow row) async {
    if (row.photoCount <= 0) return;
    if (_db is! ApiStorageService) return;
    showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (_) => const Center(child: CircularProgressIndicator()),
    );
    try {
      final plan = await _db.getSelfPlan(
        actorUserId: widget.currentUser.id,
        id: row.plan.id,
      );
      if (!mounted) return;
      Navigator.of(context).pop();
      final photos = plan.execution?.photos ?? const <SelfPlanPhoto>[];
      final urls = photos
          .map((p) => (p.dataUrl ?? '').trim())
          .where((u) => u.isNotEmpty)
          .toList();
      if (urls.isEmpty) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('لا توجد صور قابلة للعرض')),
        );
        return;
      }
      await showDialog<void>(
        context: context,
        builder: (ctx) => Dialog(
          insetPadding: const EdgeInsets.all(12),
          backgroundColor: Colors.black87,
          child: SizedBox(
            width: double.infinity,
            height: MediaQuery.sizeOf(ctx).height * 0.85,
            child: Column(
              children: [
                Align(
                  alignment: Alignment.centerLeft,
                  child: IconButton(
                    icon: const Icon(Icons.close, color: Colors.white),
                    onPressed: () => Navigator.pop(ctx),
                  ),
                ),
                Expanded(
                  child: PageView.builder(
                    itemCount: urls.length,
                    itemBuilder: (_, i) {
                      final url = urls[i];
                      Widget image;
                      if (url.startsWith('data:')) {
                        try {
                          final b64 = url.split(',').last;
                          image = Image.memory(
                            base64Decode(b64),
                            fit: BoxFit.contain,
                          );
                        } catch (_) {
                          image = const Text(
                            'تعذر عرض الصورة',
                            style: TextStyle(color: Colors.white),
                          );
                        }
                      } else {
                        image = Image.network(url, fit: BoxFit.contain);
                      }
                      return InteractiveViewer(child: Center(child: image));
                    },
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.all(8),
                  child: Text(
                    '${urls.length} صورة',
                    style: const TextStyle(color: Colors.white70),
                  ),
                ),
              ],
            ),
          ),
        ),
      );
    } catch (e) {
      if (!mounted) return;
      Navigator.of(context).pop();
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('تعذر تحميل الصور: $e'),
          backgroundColor: Colors.red,
        ),
      );
    }
  }

  Future<void> _exportPdf() async {
    if (_rows.isEmpty) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('لا توجد بيانات لتصديرها')),
      );
      return;
    }
    final fontBase = await PdfGoogleFonts.tajawalRegular();
    final fontBold = await PdfGoogleFonts.tajawalBold();
    final theme = pw.ThemeData.withFont(base: fontBase, bold: fontBold);
    pw.ImageProvider? logoImage;
    try {
      final logoBytes = await rootBundle.load('assets/images/logo.png');
      logoImage = pw.MemoryImage(logoBytes.buffer.asUint8List());
    } catch (_) {}

    final rangeLabel = DateFormat('yyyy-MM-dd', 'ar');
    final planKind = _tomorrowPlan ? 'خطة الغد' : 'خطة اليوم';
    final projectLine =
        _selectedProject == null ? 'جميع المشاريع' : _selectedProject!.name;
    final workerLine =
        _selectedWorker == null ? 'جميع العمال' : _selectedWorker!.name;
    final specialtyLine = _specialtyFilter == 'all'
        ? 'الكل'
        : _specialtyFilter;
    final statusLine = !_tomorrowPlan
        ? 'الحالة: ${kSelfPlanStatusFilterLabels[_statusFilter] ?? 'الكل'}'
        : null;
    final showExec = !_tomorrowPlan;

    final doc = pw.Document(theme: theme);
    doc.addPage(
      pw.MultiPage(
        theme: theme,
        pageFormat: PdfPageFormat.a4.landscape,
        margin: const pw.EdgeInsets.symmetric(horizontal: 20, vertical: 18),
        textDirection: pw.TextDirection.rtl,
        build: (context) => [
          if (logoImage != null)
            pw.Center(
              child: pw.Container(
                height: 48,
                margin: const pw.EdgeInsets.only(bottom: 8),
                child: pw.Image(logoImage, fit: pw.BoxFit.contain),
              ),
            ),
          pw.Container(
            padding: const pw.EdgeInsets.symmetric(vertical: 8, horizontal: 10),
            decoration: pw.BoxDecoration(
              color: PdfColors.green50,
              borderRadius: pw.BorderRadius.circular(8),
              border: pw.Border.all(color: PdfColors.green800, width: 0.8),
            ),
            child: pw.Center(
              child: pw.Text(
                'تقارير الذاتي | Self-execution reports',
                textDirection: pw.TextDirection.rtl,
                style: pw.TextStyle(
                  fontSize: 14,
                  fontWeight: pw.FontWeight.bold,
                  color: PdfColors.green900,
                ),
              ),
            ),
          ),
          pw.SizedBox(height: 8),
          pw.Text(
            '$planKind — من ${rangeLabel.format(_dateFrom)} إلى ${rangeLabel.format(_dateTo)}',
            textDirection: pw.TextDirection.rtl,
            style: pw.TextStyle(fontSize: 9.5, color: PdfColors.grey800),
          ),
          pw.Text(
            'المشروع: $projectLine — العامل: $workerLine — التخصص: $specialtyLine',
            textDirection: pw.TextDirection.rtl,
            style: pw.TextStyle(fontSize: 9, color: PdfColors.grey800),
          ),
          if (statusLine != null)
            pw.Text(
              statusLine,
              textDirection: pw.TextDirection.rtl,
              style: pw.TextStyle(fontSize: 9, color: PdfColors.grey800),
            ),
          pw.SizedBox(height: 10),
          pw.Table(
            border: pw.TableBorder.all(width: 0.4, color: PdfColors.grey600),
            children: [
              pw.TableRow(
                verticalAlignment: pw.TableCellVerticalAlignment.top,
                decoration: const pw.BoxDecoration(color: PdfColors.grey300),
                children: _pdfHeaderCells(showExec: showExec),
              ),
              ..._rows.map(
                (r) => pw.TableRow(
                  verticalAlignment: pw.TableCellVerticalAlignment.top,
                  children: _pdfDataCells(r, showExec: showExec),
                ),
              ),
            ],
          ),
        ],
      ),
    );
    final bytes = await doc.save();
    final slug = _tomorrowPlan ? 'غد' : 'اليوم';
    await sharePdfBytes(
      bytes,
      'تقرير_الذاتي_${slug}_${rangeLabel.format(_dateFrom)}_${rangeLabel.format(_dateTo)}.pdf',
    );
  }

  pw.Widget _pdfHdr(String t) => pw.Padding(
        padding: const pw.EdgeInsets.symmetric(
          horizontal: kWorkPlanPdfCellHdrHorizontal,
          vertical: 8,
        ),
        child: pw.Align(
          alignment: pw.Alignment.centerRight,
          child: pw.Text(
            t,
            textDirection: pw.TextDirection.rtl,
            style: pw.TextStyle(
              fontSize: 7.5,
              fontWeight: pw.FontWeight.bold,
              color: PdfColors.green900,
              lineSpacing: kWorkPlanPdfLineSpacing,
            ),
          ),
        ),
      );

  pw.Widget _pdfBody(String t) => pw.Padding(
        padding: const pw.EdgeInsets.symmetric(
          horizontal: kWorkPlanPdfCellBodyHorizontal,
          vertical: 7,
        ),
        child: pw.Align(
          alignment: pw.Alignment.topRight,
          child: pw.Text(
            t.isEmpty ? '—' : t,
            textDirection: pw.TextDirection.rtl,
            style: const pw.TextStyle(
              fontSize: 6.8,
              lineSpacing: kWorkPlanPdfLineSpacing,
            ),
          ),
        ),
      );

  List<pw.Widget> _pdfHeaderCells({required bool showExec}) {
    final cells = <pw.Widget>[
      _pdfHdr('التاريخ'),
      _pdfHdr('العامل'),
      _pdfHdr('التخصص'),
      _pdfHdr('المشروع'),
      _pdfHdr('مكان العمل'),
      _pdfHdr('المراحل'),
      _pdfHdr('ما تم تنفيذه'),
      _pdfHdr(showExec ? 'تفاصيل خطة اليوم' : 'تفاصيل خطة الغد'),
    ];
    if (showExec) {
      cells.addAll([
        _pdfHdr('التنفيذ الفعلي'),
        _pdfHdr('الحضور المخطط'),
        _pdfHdr('الحضور الفعلي'),
        _pdfHdr('الانصراف'),
        _pdfHdr('عدد الساعات'),
        _pdfHdr('الصور'),
        _pdfHdr('ملاحظات'),
        _pdfHdr('الحالة'),
        _pdfHdr('سبب الإلغاء'),
      ]);
    } else {
      cells.addAll([
        _pdfHdr('الحضور المخطط'),
        _pdfHdr('ملاحظات'),
      ]);
    }
    return cells;
  }

  List<pw.Widget> _pdfDataCells(_SelfReportRow r, {required bool showExec}) {
    final cells = <pw.Widget>[
      _pdfBody(r.planDateLabel),
      _pdfBody(r.workerName),
      _pdfBody(r.specialty),
      _pdfBody(r.projectName),
      _pdfBody(r.workplace),
      _pdfBody(r.stages),
      _pdfBody('${r.executedTodayDateLabel}\n${r.executedTodayBody}'),
      _pdfBody(r.planDetails),
    ];
    if (showExec) {
      cells.addAll([
        _pdfBody(r.actualExecution),
        _pdfBody(r.plannedCheckin),
        _pdfBody(r.actualCheckin),
        _pdfBody(r.actualCheckout),
        _pdfBody(r.hours),
        _pdfBody(r.photoCount == 0 ? '—' : '${r.photoCount}'),
        _pdfBody(r.notes),
        _pdfBody(r.status),
        _pdfBody(r.cancelReason),
      ]);
    } else {
      cells.addAll([
        _pdfBody(r.plannedCheckin),
        _pdfBody(r.notes),
      ]);
    }
    return cells;
  }

  Widget _tableCell(String text, {required double width}) {
    final display = text.trim().isEmpty ? '—' : text;
    return Padding(
      padding: const EdgeInsets.symmetric(
        vertical: kWorkPlanTableCellVerticalPadding,
        horizontal: kWorkPlanTableCellHorizontalPadding,
      ),
      child: SizedBox(
        width: width,
        child: Text(
          display,
          softWrap: true,
          style: kWorkPlanTableCellTextStyle,
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final dateFmt = DateFormat('yyyy/MM/dd');
    const title = 'تقارير الذاتي';

    return Scaffold(
      appBar: AppBar(
        title: const Text(title),
        backgroundColor: const Color(0xFF1B5E20),
        foregroundColor: Colors.white,
      ),
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
            child: SegmentedButton<bool>(
              segments: const [
                ButtonSegment<bool>(
                  value: false,
                  label: Text('خطط الذاتي'),
                  icon: Icon(Icons.assignment_outlined, size: 18),
                ),
                ButtonSegment<bool>(
                  value: true,
                  label: Text('حضور وانصراف'),
                  icon: Icon(Icons.fact_check_outlined, size: 18),
                ),
              ],
              selected: {_attendanceMode},
              onSelectionChanged: (selected) {
                setState(() => _attendanceMode = selected.first);
              },
            ),
          ),
          Expanded(
            child: _attendanceMode
                ? SelfAttendanceReportView(currentUser: widget.currentUser)
                : Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
          Expanded(
            flex: 11,
            child: SingleChildScrollView(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Text(
                    title,
                    style: TextStyle(
                      fontSize: 18,
                      fontWeight: FontWeight.bold,
                    ),
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'قراءة فقط — خطط الذاتي منفصلة عن تقارير المهندسين',
                    style: TextStyle(fontSize: 13, color: Colors.grey.shade700),
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 16),
                  SegmentedButton<bool>(
                    segments: const [
                      ButtonSegment<bool>(
                        value: false,
                        label: Text('خطة اليوم'),
                        icon: Icon(Icons.today, size: 18),
                      ),
                      ButtonSegment<bool>(
                        value: true,
                        label: Text('خطة الغد'),
                        icon: Icon(Icons.event, size: 18),
                      ),
                    ],
                    selected: {_tomorrowPlan},
                    onSelectionChanged: (s) {
                      setState(() {
                        _tomorrowPlan = s.first;
                        final autoDate = _tomorrowPlan
                            ? selfPlanTomorrowOnly()
                            : selfPlanTodayOnly();
                        _dateFrom = autoDate;
                        _dateTo = autoDate;
                        if (_tomorrowPlan) {
                          _statusFilter = kSelfStatusFilterAll;
                        }
                        _rows = [];
                        _hasSearched = false;
                      });
                    },
                  ),
                  const SizedBox(height: 12),
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.end,
                    children: [
                      Expanded(
                        child: InputDecorator(
                          decoration: const InputDecoration(
                            labelText: 'من تاريخ',
                            border: OutlineInputBorder(),
                          ),
                          child: Text(
                            dateFmt.format(_dateFrom),
                            style: const TextStyle(fontWeight: FontWeight.w600),
                          ),
                        ),
                      ),
                      const SizedBox(width: 8),
                      TextButton(
                        onPressed: _pickDateFrom,
                        child: const Text('تغيير'),
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.end,
                    children: [
                      Expanded(
                        child: InputDecorator(
                          decoration: const InputDecoration(
                            labelText: 'إلى تاريخ',
                            border: OutlineInputBorder(),
                          ),
                          child: Text(
                            dateFmt.format(_dateTo),
                            style: const TextStyle(fontWeight: FontWeight.w600),
                          ),
                        ),
                      ),
                      const SizedBox(width: 8),
                      TextButton(
                        onPressed: _pickDateTo,
                        child: const Text('تغيير'),
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  DropdownButtonFormField<SelfWorkerModel?>(
                    value: _selectedWorker,
                    decoration: const InputDecoration(
                      labelText: 'العامل',
                      border: OutlineInputBorder(),
                    ),
                    items: [
                      const DropdownMenuItem<SelfWorkerModel?>(
                        value: null,
                        child: Text('جميع العمال'),
                      ),
                      ..._workers.map(
                        (w) => DropdownMenuItem<SelfWorkerModel?>(
                          value: w,
                          child: Text(
                            '${w.name}${w.isActive ? '' : ' (موقوف)'}',
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                      ),
                    ],
                    onChanged: (v) => setState(() => _selectedWorker = v),
                  ),
                  const SizedBox(height: 8),
                  DropdownButtonFormField<String>(
                    value: _specialtyFilter,
                    decoration: const InputDecoration(
                      labelText: 'التخصص',
                      border: OutlineInputBorder(),
                    ),
                    items: const [
                      DropdownMenuItem(value: 'all', child: Text('الكل')),
                      DropdownMenuItem(value: 'HDF', child: Text('HDF')),
                      DropdownMenuItem(value: 'WPC', child: Text('WPC')),
                    ],
                    onChanged: (v) =>
                        setState(() => _specialtyFilter = v ?? 'all'),
                  ),
                  const SizedBox(height: 8),
                  DropdownButtonFormField<ProjectModel?>(
                    value: _selectedProject,
                    decoration: const InputDecoration(
                      labelText: 'المشروع',
                      border: OutlineInputBorder(),
                    ),
                    items: [
                      const DropdownMenuItem<ProjectModel?>(
                        value: null,
                        child: Text('جميع المشاريع'),
                      ),
                      ..._projects.map(
                        (p) => DropdownMenuItem<ProjectModel?>(
                          value: p,
                          child: Text(p.name, overflow: TextOverflow.ellipsis),
                        ),
                      ),
                    ],
                    onChanged: (v) => setState(() => _selectedProject = v),
                  ),
                  if (!_tomorrowPlan) ...[
                    const SizedBox(height: 8),
                    DropdownButtonFormField<String>(
                      value: _statusFilter,
                      decoration: const InputDecoration(
                        labelText: 'الحالة',
                        border: OutlineInputBorder(),
                      ),
                      items: kSelfPlanStatusFilterLabels.entries
                          .map(
                            (e) => DropdownMenuItem<String>(
                              value: e.key,
                              child: Text(e.value),
                            ),
                          )
                          .toList(),
                      onChanged: (v) => setState(
                        () => _statusFilter = v ?? kSelfStatusFilterAll,
                      ),
                    ),
                  ],
                  const SizedBox(height: 12),
                  FilledButton.icon(
                    onPressed: _loading ? null : _runReport,
                    icon: _loading
                        ? const SizedBox(
                            width: 20,
                            height: 20,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: Colors.white,
                            ),
                          )
                        : const Icon(Icons.table_chart),
                    label: Text(_loading ? 'جاري التحميل...' : 'عرض التقرير'),
                    style: FilledButton.styleFrom(
                      backgroundColor: const Color(0xFF1B5E20),
                      padding: const EdgeInsets.symmetric(vertical: 14),
                    ),
                  ),
                  if (_hasSearched && _rows.isNotEmpty) ...[
                    const SizedBox(height: 10),
                    FilledButton.icon(
                      onPressed: _loading ? null : _exportPdf,
                      icon: const Icon(Icons.picture_as_pdf),
                      label: const Text('Export PDF'),
                      style: FilledButton.styleFrom(
                        backgroundColor: const Color(0xFF1B5E20),
                        padding: const EdgeInsets.symmetric(vertical: 14),
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
          const Divider(height: 1),
          Expanded(flex: 10, child: _buildTableArea()),
                    ],
                  ),
          ),
        ],
      ),
    );
  }

  Widget _buildTableArea() {
    if (!_hasSearched) {
      return Center(
        child: Text(
          'اضغط «عرض التقرير» بعد ضبط الفلاتر',
          style: TextStyle(color: Colors.grey.shade600),
        ),
      );
    }
    if (_rows.isEmpty) {
      return Center(
        child: Text(
          'لا توجد صفوف تطابق الفلاتر لهذا التاريخ',
          style: TextStyle(color: Colors.grey.shade600),
        ),
      );
    }
    final showExec = !_tomorrowPlan;

    DataColumn hdr(String label) => DataColumn(
          label: Text(
            label,
            style: TextStyle(
              fontWeight: FontWeight.bold,
              height: kWorkPlanTableTextLineHeight,
            ),
          ),
        );

    return Scrollbar(
      controller: _hScrollController,
      thumbVisibility: true,
      interactive: true,
      child: SingleChildScrollView(
        controller: _hScrollController,
        scrollDirection: Axis.horizontal,
        child: SingleChildScrollView(
          child: DataTable(
            headingRowColor: WidgetStateProperty.all(const Color(0xFFE8F5E9)),
            border: TableBorder.all(color: Colors.grey.shade400, width: 0.8),
            columnSpacing: kWorkPlanDataTableColumnSpacing,
            horizontalMargin: kWorkPlanDataTableHorizontalMargin,
            headingRowHeight: kWorkPlanDataTableHeadingRowHeight,
            dataRowMinHeight: kWorkPlanDataTableDataRowMinHeight,
            dataRowMaxHeight: double.infinity,
            columns: [
              hdr('التاريخ'),
              hdr('العامل'),
              hdr('التخصص'),
              hdr('المشروع'),
              hdr('مكان العمل'),
              hdr('المراحل'),
              hdr('ما تم تنفيذه'),
              hdr(showExec ? 'تفاصيل خطة اليوم' : 'تفاصيل خطة الغد'),
              if (showExec) hdr('التنفيذ الفعلي'),
              hdr('الحضور المخطط'),
              if (showExec) ...[
                hdr('الحضور الفعلي'),
                hdr('الانصراف'),
                hdr('عدد الساعات'),
                hdr('الصور'),
              ],
              hdr('ملاحظات'),
              if (showExec) ...[
                hdr('الحالة'),
                hdr('سبب الإلغاء'),
              ],
            ],
            rows: _rows
                .map(
                  (r) => DataRow(
                    cells: [
                      DataCell(_tableCell(r.planDateLabel, width: 96)),
                      DataCell(_tableCell(r.workerName, width: 110)),
                      DataCell(_tableCell(r.specialty, width: 72)),
                      DataCell(_tableCell(r.projectName, width: 120)),
                      DataCell(_tableCell(r.workplace, width: 160)),
                      DataCell(_tableCell(r.stages, width: 160)),
                      DataCell(
                        buildExecutedTodayTrackingTableCell(
                          ExecutedTodayCellContent(
                            dateLabel: r.executedTodayDateLabel,
                            body: r.executedTodayBody,
                          ),
                          width: 200,
                        ),
                      ),
                      DataCell(_tableCell(r.planDetails, width: 200)),
                      if (showExec)
                        DataCell(_tableCell(r.actualExecution, width: 220)),
                      DataCell(_tableCell(r.plannedCheckin, width: 90)),
                      if (showExec) ...[
                        DataCell(_tableCell(r.actualCheckin, width: 90)),
                        DataCell(_tableCell(r.actualCheckout, width: 90)),
                        DataCell(_tableCell(r.hours, width: 80)),
                        DataCell(
                          Padding(
                            padding: const EdgeInsets.symmetric(
                              vertical: kWorkPlanTableCellVerticalPadding,
                              horizontal: kWorkPlanTableCellHorizontalPadding,
                            ),
                            child: SizedBox(
                              width: 80,
                              child: r.photoCount <= 0
                                  ? const Text('—', style: kWorkPlanTableCellTextStyle)
                                  : InkWell(
                                      onTap: () => _openPhotoGallery(r),
                                      child: Row(
                                        children: [
                                          const Icon(
                                            Icons.photo_library_outlined,
                                            size: 18,
                                            color: Color(0xFF1B5E20),
                                          ),
                                          const SizedBox(width: 4),
                                          Text(
                                            '${r.photoCount}',
                                            style: kWorkPlanTableCellTextStyle
                                                .copyWith(
                                              color: const Color(0xFF1B5E20),
                                              fontWeight: FontWeight.w600,
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                            ),
                          ),
                        ),
                      ],
                      DataCell(_tableCell(r.notes, width: 180)),
                      if (showExec) ...[
                        DataCell(_tableCell(r.status, width: 110)),
                        DataCell(_tableCell(r.cancelReason, width: 140)),
                      ],
                    ],
                  ),
                )
                .toList(),
          ),
        ),
      ),
    );
  }
}
