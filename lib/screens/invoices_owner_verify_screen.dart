import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../models/invoices_owner_model.dart';
import '../models/reports_sys_model.dart';
import '../models/user_model.dart';
import '../services/api_storage_service.dart';
import '../services/route_persistence.dart';
import '../services/storage_service.dart';
import '../widgets/invoices_owner_timeline.dart';
import '../widgets/reports_sys_attachments_panel.dart';
import 'invoices_owner_attachments_view_screen.dart';
import 'invoices_owner_detail_screen.dart';
import 'login_screen.dart';

/// شاشة التحقق من QR للمستخلص.
/// - عند وجود [currentUser]: المسار الموثّق (`/invoices-owner/verify/:token`).
/// - بدون مستخدم (زائر): المسار العام (`/invoices-owner/public-verify/:token`).
class InvoicesOwnerVerifyScreen extends StatefulWidget {
  final UserModel? currentUser;
  final String verifyToken;

  const InvoicesOwnerVerifyScreen({
    super.key,
    this.currentUser,
    required this.verifyToken,
  });

  bool get isVisitor => currentUser == null;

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
      final InvoicesOwnerVerifyData data;
      final user = widget.currentUser;
      if (user == null) {
        data = await _storage.verifyInvoicesOwnerPublic(widget.verifyToken);
      } else {
        data = await _storage.verifyInvoicesOwner(
          widget.verifyToken,
          userId: user.id,
        );
      }
      if (!mounted) return;
      setState(() {
        _data = data;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = _friendlyErrorMessage(e);
      });
    }
  }

  /// رسائل عربية واضحة لأخطاء التحقق العام/الموثّق.
  String _friendlyErrorMessage(Object e) {
    final raw = e.toString();
    final lower = raw.toLowerCase();
    if (lower.contains('rate_limited') || lower.contains('too many requests')) {
      return 'تم تجاوز حد الطلبات. حاول مرة أخرى لاحقاً.';
    }
    if (lower.contains('attachments_locked')) {
      return 'المرفقات متاحة بعد الاعتماد النهائي.';
    }
    if (lower.contains('not found') ||
        lower.contains('invalid token') ||
        lower.contains('token required')) {
      return 'رابط التحقق غير صالح أو المستخلص غير موجود.';
    }
    if (lower.contains('socket') ||
        lower.contains('failed host lookup') ||
        lower.contains('connection') ||
        lower.contains('network') ||
        lower.contains('timed out') ||
        lower.contains('timeout')) {
      return 'تعذر الاتصال بالخادم. تحقق من الإنترنت ثم أعد المحاولة.';
    }
    // Exception: ... → أزل البادئة الشائعة
    final cleaned = raw.replaceFirst(RegExp(r'^Exception:\s*'), '').trim();
    return cleaned.isEmpty ? 'حدث خطأ أثناء التحقق.' : cleaned;
  }

  Future<void> _goToLogin() async {
    final token = widget.verifyToken.trim();
    if (token.isNotEmpty) {
      await saveLastRoute('verify/$token');
    }
    if (!mounted) return;
    Navigator.of(context).push(
      MaterialPageRoute(builder: (_) => const LoginScreen()),
    );
  }

  @override
  Widget build(BuildContext context) {
    final fmt = DateFormat('dd/MM/yyyy HH:mm', 'ar');
    return Scaffold(
      appBar: AppBar(
        title: const Text('التحقق من المستخلص'),
        backgroundColor: const Color(0xFF1B5E20),
        foregroundColor: Colors.white,
        actions: [
          if (widget.isVisitor)
            TextButton(
              onPressed: _goToLogin,
              child: const Text(
                'تسجيل الدخول',
                style: TextStyle(color: Colors.white),
              ),
            ),
        ],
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
                        const SizedBox(height: 16),
                        OutlinedButton.icon(
                          onPressed: _load,
                          icon: const Icon(Icons.refresh),
                          label: const Text('إعادة المحاولة'),
                        ),
                        if (widget.isVisitor) ...[
                          const SizedBox(height: 8),
                          TextButton.icon(
                            onPressed: _goToLogin,
                            icon: const Icon(Icons.login),
                            label: const Text('تسجيل الدخول'),
                          ),
                        ],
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
                            style: const TextStyle(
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
                if (d.updatedAt != null)
                  _infoRow('آخر تحديث:', fmt.format(d.updatedAt!)),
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
        if (widget.isVisitor)
          _buildVisitorAttachments(d)
        else ...[
          FilledButton.icon(
            onPressed: d.id == null ? null : () => _openAttachments(d.id!),
            icon: const Icon(Icons.attach_file),
            label: Text(_attachmentsButtonLabel(d.attachmentsCount)),
            style: FilledButton.styleFrom(
              backgroundColor: const Color(0xFF1B5E20),
              padding: const EdgeInsets.symmetric(vertical: 14),
            ),
          ),
          const SizedBox(height: 4),
          TextButton.icon(
            onPressed: d.id == null ? null : () => _openInvoiceDetail(d.id!),
            icon: const Icon(Icons.folder_open, size: 18),
            label: const Text('فتح المستخلص كامل'),
            style: TextButton.styleFrom(
              foregroundColor: const Color(0xFF1B5E20),
            ),
          ),
        ],
        if (widget.isVisitor) ...[
          const SizedBox(height: 20),
          OutlinedButton.icon(
            onPressed: _goToLogin,
            icon: const Icon(Icons.login),
            label: const Text('تسجيل الدخول للموظفين'),
            style: OutlinedButton.styleFrom(
              foregroundColor: const Color(0xFF1B5E20),
              side: const BorderSide(color: Color(0xFF1B5E20)),
              padding: const EdgeInsets.symmetric(vertical: 14),
            ),
          ),
        ],
      ],
    );
  }

  Widget _buildVisitorAttachments(InvoicesOwnerVerifyData d) {
    final available = d.attachmentsAvailable == true;

    if (!available) {
      return Card(
        color: Colors.orange.shade50,
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(Icons.lock_outline, color: Colors.orange.shade800),
              const SizedBox(width: 12),
              Expanded(
                child: Text(
                  'المرفقات متاحة بعد الاعتماد النهائي',
                  style: TextStyle(
                    fontWeight: FontWeight.w600,
                    color: Colors.orange.shade900,
                  ),
                ),
              ),
            ],
          ),
        ),
      );
    }

    if (d.attachments.isEmpty) {
      return Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                'المرفقات',
                style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
              ),
              const SizedBox(height: 8),
              Text(
                'لا توجد مرفقات',
                style: TextStyle(color: Colors.grey.shade600),
              ),
            ],
          ),
        ),
      );
    }

    final panelAttachments = d.attachments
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

    return ReportsSysAttachmentsPanel(
      attachments: panelAttachments,
      readOnly: true,
      allowDownload: true,
      loadAttachment: (attachmentId) async {
        if (_storage is! ApiStorageService) {
          throw Exception('Invoices (Owner) يتطلب اتصال API');
        }
        try {
          return await _storage.getInvoicesOwnerPublicAttachmentData(
            token: widget.verifyToken,
            attachmentId: attachmentId,
          );
        } catch (e) {
          if (mounted) {
            ScaffoldMessenger.of(context).showSnackBar(
              SnackBar(
                content: Text(_friendlyErrorMessage(e)),
                backgroundColor: Colors.red,
              ),
            );
          }
          rethrow;
        }
      },
    );
  }

  String _attachmentsButtonLabel(int? count) {
    if (count == null) return 'عرض المرفقات';
    if (count == 0) return 'لا مرفقات';
    return 'عرض المرفقات ($count)';
  }

  void _openAttachments(int invoiceId) {
    final user = widget.currentUser;
    if (user == null) return;
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => InvoicesOwnerAttachmentsViewScreen(
          currentUser: user,
          invoiceId: invoiceId,
        ),
      ),
    );
  }

  void _openInvoiceDetail(int invoiceId) {
    final user = widget.currentUser;
    if (user == null) return;
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => InvoicesOwnerDetailScreen(
          currentUser: user,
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
