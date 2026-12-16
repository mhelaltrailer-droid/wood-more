import 'dart:typed_data';

import 'invoices_owner_qr_share_print.dart' show InvoiceQrWebShareOutcome;

/// غير مستخدم خارج الويب (المشاركة هناك عبر قائمة المشاركة في النظام).
Future<InvoiceQrWebShareOutcome> tryWebShareInvoiceQr({
  required String title,
  required String text,
  required Uint8List? png,
  required String fileName,
}) async => InvoiceQrWebShareOutcome.unsupported;
