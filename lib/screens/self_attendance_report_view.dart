import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:intl/intl.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:printing/printing.dart';

import '../models/project_model.dart';
import '../models/self_attendance_model.dart';
import '../models/self_worker_model.dart';
import '../models/user_model.dart';
import '../services/api_storage_service.dart';
import '../services/storage_service.dart';
import '../utils/pdf_share.dart';
import '../utils/self_plan_dates.dart';

/// عرض حضور وانصراف الذاتي داخل تقارير الذاتي — قراءة فقط.
class SelfAttendanceReportView extends StatefulWidget {
  final UserModel currentUser;

  const SelfAttendanceReportView({super.key, required this.currentUser});

  @override
  State<SelfAttendanceReportView> createState() =>
      _SelfAttendanceReportViewState();
}

class _SelfAttendanceReportViewState extends State<SelfAttendanceReportView> {
  final _hScrollController = ScrollController();
  late DateTime _dateFrom;
  late DateTime _dateTo;
  List<ProjectModel> _projects = [];
  List<SelfWorkerModel> _workers = [];
  ProjectModel? _selectedProject;
  SelfWorkerModel? _selectedWorker;
  String _specialtyFilter = 'all';
  String _statusFilter = 'all';
  List<SelfAttendanceModel> _rows = [];
  bool _loading = false;
  int? _deletingRecordId;
  bool _hasSearched = false;

  @override
  void initState() {
    super.initState();
    final today = selfPlanTodayOnly();
    _dateFrom = today;
    _dateTo = today;
    _loadFilters();
    WidgetsBinding.instance.addPostFrameCallback((_) => _runReport());
  }

  @override
  void dispose() {
    _hScrollController.dispose();
    super.dispose();
  }

  Future<void> _loadFilters() async {
    final db = getStorage();
    try {
      final projects = await db.getProjects();
      var workers = <SelfWorkerModel>[];
      if (db is ApiStorageService) {
        workers = await db.listSelfWorkers(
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
          content: Text('تعذر تحميل فلاتر الحضور: $e'),
          backgroundColor: Colors.orange,
        ),
      );
    }
  }

  Future<void> _pickDate({required bool from}) async {
    final today = selfPlanTodayOnly();
    final picked = await showDatePicker(
      context: context,
      initialDate: from ? _dateFrom : _dateTo,
      firstDate: today.subtract(const Duration(days: 3650)),
      lastDate: today.add(const Duration(days: 90)),
    );
    if (picked == null || !mounted) return;
    setState(() {
      if (from) {
        _dateFrom = selfPlanDateOnly(picked);
        if (_dateTo.isBefore(_dateFrom)) _dateTo = _dateFrom;
      } else {
        _dateTo = selfPlanDateOnly(picked);
        if (_dateTo.isBefore(_dateFrom)) _dateFrom = _dateTo;
      }
    });
  }

