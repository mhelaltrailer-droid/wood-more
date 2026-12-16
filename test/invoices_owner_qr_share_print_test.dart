import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:wood_and_more_app/utils/invoices_owner_qr_share_print.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('نص المشاركة يحتوي اسم المشروع ورقم المستخلص واللينك', () {
    const url = 'https://wood-more-dtnp.onrender.com/#/verify/abc';
    expect(
      invoiceQrShareText(
        projectName: 'Silver Sands_REDCON_D(71)',
        extractNumber: '5',
        url: url,
      ),
      'مستخلص Silver Sands_REDCON_D(71) – رقم 5\n$url',
    );
    expect(
      invoiceQrShareTitle(projectName: 'مشروع', extractNumber: null),
      'مستخلص مشروع',
    );
  });

  test('إنشاء PDF صفحة الطباعة وصورة QR', () async {
    const url =
        'https://wood-more-dtnp.onrender.com/#/verify/abcdefghijklmnopqrstuvwxyz012345';
    final pdf = await buildInvoiceQrPrintPdf(
      url: url,
      projectName: 'Silver Sands_REDCON_D(71)',
      extractNumber: '5',
      date: DateTime(2026, 12, 16),
    );
    expect(String.fromCharCodes(pdf.take(4)), '%PDF');
    final png = await buildInvoiceQrPng(url);
    expect(png.length, greaterThan(1000));

    final outDir = Platform.environment['QR_SAMPLE_DIR'];
    if (outDir != null) {
      Directory(outDir).createSync(recursive: true);
      File('$outDir/qr-print-sample.pdf').writeAsBytesSync(pdf);
      File('$outDir/qr-share-sample.png').writeAsBytesSync(png);
    }
  });
}
