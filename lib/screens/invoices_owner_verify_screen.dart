import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../models/invoices_owner_model.dart';
import '../models/user_model.dart';
import '../services/api_storage_service.dart';
import '../services/storage_service.dart';
import '../widgets/invoices_owner_timeline.dart';
import 'invoices_owner_attachments_view_screen.dart';
import 'invoices_owner_detail_screen.dart';

class InvoicesOwnerVerifyScreen extends StatefulWidget {
  final UserModel currentUser;
  final String verifyToken;

  const InvoicesOwnerVerifyScreen({
    super.key,
    required this.currentUser,
    required this.verifyToken,
  });

  @override
  State<InvoicesOwnerVerifyScreen> createState() =>
      _InvoicesOwnerVerifyScreenState();
}

class _InvoicesOwnerVerifyScreenState
    extends State<InvoicesOwnerVerifyScreen> {
  final _storage = getStorage();
  InvoicesOwnerVerifyData? _data;
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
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
      final data = await _storage.verifyInvoicesOwner(
        widget.verifyToken,
        userId: widget.currentUser.id,
      );
      if (!mounted) return;
      setState(() {
        _data = data;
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

  @override
  Widget build(BuildContext context) {
    final fmt = DateFormat('dd/MM/yyyy HH:mm', 'ar');
    return Scaffold(
      appBar: AppBar(
        title: const Text('التحقق من المستخلص'),
        backgroundColor: const Color(0xFF1B5E20),
        foregroundColor: Colors.white,
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : _error != null
              ? Center(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        const Icon(
                          Icons.error_outline,
                          size: 64,
                          color: Colors.red,
                        ),
                        const SizedBox(height: 16),
                        Text(
                          _error!,
                          style: const TextStyle(color: Colors.red),
                          textAlign: TextAlign.center,
                        ),
                      ],
                    ),
                  ),
                )
              : _buildBody(fmt),
    );
  }

  Widget _buildBody(DateFormat fmt) {
    final d = _data!;
    final projectLabel = d.projectName;
    final extractLabel = d.extractNumber?.trim() ?? '';

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    // نفس شرط كارت «معتمد نهائياً» / «جاري الاعتماد» تحت.
                    Icon(
                      d.isFullyApproved ? Icons.verified : Icons.pending_actions,
                      color: d.isFullyApproved
                          ? const Color(0xFF1B5E20)
                          : Colors.orange,
                      size: 32,
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            d.isFullyApproved ? 'مستخلص معتمد' : 'قيد الاعتماد',
                            style: TextStyle(
                              fontWeight: FontWeight.bold,
                              fontSize: 18,
                            ),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            projectLabel,
                            style: const TextStyle(fontSize: 16),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 12),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  'معلومات المستخلص',
                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
                ),
                const SizedBox(height: 12),
                if (extractLabel.isNotEmpty)
                  _infoRow('رقم المستخلص:', extractLabel),
                _infoRow('الحالة:', d.statusLabelAr),
                _infoRow('تاريخ الإنشاء:', fmt.format(d.createdAt)),
                _infoRow('آخر تحديث:', fmt.format(d.updatedAt)),
                if (d.approvedAt != null)
                  _infoRow('تاريخ الاعتماد النهائي:', fmt.format(d.approvedAt!)),
              ],
            ),
          ),
        ),
        const SizedBox(height: 12),
        if (d.isFullyApproved)
          Card(
            color: const Color(0xFFE8F5E9),
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Row(
                children: [
                  const Icon(
                    Icons.check_circle,
                    color: Color(0xFF1B5E20),
                    size: 28,
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'معتمد نهائياً',
                          style: TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 16,
                            color: Color(0xFF1B5E20),
                          ),
                        ),
                        if (d.approvedAt != null)
                          Text(
                            'تم الاعتماد في ${fmt.format(d.approvedAt!)}',
                            style: TextStyle(
                              fontSize: 13,
                              color: Colors.grey.shade700,
                            ),
                          ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          )
        else
          Card(
            color: Colors.orange.shade50,
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Row(
                children: [
                  const Icon(
                    Icons.pending_actions,
                    color: Colors.orange,
                    size: 28,
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'جاري الاعتماد',
                          style: TextStyle(
                            fontWeight: FontWeight.bold,
                            fontSize: 16,
                          ),
                        ),
                        if (d.currentWaitingOn != null)
                          Text(
                            'في انتظار: ${d.currentWaitingOn}',
                            style: TextStyle(
                              fontSize: 13,
                              color: Colors.grey.shade700,
                            ),
                          ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
        const SizedBox(height: 16),
        if (d.pathActions.isEmpty)
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'مسار المستخلص',
                    style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
                  ),
                  const SizedBox(height: 12),
                  Text(
                    'لا يوجد مسار بعد',
                    style: TextStyle(color: Colors.grey.shade600),
                  ),
                ],
              ),
            ),
          )
        else
          InvoicesOwnerTimeline(actions: d.pathActions),
        const SizedBox(height: 16),
        FilledButton.icon(
          onPressed: () => _openAttachments(d.id),
          icon: const Icon(Icons.attach_file),
          label: Text(_attachmentsButtonLabel(d.attachmentsCount)),
          style: FilledButton.styleFrom(
            backgroundColor: const Color(0xFF1B5E20),
            padding: const EdgeInsets.symmetric(vertical: 14),
          ),
        ),
        const SizedBox(height: 4),
        TextButton.icon(
          onPressed: () => _openInvoiceDetail(d.id),
          icon: const Icon(Icons.folder_open, size: 18),
          label: const Text('فتح المستخلص كامل'),
          style: TextButton.styleFrom(
            foregroundColor: const Color(0xFF1B5E20),
          ),
        ),
      ],
    );
  }

  String _attachmentsButtonLabel(int? count) {
    if (count == null) return 'عرض المرفقات';
    if (count == 0) return 'لا مرفقات';
    return 'عرض المرفقات ($count)';
  }

  void _openAttachments(int invoiceId) {
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => InvoicesOwnerAttachmentsViewScreen(
          currentUser: widget.currentUser,
          invoiceId: invoiceId,
        ),
      ),
    );
  }

  void _openInvoiceDetail(int invoiceId) {
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => InvoicesOwnerDetailScreen(
          currentUser: widget.currentUser,
          invoiceId: invoiceId,
        ),
      ),
    );
  }

  Widget _infoRow(String label, String value) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 140,
            child: Text(
              label,
              style: const TextStyle(
                fontWeight: FontWeight.w600,
                color: Colors.black87,
              ),
            ),
          ),
          Expanded(
            child: Text(
              value,
              style: TextStyle(color: Colors.grey.shade800),
            ),
          ),
        ],
      ),
    );
  }
}
