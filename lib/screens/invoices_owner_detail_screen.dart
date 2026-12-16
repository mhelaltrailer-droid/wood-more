import 'dart:convert';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:qr_flutter/qr_flutter.dart';

import '../core/invoices_owner_constants.dart';
import '../utils/egypt_local_time.dart';
import '../models/invoices_owner_model.dart';
import '../models/reports_sys_model.dart';
import '../models/user_model.dart';
import '../services/api_storage_service.dart';
import '../services/storage_service.dart';
import '../widgets/invoices_owner_timeline.dart';
import '../widgets/reports_sys_attachments_panel.dart';
import '../utils/invoices_owner_new_pdf.dart';
import '../utils/invoices_owner_om_checklist_pdf.dart';
import '../utils/invoices_owner_qr_share_print.dart';
import 'invoices_owner_form_screen.dart';
import 'invoices_owner_prepare_attachment_screen.dart';
import 'invoices_owner_verify_screen.dart';

String _invoicesOwnerErrorText(Object error) {
  final text = '$error';
  if (text.contains('extract_number_required')) {
    return 'رقم المستخلص مطلوب عند الاعتماد والإرسال';
  }
  if (text.contains('extract_number_taken')) {
    return 'رقم المستخلص مستخدم لمستخلص آخر';
  }
  return text;
}

class InvoicesOwnerDetailScreen extends StatefulWidget {
  final UserModel currentUser;
  final int invoiceId;

  const InvoicesOwnerDetailScreen({
    super.key,
    required this.currentUser,
    required this.invoiceId,
  });

  @override
  State<InvoicesOwnerDetailScreen> createState() =>
      _InvoicesOwnerDetailScreenState();
}

class _InvoicesOwnerDetailScreenState extends State<InvoicesOwnerDetailScreen> {
  final _storage = getStorage();
  final _returnReasonController = TextEditingController();
  final _approveNotesController = TextEditingController();
  final _extractNumberController = TextEditingController();

  InvoicesOwnerModel? _invoice;
  List<InvoicesOwnerChainMember> _chain = const [];
  int? _approveToUserId;
  int? _returnToUserId;
  bool _loading = true;
  bool _acting = false;
  bool _exportingPdf = false;
  String? _error;
  final Map<String, bool> _omChecklistDraft = {
    for (final item in invoicesOwnerOmChecklistItems) item.key: false,
  };
  late final Map<String, TextEditingController> _omNoteControllers;

  @override
  void initState() {
    super.initState();
    _omNoteControllers = {
      for (final item in invoicesOwnerOmChecklistItems)
        item.key: TextEditingController(),
    };
    _load();
  }