  Future<void> _runReport() async {
    final db = getStorage();
    if (db is! ApiStorageService) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('حضور وانصراف الذاتي يتطلب الاتصال بالخادم'),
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
      final rows = await db.getSelfAttendance(
        actorUserId: widget.currentUser.id,
        from: selfPlanFormatYmd(_dateFrom),
        to: selfPlanFormatYmd(_dateTo),
        workerId: _selectedWorker?.id,
        specialty: _specialtyFilter == 'all' ? null : _specialtyFilter,
        projectId: _selectedProject?.id,
        status: _statusFilter == 'all' ? null : _statusFilter,
      );
      if (!mounted) return;
      setState(() {
        _rows = rows;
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
          content: Text('تعذر تحميل تقرير الحضور: $e'),
          backgroundColor: Colors.red,
        ),
      );
    }
  }


  bool get _canDelete => widget.currentUser.isPrimaryAppAdmin;

  Future<void> _deleteRow(SelfAttendanceModel row) async {
    if (!_canDelete || row.id == null) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('حذف سجل الحضور'),
        content: Text(
          'حذف حضور وانصراف ${row.workerName ?? 'العامل'} '
          'في ${row.attendanceDate.replaceAll('-', '/')}؟',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('إلغاء'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            style: FilledButton.styleFrom(backgroundColor: Colors.red),
            child: const Text('حذف'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    final db = getStorage();
    if (db is! ApiStorageService) return;
    setState(() => _deletingRecordId = row.id);
    try {
      await db.deleteSelfAttendance(
        actorUserId: widget.currentUser.id,
        workerId: row.workerId,
        attendanceDate: row.attendanceDate,
      );
      if (!mounted) return;
      setState(() => _rows.removeWhere((item) => item.id == row.id));
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('تم حذف سجل ${row.workerName ?? 'العامل'}'),
        ),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('تعذر الحذف: $e'),
          backgroundColor: Colors.red,
        ),
      );
    } finally {
      if (mounted) setState(() => _deletingRecordId = null);
    }
  }

  int _countStatus(String status) =>
      _rows.where((row) => row.status == status).length;

  int get _notCheckedOut => _rows
      .where(
        (row) => row.status == 'present' && row.actualCheckout == null,
      )
      .length;

  ({int background, int foreground, int border}) _statusColors(
    SelfAttendanceModel row,
  ) {
    if (row.status == 'present' && row.actualCheckout == null) {
      return (
        background: 0xFFEEF7CC,
        foreground: 0xFF3F6212,
        border: 0xFF84CC16,
      );
    }
    switch (row.status) {
      case 'present':
        return (
          background: 0xFFDFF3E4,
          foreground: 0xFF14532D,
          border: 0xFF2E7D32,
        );
      case 'absent':
        return (
          background: 0xFFFDE3E3,
          foreground: 0xFF8B1E1E,
          border: 0xFFC62828,
        );
      case 'leave':
        return (
          background: 0xFFE3ECFD,
          foreground: 0xFF1E3A8A,
          border: 0xFF2563EB,
        );
      default:
        return (
          background: 0xFFF1F5F9,
          foreground: 0xFF334155,
          border: 0xFF64748B,
        );
    }
  }

  Future<void> _exportPdf() async {
    if (_rows.isEmpty) return;
    final fontBase = await PdfGoogleFonts.tajawalRegular();
    final fontBold = await PdfGoogleFonts.tajawalBold();
    final theme = pw.ThemeData.withFont(base: fontBase, bold: fontBold);
    pw.ImageProvider? logoImage;
    try {
      final logoBytes = await rootBundle.load('assets/images/logo.png');
      logoImage = pw.MemoryImage(logoBytes.buffer.asUint8List());
    } catch (_) {}

    pw.Widget header(String text) => pw.Padding(
          padding: const pw.EdgeInsets.symmetric(horizontal: 5, vertical: 7),
          child: pw.Text(
            text,
            textDirection: pw.TextDirection.rtl,
            style: pw.TextStyle(
              fontSize: 8,
              fontWeight: pw.FontWeight.bold,
              color: PdfColors.green900,
            ),
          ),
        );
    pw.Widget cell(String? text) => pw.Padding(
          padding: const pw.EdgeInsets.symmetric(horizontal: 5, vertical: 6),
          child: pw.Text(
            (text ?? '').trim().isEmpty ? '—' : text!.trim(),
            textDirection: pw.TextDirection.rtl,
            style: const pw.TextStyle(fontSize: 7.5),
          ),
        );

    pw.Widget statusCell(SelfAttendanceModel row) {
      final colors = _statusColors(row);
      return pw.Padding(
        padding: const pw.EdgeInsets.symmetric(horizontal: 4, vertical: 4),
        child: pw.Container(
          padding: const pw.EdgeInsets.symmetric(horizontal: 6, vertical: 4),
          decoration: pw.BoxDecoration(
            color: PdfColor.fromInt(colors.background),
            border: pw.Border.all(
              color: PdfColor.fromInt(colors.border),
              width: 0.8,
            ),
            borderRadius: pw.BorderRadius.circular(4),
          ),
          child: pw.Text(
            row.displayStatusLabel,
            textDirection: pw.TextDirection.rtl,
            textAlign: pw.TextAlign.center,
            style: pw.TextStyle(
              fontSize: 7.5,
              fontWeight: pw.FontWeight.bold,
              color: PdfColor.fromInt(colors.foreground),
            ),
          ),
        ),
      );
    }

    final doc = pw.Document(theme: theme);
    doc.addPage(
      pw.MultiPage(
        theme: theme,
        pageFormat: PdfPageFormat.a4.landscape,
        margin: const pw.EdgeInsets.symmetric(horizontal: 20, vertical: 18),
        textDirection: pw.TextDirection.rtl,
        build: (_) => [
          if (logoImage != null)
            pw.Center(
              child: pw.Container(
                height: 48,
                margin: const pw.EdgeInsets.only(bottom: 8),
                child: pw.Image(logoImage, fit: pw.BoxFit.contain),
              ),
            ),
          pw.Center(
            child: pw.Text(
              'حضور وانصراف الذاتي',
              textDirection: pw.TextDirection.rtl,
              style: pw.TextStyle(
                fontSize: 15,
                fontWeight: pw.FontWeight.bold,
                color: PdfColors.green900,
              ),
            ),
          ),
          pw.SizedBox(height: 6),
          pw.Text(
            'من ${selfPlanFormatYmd(_dateFrom)} إلى ${selfPlanFormatYmd(_dateTo)} — حاضر: ${_countStatus('present')}، غائب: ${_countStatus('absent')}، إجازة: ${_countStatus('leave')}، لم ينصرفوا: $_notCheckedOut',
            textDirection: pw.TextDirection.rtl,
            style: const pw.TextStyle(fontSize: 9),
          ),
          pw.SizedBox(height: 10),
          pw.Table(
            border: pw.TableBorder.all(width: 0.4, color: PdfColors.grey600),
            children: [
              pw.TableRow(
                decoration: const pw.BoxDecoration(color: PdfColors.grey300),
                children: [
                  header('التاريخ'),
                  header('العامل'),
                  header('التخصص'),
                  header('المشروع'),
                  header('مكان العمل'),
                  header('الحالة'),
                  header('الحضور'),
                  header('الانصراف'),
                  header('الساعات'),
                  header('التأخير'),
                  header('ملاحظات'),
                ],
              ),
              ..._rows.map(
                (row) => pw.TableRow(
                  children: [
                    cell(row.attendanceDate.replaceAll('-', '/')),
                    cell(row.workerName),
                    cell(row.workerSpecialty),
                    cell(row.projectName),
                    cell(row.workLocation),
                    statusCell(row),
                    cell(row.actualCheckin),
                    cell(row.actualCheckout),
                    cell(row.totalHoursLabel),
                    cell(row.lateLabel),
                    cell(row.notes),
                  ],
                ),
              ),
            ],
          ),
        ],
      ),
    );
    final bytes = await doc.save();
    await sharePdfBytes(
      bytes,
      'حضور_وانصراف_الذاتي_${selfPlanFormatYmd(_dateFrom)}_${selfPlanFormatYmd(_dateTo)}.pdf',
    );
  }

  Widget _dateField({
    required String label,
    required DateTime value,
    required VoidCallback onPick,
  }) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.end,
      children: [
        Expanded(
          child: InputDecorator(
            decoration: InputDecoration(
              labelText: label,
              border: const OutlineInputBorder(),
            ),
            child: Text(
              DateFormat('yyyy/MM/dd').format(value),
              style: const TextStyle(fontWeight: FontWeight.w600),
            ),
          ),
        ),
        const SizedBox(width: 8),
        TextButton(onPressed: onPick, child: const Text('تغيير')),
      ],
    );
  }

  Widget _summaryChip(String label, int count) {
    return Chip(label: Text('$label: $count'));
  }

  Widget _tableCell(String? text, {required double width}) {
    final display = (text ?? '').trim().isEmpty ? '—' : text!.trim();
    return SizedBox(
      width: width,
      child: Text(display, softWrap: true),
    );
  }

  Widget _statusBadge(SelfAttendanceModel row) {
    final colors = _statusColors(row);
    return SizedBox(
      width: 150,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
        decoration: BoxDecoration(
          color: Color(colors.background),
          border: Border.all(color: Color(colors.border)),
          borderRadius: BorderRadius.circular(999),
        ),
        child: Text(
          row.displayStatusLabel,
          textAlign: TextAlign.center,
          softWrap: true,
          style: TextStyle(
            color: Color(colors.foreground),
            fontWeight: FontWeight.bold,
          ),
        ),
      ),
    );
  }

  Widget _buildTable() {
    if (!_hasSearched) {
      return Center(
        child: Text(
          'اضغط «تحديث» بعد ضبط الفلاتر',
          style: TextStyle(color: Colors.grey.shade600),
        ),
      );
    }
    if (_rows.isEmpty) {
      return Center(
        child: Text(
          'لا توجد سجلات حضور تطابق الفلاتر',
          style: TextStyle(color: Colors.grey.shade600),
        ),
      );
    }
    DataColumn header(String label) => DataColumn(
          label: Text(
            label,
            style: const TextStyle(fontWeight: FontWeight.bold),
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
            dataRowMaxHeight: double.infinity,
            columns: [
              header('التاريخ'),
              header('العامل'),
              header('التخصص'),
              header('المشروع'),
              header('مكان العمل'),
              header('الحالة'),
              header('الحضور'),
              header('الانصراف'),
              header('الساعات'),
              header('التأخير'),
              header('ملاحظات'),
              if (_canDelete) header('إجراء'),
            ],
            rows: _rows
                .map(
                  (row) => DataRow(
                    cells: [
                      DataCell(
                        _tableCell(
                          row.attendanceDate.replaceAll('-', '/'),
                          width: 96,
                        ),
                      ),
                      DataCell(_tableCell(row.workerName, width: 120)),
                      DataCell(_tableCell(row.workerSpecialty, width: 72)),
                      DataCell(_tableCell(row.projectName, width: 130)),
                      DataCell(_tableCell(row.workLocation, width: 150)),
                      DataCell(_statusBadge(row)),
                      DataCell(_tableCell(row.actualCheckin, width: 80)),
                      DataCell(_tableCell(row.actualCheckout, width: 80)),
                      DataCell(_tableCell(row.totalHoursLabel, width: 80)),
                      DataCell(_tableCell(row.lateLabel, width: 90)),
                      DataCell(_tableCell(row.notes, width: 180)),
                      if (_canDelete)
                        DataCell(
                          IconButton(
                            tooltip: 'حذف السجل',
                            onPressed: _deletingRecordId == row.id
                                ? null
                                : () => _deleteRow(row),
                            icon: _deletingRecordId == row.id
                                ? const SizedBox(
                                    width: 20,
                                    height: 20,
                                    child: CircularProgressIndicator(
                                      strokeWidth: 2,
                                    ),
                                  )
                                : const Icon(
                                    Icons.delete_outline,
                                    color: Colors.red,
                                  ),
                          ),
                        ),
                    ],
                  ),
                )
                .toList(),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Column(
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
                  'حضور وانصراف الذاتي',
                  style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold),
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 4),
                Text(
                  'قراءة فقط — الساعات من الحضور للانصراف من غير خصم بريك',
                  style: TextStyle(fontSize: 13, color: Colors.grey.shade700),
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 16),
                _dateField(
                  label: 'من تاريخ',
                  value: _dateFrom,
                  onPick: () => _pickDate(from: true),
                ),
                const SizedBox(height: 8),
                _dateField(
                  label: 'إلى تاريخ',
                  value: _dateTo,
                  onPick: () => _pickDate(from: false),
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
                      (worker) => DropdownMenuItem<SelfWorkerModel?>(
                        value: worker,
                        child: Text(
                          '${worker.name}${worker.isActive ? '' : ' (موقوف)'}',
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    ),
                  ],
                  onChanged: (value) =>
                      setState(() => _selectedWorker = value),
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
                  onChanged: (value) =>
                      setState(() => _specialtyFilter = value ?? 'all'),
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
                      (project) => DropdownMenuItem<ProjectModel?>(
                        value: project,
                        child: Text(
                          project.name,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    ),
                  ],
                  onChanged: (value) =>
                      setState(() => _selectedProject = value),
                ),
                const SizedBox(height: 8),
                DropdownButtonFormField<String>(
                  value: _statusFilter,
                  decoration: const InputDecoration(
                    labelText: 'الحالة',
                    border: OutlineInputBorder(),
                  ),
                  items: const [
                    DropdownMenuItem(value: 'all', child: Text('الكل')),
                    DropdownMenuItem(value: 'present', child: Text('حاضر')),
                    DropdownMenuItem(value: 'absent', child: Text('غائب')),
                    DropdownMenuItem(value: 'leave', child: Text('إجازة')),
                  ],
                  onChanged: (value) =>
                      setState(() => _statusFilter = value ?? 'all'),
                ),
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
                      : const Icon(Icons.refresh),
                  label: Text(_loading ? 'جاري التحديث...' : 'تحديث'),
                  style: FilledButton.styleFrom(
                    backgroundColor: const Color(0xFF1B5E20),
                    padding: const EdgeInsets.symmetric(vertical: 14),
                  ),
                ),
                if (_hasSearched && _rows.isNotEmpty) ...[
                  const SizedBox(height: 12),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      _summaryChip('حاضر', _countStatus('present')),
                      _summaryChip('غائب', _countStatus('absent')),
                      _summaryChip('إجازة', _countStatus('leave')),
                      _summaryChip('لم ينصرفوا', _notCheckedOut),
                    ],
                  ),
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
        Expanded(flex: 10, child: _buildTable()),
      ],
    );
  }
}
