import 'package:flutter/material.dart';

import '../models/invoices_owner_model.dart';
import '../models/reports_sys_model.dart';
import '../models/user_model.dart';
import '../services/api_storage_service.dart';
import '../services/storage_service.dart';
import '../widgets/reports_sys_attachments_panel.dart';

/// شاشة عرض مرفقات المستخلص فقط (للاطلاع، بدون إضافة أو حذف).
/// تُفتح من زرار «عرض المرفقات» في صفحة التحقق من الـ QR.
class InvoicesOwnerAttachmentsViewScreen extends StatefulWidget {
  final UserModel currentUser;
  final int invoiceId;

  const InvoicesOwnerAttachmentsViewScreen({
    super.key,
    required this.currentUser,
    required this.invoiceId,
  });

  @override
  State<InvoicesOwnerAttachmentsViewScreen> createState() =>
      _InvoicesOwnerAttachmentsViewScreenState();
}

class _InvoicesOwnerAttachmentsViewScreenState
    extends State<InvoicesOwnerAttachmentsViewScreen> {
  final _storage = getStorage();
  InvoicesOwnerModel? _invoice;
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  /// نفس تحميل شاشة تفاصيل المستخلص ونفس فحص الصلاحيات على السيرفر.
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
      if (!mounted) return;
      setState(() {
        _invoice = invoice;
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

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('مرفقات المستخلص'),
        backgroundColor: const Color(0xFF1B5E20),
        foregroundColor: Colors.white,
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : _error != null
              ? _buildError()
              : _buildBody(_invoice!),
    );
  }

  Widget _buildError() {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            const Icon(Icons.error_outline, size: 64, color: Colors.red),
            const SizedBox(height: 16),
            Text(
              _error!,
              style: const TextStyle(color: Colors.red),
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 16),
            OutlinedButton.icon(
              onPressed: _load,
              icon: const Icon(Icons.refresh),
              label: const Text('إعادة المحاولة'),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildBody(InvoicesOwnerModel d) {
    final user = widget.currentUser;
    // نفس شرط التحميل/الفتح المستخدم في شاشة تفاصيل المستخلص.
    final canDownloadAttachments = user.canDownloadInvoicesOwnerAttachments(
      status: d.status,
      currentAssigneeUserId: d.currentAssigneeUserId,
      createdByUserId: d.createdByUserId,
    );

    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.all(16),
        children: [
          Card(
            child: ListTile(
              leading: const Icon(
                Icons.description_outlined,
                color: Color(0xFF1B5E20),
              ),
              title: Text(
                invoicesOwnerProjectHeading(d.projectName, d.extractNumber),
                style: const TextStyle(
                  fontWeight: FontWeight.bold,
                  fontSize: 18,
                ),
              ),
              subtitle: Text(d.statusLabelAr),
            ),
          ),
          const SizedBox(height: 12),
          if (d.attachments.isNotEmpty)
            ReportsSysAttachmentsPanel(
              reportId: d.id,
              attachments: _asReportsSysAttachments(d.attachments),
              loadAttachment:
                  _storage is ApiStorageService && canDownloadAttachments
                      ? (attachmentId) => _storage.getInvoicesOwnerAttachmentData(
                            invoiceId: d.id,
                            attachmentId: attachmentId,
                            userId: widget.currentUser.id,
                          )
                      : null,
              allowDownload: canDownloadAttachments,
              readOnly: true,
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
          if (d.attachments.isNotEmpty && !canDownloadAttachments) ...[
            const SizedBox(height: 8),
            Text(
              'ليس لديك صلاحية فتح مرفقات هذا المستخلص في حالته الحالية',
              style: TextStyle(color: Colors.grey.shade700, fontSize: 13),
            ),
          ],
        ],
      ),
    );
  }
}