  @override
  void dispose() {
    _returnReasonController.dispose();
    _approveNotesController.dispose();
    _extractNumberController.dispose();
    for (final c in _omNoteControllers.values) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      if (_storage is! ApiStorageService) {
        throw Exception('Invoices (Owner) يتطلب اتصال API');
      }
      final invoice = await _storage.getInvoicesOwnerDetail(
        widget.invoiceId,
        userId: widget.currentUser.id,
      );
      final chain = await _storage.getInvoicesOwnerChain(
        userId: widget.currentUser.id,
        status: invoice.status,
      );
      if (!mounted) return;
      setState(() {
        _invoice = invoice;
        _extractNumberController.text = invoice.extractNumber ?? '';
        _chain = chain.members;
        _approveToUserId = chain.defaultApproveUserId;
        _returnToUserId = chain.defaultReturnUserId;
        for (final item in invoicesOwnerOmChecklistItems) {
          final entry = invoice.omChecklist[item.key];
          _omChecklistDraft[item.key] = entry?.checked == true;
          _omNoteControllers[item.key]!.text = entry?.note ?? '';
        }
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = '$e';
      });
    }
  }

  List<ReportsSysAttachmentModel> _asReportsSysAttachments(
    List<InvoicesOwnerAttachmentModel> list,
  ) {
    return list
        .map(
          (a) => ReportsSysAttachmentModel(
            id: a.id,
            fileName: a.fileName,
            mimeType: a.mimeType,
            sizeBytes: a.sizeBytes,
            createdAt: a.createdAt,
          ),
        )
        .toList();
  }

  Future<void> _approve() async {
    if (_storage is! ApiStorageService) return;
    setState(() => _acting = true);
    try {
      final notes = _approveNotesController.text.trim();
      final isOmFinal =
          _invoice?.status == invoicesOwnerStatusPendingOm &&
          widget.currentUser.isOperationManager;
      final needsExtract = _invoice?.status == invoicesOwnerStatusPendingTo &&
          _invoice?.extractNumberLocked != true;
      if (needsExtract && _extractNumberController.text.trim().isEmpty) {
        if (!mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('رقم المستخلص مطلوب عند الاعتماد والإرسال')),
        );
        setState(() => _acting = false);
        return;
      }
      if (!isOmFinal && _approveToUserId == null) {
        if (!mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('اختر الشخص المرسل إليه')),
        );
        setState(() => _acting = false);
        return;
      }
      await _storage.approveInvoicesOwner(
        invoiceId: widget.invoiceId,
        userId: widget.currentUser.id,
        notes: notes.isEmpty ? null : notes,
        toUserId: isOmFinal ? null : _approveToUserId,
        extractNumber: needsExtract ? _extractNumberController.text.trim() : null,
        omChecklist: isOmFinal ? _omChecklistDraftEntries() : null,
      );
      if (!mounted) return;
      Navigator.of(context).pop(true);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(_invoicesOwnerErrorText(e)), backgroundColor: Colors.red),
      );
    } finally {
      if (mounted) setState(() => _acting = false);
    }
  }

  Future<void> _editExtractNumber() async {
    if (_storage is! ApiStorageService) return;
    final controller = TextEditingController(text: _invoice?.extractNumber ?? '');
    final saved = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('تعديل رقم المستخلص'),
        content: TextField(
          controller: controller,
          decoration: const InputDecoration(
            labelText: 'رقم المستخلص',
            border: OutlineInputBorder(),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: const Text('إلغاء'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(controller.text.trim()),
            child: const Text('حفظ'),
          ),
        ],
      ),
    );
    controller.dispose();
    if (saved == null || saved.isEmpty || !mounted) return;
    setState(() => _acting = true);
    try {
      await _storage.updateInvoicesOwnerExtractNumber(
        invoiceId: widget.invoiceId,
        userId: widget.currentUser.id,
        extractNumber: saved,
      );
      if (!mounted) return;
      await _load();
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(_invoicesOwnerErrorText(e)), backgroundColor: Colors.red),
      );
    } finally {
      if (mounted) setState(() => _acting = false);
    }
  }

  Map<String, InvoicesOwnerOmChecklistEntry> _omChecklistDraftEntries() {
    return {
      for (final item in invoicesOwnerOmChecklistItems)
        item.key: InvoicesOwnerOmChecklistEntry(
          checked: _omChecklistDraft[item.key] == true,
          note: invoicesOwnerClampOmChecklistNote(
            _omNoteControllers[item.key]!.text,
          ),
        ),
    };
  }

  Future<void> _saveOmChecklistAfterApproval() async {
    if (_storage is! ApiStorageService) return;
    if (!widget.currentUser.isPrimaryAppAdmin) return;
    if (_invoice?.status != invoicesOwnerStatusApproved) return;
    setState(() => _acting = true);
    try {
      final updated = await _storage.updateInvoicesOwnerOmChecklist(
        invoiceId: widget.invoiceId,
        userId: widget.currentUser.id,
        omChecklist: _omChecklistDraftEntries(),
      );
      if (!mounted) return;
      setState(() {
        _invoice = updated;
        for (final item in invoicesOwnerOmChecklistItems) {
          final entry = updated.omChecklist[item.key];
          _omChecklistDraft[item.key] = entry?.checked == true;
          _omNoteControllers[item.key]!.text = entry?.note ?? '';
        }
      });
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('تم حفظ قائمة المراجعة')),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('$e'), backgroundColor: Colors.red),
      );
    } finally {
      if (mounted) setState(() => _acting = false);
    }
  }

  Future<void> _exportOmChecklistPdf() async {
    final invoice = _invoice;
    if (invoice == null) return;
    if (!widget.currentUser.isOperationManager) return;
    if (invoice.status != invoicesOwnerStatusApproved) return;
    setState(() => _exportingPdf = true);
    try {
      await shareInvoicesOwnerOmChecklistPdf(
        projectName: invoice.projectName,
        checklist: invoice.omChecklist,
        actions: invoice.pathActions,
        invoiceId: invoice.id,
        verifyToken: invoice.verifyToken,
        isFullyApproved: invoice.status == invoicesOwnerStatusApproved,
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('$e'), backgroundColor: Colors.red),
      );
    } finally {
      if (mounted) setState(() => _exportingPdf = false);
    }
  }

  Widget _buildOmChecklistCard({required bool editable}) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              editable
                  ? 'قائمة مراجعة مدير العمليات (اختياري)'
                  : 'قائمة مراجعة مدير العمليات',
              style: const TextStyle(fontWeight: FontWeight.bold),
            ),
            const SizedBox(height: 8),
            ...invoicesOwnerOmChecklistItems.map((item) {
              final entry = _invoice?.omChecklist[item.key];
              final checked = editable
                  ? (_omChecklistDraft[item.key] == true)
                  : (entry?.checked == true);
              final note = editable
                  ? _omNoteControllers[item.key]!.text
                  : (entry?.note ?? '');
              return Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    if (editable)
                      CheckboxListTile(
                        contentPadding: EdgeInsets.zero,
                        dense: true,
                        controlAffinity: ListTileControlAffinity.leading,
                        title: Text(item.label),
                        value: checked,
                        onChanged: _acting
                            ? null
                            : (v) {
                                setState(() {
                                  _omChecklistDraft[item.key] = v == true;
                                });
                              },
                      )
                    else
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        dense: true,
                        leading: Icon(
                          checked
                              ? Icons.check_box
                              : Icons.check_box_outline_blank,
                          color: checked
                              ? const Color(0xFF1B5E20)
                              : Colors.grey,
                        ),
                        title: Text(item.label),
                      ),
                    if (editable)
                      TextField(
                        controller: _omNoteControllers[item.key],
                        enabled: !_acting,
                        maxLines: 3,
                        maxLength: invoicesOwnerOmChecklistNoteMaxChars,
                        decoration: const InputDecoration(
                          labelText: 'الملاحظات',
                          border: OutlineInputBorder(),
                          alignLabelWithHint: true,
                        ),
                      )
                    else if (note.trim().isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(right: 40, bottom: 4),
                        child: Text(
                          note,
                          textAlign: TextAlign.right,
                          style: TextStyle(color: Colors.grey.shade800),
                        ),
                      ),
                  ],
                ),
              );
            }),
          ],
        ),
      ),
    );
  }
  Future<void> _returnForReview() async {
    if (_storage is! ApiStorageService) return;
    final reason = _returnReasonController.text.trim();
    if (reason.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('سبب الإعادة مطلوب')),
      );
      return;
    }
    if (_returnToUserId == null) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('اختر الشخص المعاد إليه')),
      );
      return;
    }
    setState(() => _acting = true);
    try {
      await _storage.returnInvoicesOwner(
        invoiceId: widget.invoiceId,
        userId: widget.currentUser.id,
        reason: reason,
        toUserId: _returnToUserId,
        extractNumber: _invoice?.status == invoicesOwnerStatusPendingTo &&
                _invoice?.extractNumberLocked != true
            ? _extractNumberController.text.trim()
            : null,
      );
      if (!mounted) return;
      Navigator.of(context).pop(true);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(_invoicesOwnerErrorText(e)),
          backgroundColor: Colors.red,
        ),
      );
    } finally {
      if (mounted) setState(() => _acting = false);
    }
  }

  Future<void> _openEdit() async {
    final invoice = _invoice;
    if (invoice == null) return;
    final changed = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => InvoicesOwnerFormScreen(
          currentUser: widget.currentUser,
          existing: invoice,
        ),
      ),
    );
    if (changed == true && mounted) Navigator.of(context).pop(true);
  }

  Future<void> _deleteInvoice() async {
    if (_storage is! ApiStorageService) return;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('حذف المستخلص'),
        content: const Text(
          'هل تريد حذف هذا المستخلص بالكامل مع كل المرفقات؟ لا يمكن التراجع.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('إلغاء'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('حذف'),
          ),
        ],
      ),
    );
    if (ok != true) return;
    setState(() => _acting = true);
    try {
      await _storage.deleteInvoicesOwner(
        invoiceId: widget.invoiceId,
        userId: widget.currentUser.id,
      );
      if (!mounted) return;
      Navigator.of(context).pop(true);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('$e'), backgroundColor: Colors.red),
      );
    } finally {
      if (mounted) setState(() => _acting = false);
    }
  }

  Future<void> _deleteAttachment(int attachmentId) async {
    if (_storage is! ApiStorageService) return;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('حذف المرفق'),
        content: const Text(
          'حذف هذا الملف نهائياً من قاعدة البيانات؟ لا يمكن التراجع.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('إلغاء'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('حذف'),
          ),
        ],
      ),
    );
    if (ok != true) return;
    setState(() => _acting = true);
    try {
      final updated = await _storage.deleteInvoicesOwnerAttachment(
        invoiceId: widget.invoiceId,
        attachmentId: attachmentId,
        userId: widget.currentUser.id,
      );
      if (!mounted) return;
      setState(() => _invoice = updated);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('$e'), backgroundColor: Colors.red),
      );
    } finally {
      if (mounted) setState(() => _acting = false);
    }
  }

  bool _isAllowedFile(String name, String? mime) {
    final n = name.toLowerCase();
    final m = (mime ?? '').toLowerCase();
    final isPdf = m == 'application/pdf' || n.endsWith('.pdf');
    final isExcel = m.contains('excel') ||
        m.contains('spreadsheet') ||
        n.endsWith('.xls') ||
        n.endsWith('.xlsx') ||
        n.endsWith('.xlsm');
    return isPdf || isExcel;
  }

  String _mimeFromExtension(String? extension) {
    switch (extension?.toLowerCase()) {
      case 'pdf':
        return 'application/pdf';
      case 'xls':
        return 'application/vnd.ms-excel';
      case 'xlsx':
        return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      case 'xlsm':
        return 'application/vnd.ms-excel.sheet.macroenabled.12';
      default:
        return 'application/octet-stream';
    }
  }

  Future<Map<String, dynamic>?> _pickSingleAttachmentFile() async {
    final result = await FilePicker.pickFiles(
      allowMultiple: false,
      type: FileType.custom,
      allowedExtensions: const ['pdf', 'xls', 'xlsx', 'xlsm'],
      withData: true,
    );
    if (result == null || result.files.isEmpty) return null;
    final f = result.files.first;
    final bytes = f.bytes;
    if (bytes == null) return null;
    if (bytes.length > invoicesOwnerMaxAttachmentBytes) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              'الملف ${f.name} أكبر من ${invoicesOwnerMaxAttachmentSizeLabel()} — استخدم «تجهيز المرفق»',
            ),
            backgroundColor: Colors.red,
          ),
        );
      }
      return null;
    }
    final mime = _mimeFromExtension(f.extension);
    if (!_isAllowedFile(f.name, mime)) return null;
    return {
      'file_name': f.name,
      'mime_type': mime,
      'data_base64': base64Encode(bytes),
      'size_bytes': bytes.length,
    };
  }

  Future<void> _uploadAttachmentMap(Map<String, dynamic> file) async {
    if (_storage is! ApiStorageService) return;
    setState(() => _acting = true);
    try {
      final updated = await _storage.addInvoicesOwnerAttachment(
        invoiceId: widget.invoiceId,
        userId: widget.currentUser.id,
        fileName: file['file_name'] as String,
        mimeType: file['mime_type'] as String,
        dataBase64: file['data_base64'] as String,
        sizeBytes: file['size_bytes'] as int,
      );
      if (!mounted) return;
      setState(() => _invoice = updated);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('$e'), backgroundColor: Colors.red),
      );
    } finally {
      if (mounted) setState(() => _acting = false);
    }
  }

  Future<void> _addAttachment() async {
    if (_storage is! ApiStorageService) return;
    final d = _invoice;
    if (d == null) return;
    if (d.attachments.length >= invoicesOwnerMaxAttachments) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('الحد الأقصى $invoicesOwnerMaxAttachments ملفات'),
        ),
      );
      return;
    }
    final file = await _pickSingleAttachmentFile();
    if (file == null) return;
    await _uploadAttachmentMap(file);
  }

  Future<void> _prepareAndAddAttachment() async {
    if (_storage is! ApiStorageService) return;
    final d = _invoice;
    if (d == null) return;
    if (d.attachments.length >= invoicesOwnerMaxAttachments) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('الحد الأقصى $invoicesOwnerMaxAttachments ملفات'),
        ),
      );
      return;
    }
    final result = await Navigator.of(context).push<InvoicesOwnerNewPdfResult>(
      MaterialPageRoute(
        builder: (_) => const InvoicesOwnerPrepareAttachmentScreen(),
      ),
    );
    if (result == null || !mounted) return;
    if (result.sizeBytes > invoicesOwnerMaxAttachmentBytes) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            'الملف أكبر من ${invoicesOwnerMaxAttachmentSizeLabel()}',
          ),
          backgroundColor: Colors.red,
        ),
      );
      return;
    }
    await _uploadAttachmentMap({
      'file_name': result.fileName,
      'mime_type': 'application/pdf',
      'data_base64': base64Encode(result.bytes),
      'size_bytes': result.sizeBytes,
    });
  }

  Future<void> _replaceAttachment(int index) async {
    if (_storage is! ApiStorageService) return;
    final d = _invoice;
    if (d == null || index < 0 || index >= d.attachments.length) return;
    final attachment = d.attachments[index];
    final file = await _pickSingleAttachmentFile();
    if (file == null) return;
    setState(() => _acting = true);
    try {
      final updated = await _storage.replaceInvoicesOwnerAttachment(
        invoiceId: widget.invoiceId,
        attachmentId: attachment.id,
        userId: widget.currentUser.id,
        fileName: file['file_name'] as String,
        mimeType: file['mime_type'] as String,
        dataBase64: file['data_base64'] as String,
        sizeBytes: file['size_bytes'] as int,
      );
      if (!mounted) return;
      setState(() => _invoice = updated);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('$e'), backgroundColor: Colors.red),
      );
    } finally {
      if (mounted) setState(() => _acting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final fmt = DateFormat('dd/MM/yyyy HH:mm', 'ar');
    return Scaffold(
      appBar: AppBar(
        title: const Text(invoicesOwnerHomeIconLabel),
        backgroundColor: const Color(0xFF1B5E20),
        foregroundColor: Colors.white,
        actions: [
          if (_invoice != null &&
              _invoice!.status == invoicesOwnerStatusApproved &&
              widget.currentUser.isOperationManager)
            TextButton.icon(
              onPressed: (_acting || _exportingPdf) ? null : _exportOmChecklistPdf,
              icon: _exportingPdf
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: Colors.white,
                      ),
                    )
                  : const Icon(Icons.picture_as_pdf, color: Colors.white),
              label: const Text(
                'PDF Export',
                style: TextStyle(color: Colors.white),
              ),
            ),
          if (_invoice != null && widget.currentUser.canManageInvoicesOwner)
            IconButton(
              tooltip: 'حذف المستخلص',
              onPressed: _acting ? null : _deleteInvoice,
              icon: const Icon(Icons.delete_outline),
            ),
        ],
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : _error != null
              ? Center(
                  child: Text(_error!, style: const TextStyle(color: Colors.red)),
                )
              : _buildBody(fmt),
    );
  }

  String _buildVerifyUrl(String? token) {
    if (token == null || token.trim().isEmpty) return '';
    return 'https://wood-more-dtnp.onrender.com/#/verify/$token';
  }

  Widget _buildVerifiedBadgeIcon() {
    return CustomPaint(
      size: const Size(14, 14),
      painter: _VerifiedBadgePainter(),
    );
  }

  /// اسم المشروع (أو «—») تحت الـ QR، ومعه علامة الاعتماد فقط عند الاعتماد النهائي.
  Widget _buildQrProjectLabel(
    InvoicesOwnerModel d, {
    required double fontSize,
  }) {
    final isFullyApproved = d.status == invoicesOwnerStatusApproved;
    return Row(
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        Flexible(
          child: Text(
            d.projectName.trim().isEmpty ? '—' : d.projectName.trim(),
            textAlign: TextAlign.center,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              fontSize: fontSize,
              fontWeight: FontWeight.bold,
            ),
          ),
        ),
        if (isFullyApproved) ...[
          const SizedBox(width: 4),
          _buildVerifiedBadgeIcon(),
        ],
      ],
    );
  }

  void _showQrCodeDialog(String url, InvoicesOwnerModel d) {
    showDialog(
      context: context,
      builder: (ctx) => Dialog(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Text(
                'رمز QR للتحقق',
                style: TextStyle(fontWeight: FontWeight.bold, fontSize: 18),
              ),
              const SizedBox(height: 16),
              QrImageView(
                data: url,
                version: QrVersions.auto,
                size: 280,
              ),
              const SizedBox(height: 12),
              SizedBox(
                width: 280,
                child: _buildQrProjectLabel(d, fontSize: 16),
              ),
              const SizedBox(height: 16),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                alignment: WrapAlignment.center,
                children: [
                  OutlinedButton.icon(
                    onPressed: () {
                      final box = ctx.findRenderObject() as RenderBox?;
                      shareInvoiceQr(
                        ctx,
                        url: url,
                        projectName: d.projectName,
                        extractNumber: d.extractNumber,
                        sharePositionOrigin: box == null
                            ? null
                            : box.localToGlobal(Offset.zero) & box.size,
                      );
                    },
                    icon: const Icon(Icons.share),
                    label: const Text('مشاركة'),
                  ),
                  OutlinedButton.icon(
                    onPressed: () => printInvoiceQr(
                      ctx,
                      url: url,
                      projectName: d.projectName,
                      extractNumber: d.extractNumber,
                      date: toEgyptWallClock(d.createdAt),
                    ),
                    icon: const Icon(Icons.print),
                    label: const Text('تجهيز للطباعة'),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              TextButton(
                onPressed: () => Navigator.of(ctx).pop(),
                child: const Text('إغلاق'),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildTimelineCard(InvoicesOwnerModel d) {
    final hasToken = d.verifyToken != null && d.verifyToken!.trim().isNotEmpty;
    final verifyUrl = hasToken ? _buildVerifyUrl(d.verifyToken) : '';
    final isFullyApproved = d.status == invoicesOwnerStatusApproved;

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                const Expanded(
                  child: Text(
                    'مسار المستخلص',
                    style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
                  ),
                ),
                if (hasToken)
                  InkWell(
                    onTap: () => _showQrCodeDialog(verifyUrl, d),
                    child: Column(
                      children: [
                        Container(
                          padding: const EdgeInsets.all(4),
                          decoration: BoxDecoration(
                            border: Border.all(color: const Color(0xFF1B5E20)),
                            borderRadius: BorderRadius.circular(4),
                          ),
                          child: QrImageView(
                            data: verifyUrl,
                            version: QrVersions.auto,
                            size: 60,
                          ),
                        ),
                        const SizedBox(height: 4),
                        SizedBox(
                          width: 70,
                          child: _buildQrProjectLabel(d, fontSize: 10),
                        ),
                      ],
                    ),
                  ),
              ],
            ),
            if (isFullyApproved) ...[
              const SizedBox(height: 8),
              Row(
                children: [
                  const Icon(
                    Icons.verified,
                    color: Color(0xFF1976D2),
                    size: 20,
                  ),
                  const SizedBox(width: 6),
                  Text(
                    'معتمد نهائياً',
                    style: TextStyle(
                      fontWeight: FontWeight.bold,
                      color: Colors.grey.shade800,
                    ),
                  ),
                ],
              ),
            ],
            const SizedBox(height: 12),
            InvoicesOwnerTimeline(actions: d.pathActions),
          ],
        ),
      ),
    );
  }

  Widget _chainDropdown({
    required String label,
    required int? value,
    required ValueChanged<int?> onChanged,
  }) {
    final members = _chain
        .where((m) => m.userId != widget.currentUser.id && m.userId > 0)
        .toList();
    final ids = members.map((m) => m.userId).toSet();
    return DropdownButtonFormField<int>(
      value: value != null && ids.contains(value) ? value : null,
      decoration: InputDecoration(
        labelText: label,
        border: const OutlineInputBorder(),
      ),
      items: [
        for (final member in members)
          DropdownMenuItem(value: member.userId, child: Text(member.label)),
      ],
      onChanged: onChanged,
    );
  }

  Widget _buildBody(DateFormat fmt) {
    final d = _invoice!;
    final user = widget.currentUser;
    final canAct = user.canActOnInvoicesOwnerStatus(d.status) &&
        d.status != invoicesOwnerStatusReturnedCreator &&
        d.status != invoicesOwnerStatusApproved;
    final showOmChecklistEditable = canAct &&
        d.status == invoicesOwnerStatusPendingOm &&
        user.isOperationManager;
    final adminEditOmChecklist =
        user.isPrimaryAppAdmin && d.status == invoicesOwnerStatusApproved;
    final showOmChecklistReadonly =
        d.status == invoicesOwnerStatusApproved &&
        !adminEditOmChecklist &&
        d.hasOmChecklistSaved;
    final canEdit = user.canCreateInvoicesOwner &&
        d.status == invoicesOwnerStatusReturnedCreator &&
        (d.createdByUserId == user.id || d.currentAssigneeUserId == user.id);
    final canManage = user.canManageInvoicesOwner;
    final canAssigneeAttachments = user.canManageInvoicesOwnerAttachmentsAsAssignee(
      status: d.status,
      currentAssigneeUserId: d.currentAssigneeUserId,
    );
    final canDownloadAttachments = user.canDownloadInvoicesOwnerAttachments(
      status: d.status,
      currentAssigneeUserId: d.currentAssigneeUserId,
      createdByUserId: d.createdByUserId,
    );
    final canRemoveAttachment = canManage || canAssigneeAttachments;

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Card(
          child: ListTile(
            title: Text(
              invoicesOwnerProjectHeading(d.projectName, d.extractNumber),
              style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 18),
            ),
            subtitle: Text('${d.statusLabelAr} — ${fmt.format(d.updatedAt)}'),
          ),
        ),
        if (canAct &&
            d.status == invoicesOwnerStatusPendingTo &&
            !d.extractNumberLocked) ...[
          const SizedBox(height: 12),
          TextField(
            controller: _extractNumberController,
            decoration: const InputDecoration(
              labelText: 'رقم المستخلص',
              helperText: 'إلزامي عند الاعتماد والإرسال، واختياري عند الإرجاع',
              border: OutlineInputBorder(),
            ),
          ),
        ],
        if (user.isPrimaryAppAdmin &&
            (d.extractNumber ?? '').trim().isNotEmpty) ...[
          const SizedBox(height: 8),
          Align(
            alignment: Alignment.centerRight,
            child: TextButton(
              onPressed: _acting ? null : _editExtractNumber,
              child: const Text('تعديل رقم المستخلص'),
            ),
          ),
        ],
        if (d.stageNotesForDisplay.isNotEmpty) ...[
          const SizedBox(height: 12),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'ملاحظات المراحل',
                    style: TextStyle(fontWeight: FontWeight.bold),
                  ),
                  const SizedBox(height: 8),
                  ...d.stageNotesForDisplay.map((n) {
                    return Padding(
                      padding: const EdgeInsets.only(bottom: 12),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            n.title,
                            style: const TextStyle(fontWeight: FontWeight.w600),
                          ),
                          const SizedBox(height: 4),
                          Text(n.body),
                          Text(
                            fmt.format(n.at),
                            style: TextStyle(
                              fontSize: 12,
                              color: Colors.grey.shade600,
                            ),
                          ),
                        ],
                      ),
                    );
                  }),
                ],
              ),
            ),
          ),
        ],
        if (d.returnReason != null && d.returnReason!.trim().isNotEmpty) ...[
          const SizedBox(height: 12),
          Card(
            color: Colors.orange.shade50,
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'سبب الإعادة',
                    style: TextStyle(fontWeight: FontWeight.bold),
                  ),
                  const SizedBox(height: 8),
                  Text(d.returnReason!),
                ],
              ),
            ),
          ),
        ],
        const SizedBox(height: 12),
        Text(
          'بواسطة: ${d.createdByUserName}'
          '${d.currentAssigneeUserName != null ? ' — المسند: ${d.currentAssigneeUserName}' : ''}',
          style: TextStyle(color: Colors.grey.shade700),
        ),
        if (d.attachments.isNotEmpty || canAssigneeAttachments) ...[
          const SizedBox(height: 12),
          if (d.attachments.isNotEmpty)
            ReportsSysAttachmentsPanel(
              reportId: d.id,
              attachments: _asReportsSysAttachments(d.attachments),
              loadAttachment: _storage is ApiStorageService && canDownloadAttachments
                  ? (attachmentId) => _storage.getInvoicesOwnerAttachmentData(
                        invoiceId: d.id,
                        attachmentId: attachmentId,
                        userId: widget.currentUser.id,
                      )
                  : null,
              allowDownload: canDownloadAttachments,
              readOnly: !canRemoveAttachment,
              onRemove: canRemoveAttachment
                  ? (index) {
                      if (index < 0 || index >= d.attachments.length) return;
                      _deleteAttachment(d.attachments[index].id);
                    }
                  : null,
              onReplace: canAssigneeAttachments
                  ? (index) => _replaceAttachment(index)
                  : null,
            )
          else
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text(
                      'المرفقات',
                      style: TextStyle(fontWeight: FontWeight.bold),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      'لا مرفقات حالياً',
                      style: TextStyle(color: Colors.grey.shade600),
                    ),
                  ],
                ),
              ),
            ),
          if (canAssigneeAttachments &&
              d.attachments.length < invoicesOwnerMaxAttachments) ...[
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                OutlinedButton.icon(
                  onPressed: _acting ? null : _addAttachment,
                  icon: const Icon(Icons.add),
                  label: const Text('إضافة مرفق'),
                ),
                OutlinedButton.icon(
                  onPressed: _acting ? null : _prepareAndAddAttachment,
                  icon: const Icon(Icons.auto_fix_high),
                  label: const Text('تجهيز المرفق'),
                ),
              ],
            ),
          ],
        ],
        const SizedBox(height: 16),
        _buildTimelineCard(d),
        if (canEdit) ...[
          const SizedBox(height: 16),
          FilledButton.icon(
            onPressed: _acting ? null : _openEdit,
            icon: const Icon(Icons.edit),
            label: const Text('تعديل وإعادة إرسال'),
            style: FilledButton.styleFrom(
              backgroundColor: const Color(0xFF1B5E20),
              minimumSize: const Size.fromHeight(48),
            ),
          ),
        ],
        if (canAct) ...[
          if (showOmChecklistEditable) ...[
            const SizedBox(height: 16),
            _buildOmChecklistCard(editable: true),
          ],
          const SizedBox(height: 16),
          TextField(
            controller: _approveNotesController,
            decoration: const InputDecoration(
              labelText: 'ملاحظات الاعتماد (اختياري)',
              border: OutlineInputBorder(),
            ),
            maxLines: 3,
          ),
          const SizedBox(height: 12),
          if (d.status != invoicesOwnerStatusPendingOm)
            _chainDropdown(
              label: 'المرسل إليه',
              value: _approveToUserId,
              onChanged: (v) => setState(() => _approveToUserId = v),
            ),
          if (d.status != invoicesOwnerStatusPendingOm) const SizedBox(height: 12),
          FilledButton(
            onPressed: _acting ? null : _approve,
            style: FilledButton.styleFrom(
              backgroundColor: const Color(0xFF1B5E20),
              minimumSize: const Size.fromHeight(48),
            ),
            child: Text(
              d.status == invoicesOwnerStatusPendingOm
                  ? 'اعتماد نهائي'
                  : 'اعتماد',
            ),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _returnReasonController,
            decoration: const InputDecoration(
              labelText: 'سبب الإعادة *',
              border: OutlineInputBorder(),
            ),
            maxLines: 3,
          ),
          const SizedBox(height: 8),
          _chainDropdown(
            label: 'المعاد إليه',
            value: _returnToUserId,
            onChanged: (v) => setState(() => _returnToUserId = v),
          ),
          const SizedBox(height: 8),
          OutlinedButton(
            onPressed: _acting ? null : _returnForReview,
            style: OutlinedButton.styleFrom(
              foregroundColor: Colors.orange.shade800,
              minimumSize: const Size.fromHeight(48),
            ),
            child: const Text('إعادة للخطوة السابقة'),
          ),
        ],
        if (adminEditOmChecklist) ...[
          const SizedBox(height: 16),
          _buildOmChecklistCard(editable: true),
          const SizedBox(height: 12),
          FilledButton(
            onPressed: _acting ? null : _saveOmChecklistAfterApproval,
            style: FilledButton.styleFrom(
              backgroundColor: const Color(0xFF1B5E20),
              minimumSize: const Size.fromHeight(48),
            ),
            child: const Text('حفظ قائمة المراجعة'),
          ),
        ],
        if (showOmChecklistReadonly) ...[
          const SizedBox(height: 16),
          _buildOmChecklistCard(editable: false),
        ],
        if (d.status == invoicesOwnerStatusApproved &&
            user.isOperationManager) ...[
          const SizedBox(height: 16),
          OutlinedButton.icon(
            onPressed: (_acting || _exportingPdf) ? null : _exportOmChecklistPdf,
            icon: _exportingPdf
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  )
                : const Icon(Icons.picture_as_pdf),
            label: const Text('PDF Export'),
            style: OutlinedButton.styleFrom(
              minimumSize: const Size.fromHeight(48),
              foregroundColor: const Color(0xFF1B5E20),
            ),
          ),
        ],
      ],
    );
  }
}

/// رسام شارة التحقق على طراز Facebook verified: دائرة زرقاء مع علامة ✓ بيضاء.
class _VerifiedBadgePainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = const Color(0xFF1877F2)
      ..style = PaintingStyle.fill;
    
    canvas.drawCircle(
      Offset(size.width / 2, size.height / 2),
      size.width / 2,
      paint,
    );
    
    final checkPaint = Paint()
      ..color = Colors.white
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.6
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    
    final checkPath = Path()
      ..moveTo(size.width * 0.25, size.height * 0.50)
      ..lineTo(size.width * 0.42, size.height * 0.68)
      ..lineTo(size.width * 0.75, size.height * 0.32);
    
    canvas.drawPath(checkPath, checkPaint);
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}
