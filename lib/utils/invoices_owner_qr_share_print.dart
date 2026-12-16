import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart'
    show Clipboard, ClipboardData, rootBundle;
import 'package:intl/intl.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:printing/printing.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:share_plus/share_plus.dart';

import 'invoices_owner_qr_web_share_stub.dart'
    if (dart.library.html) 'invoices_owner_qr_web_share_web.dart';
import 'package:url_launcher/url_launcher.dart';

/// مشاركة وطباعة QR التحقق من المستخلص (يُستخدم من نافذة «رمز QR للتحقق»).

const double _cm = PdfPageFormat.cm;

/// مقاس الـ QR في صفحة الطباعة (7.5 سم) مع منطقة بيضاء حوله.
const double invoiceQrPrintSize = 7.5 * _cm;
const double invoiceQrPrintQuietZone = 0.8 * _cm;

String invoiceQrShareTitle({
  required String projectName,
  required String? extractNumber,
}) {
  final project = projectName.trim().isEmpty ? '—' : projectName.trim();
  final number = extractNumber?.trim() ?? '';
  return number.isEmpty ? 'مستخلص $project' : 'مستخلص $project – رقم $number';
}

String invoiceQrShareText({
  required String projectName,
  required String? extractNumber,
  required String url,
}) =>
    '${invoiceQrShareTitle(projectName: projectName, extractNumber: extractNumber)}\n$url';

/// صورة PNG للـ QR (مستوى تصحيح H) بخلفية بيضاء ومنطقة هادئة حوله.
Future<Uint8List> buildInvoiceQrPng(String url, {double size = 1024}) async {
  final painter = QrPainter(
    data: url,
    version: QrVersions.auto,
    errorCorrectionLevel: QrErrorCorrectLevel.H,
    gapless: true,
  );
  final quiet = size * 0.06;
  final recorder = ui.PictureRecorder();
  final canvas = Canvas(recorder);
  canvas.drawRect(
    Rect.fromLTWH(0, 0, size, size),
    Paint()..color = const Color(0xFFFFFFFF),
  );
  canvas.translate(quiet, quiet);
  painter.paint(canvas, Size(size - quiet * 2, size - quiet * 2));
  final image = await recorder.endRecording().toImage(
    size.toInt(),
    size.toInt(),
  );
  final data = await image.toByteData(format: ui.ImageByteFormat.png);
  image.dispose();
  return data!.buffer.asUint8List();
}

/// صفحة A4 جاهزة للطباعة على غلاف الملف الورقي.
Future<Uint8List> buildInvoiceQrPrintPdf({
  required String url,
  required String projectName,
  required String? extractNumber,
  required DateTime date,
}) async {
  final regular = pw.Font.ttf(
    await rootBundle.load('assets/fonts/Cairo-Regular.ttf'),
  );
  final bold = pw.Font.ttf(
    await rootBundle.load('assets/fonts/Cairo-Bold.ttf'),
  );
  final theme = pw.ThemeData.withFont(base: regular, bold: bold);

  final project = projectName.trim().isEmpty ? '—' : projectName.trim();
  final number = extractNumber?.trim() ?? '';
  final dateText = DateFormat('dd/MM/yyyy').format(date);
  const brandGreen = PdfColor.fromInt(0xFF1B5E20);

  final doc = pw.Document(
    title: invoiceQrShareTitle(
      projectName: projectName,
      extractNumber: extractNumber,
    ),
  );
  doc.addPage(
    pw.Page(
      theme: theme,
      pageFormat: PdfPageFormat.a4,
      margin: const pw.EdgeInsets.all(1.5 * _cm),
      textDirection: pw.TextDirection.rtl,
      build: (ctx) => pw.Center(
        child: pw.Column(
          mainAxisSize: pw.MainAxisSize.min,
          crossAxisAlignment: pw.CrossAxisAlignment.center,
          children: [
            pw.Text(
              project,
              textAlign: pw.TextAlign.center,
              style: pw.TextStyle(
                fontSize: 30,
                fontWeight: pw.FontWeight.bold,
                color: brandGreen,
              ),
            ),
            pw.SizedBox(height: 0.3 * _cm),
            pw.Text(
              number.isEmpty ? 'مستخلص' : 'مستخلص رقم $number',
              textAlign: pw.TextAlign.center,
              style: pw.TextStyle(fontSize: 24, fontWeight: pw.FontWeight.bold),
            ),
            pw.SizedBox(height: 0.2 * _cm),
            pw.Text(
              'التاريخ: $dateText',
              textAlign: pw.TextAlign.center,
              style: const pw.TextStyle(fontSize: 16),
            ),
            pw.SizedBox(height: 0.8 * _cm),
            pw.Container(
              color: PdfColors.white,
              padding: const pw.EdgeInsets.all(invoiceQrPrintQuietZone),
              child: pw.BarcodeWidget(
                barcode: pw.Barcode.qrCode(
                  errorCorrectLevel: pw.BarcodeQRCorrectionLevel.high,
                ),
                data: url,
                width: invoiceQrPrintSize,
                height: invoiceQrPrintSize,
                drawText: false,
              ),
            ),
            pw.SizedBox(height: 0.6 * _cm),
            pw.Text(
              'امسح الكود للتحقق من المستخلص',
              textAlign: pw.TextAlign.center,
              style: pw.TextStyle(fontSize: 18, fontWeight: pw.FontWeight.bold),
            ),
          ],
        ),
      ),
    ),
  );
  return doc.save();
}

String _safeFileName(String s) => s.replaceAll(RegExp(r'[\\/:*?"<>|\s]+'), '_');

void _showMessage(BuildContext context, String message) {
  if (!context.mounted) return;
  ScaffoldMessenger.maybeOf(
    context,
  )?.showSnackBar(SnackBar(content: Text(message)));
}

/// «مشاركة»: صورة الـ QR + النص (اسم المشروع ورقم المستخلص واللينك).
Future<void> shareInvoiceQr(
  BuildContext context, {
  required String url,
  required String projectName,
  required String? extractNumber,
  Rect? sharePositionOrigin,
}) async {
  final title = invoiceQrShareTitle(
    projectName: projectName,
    extractNumber: extractNumber,
  );
  final text = invoiceQrShareText(
    projectName: projectName,
    extractNumber: extractNumber,
    url: url,
  );
  Uint8List? png;
  try {
    png = await buildInvoiceQrPng(url);
  } catch (_) {
    png = null;
  }
  final fileName = '${_safeFileName(title)}.png';
  if (!context.mounted) return;
  if (kIsWeb) {
    await shareInvoiceQrOnWeb(
      context,
      title: title,
      text: text,
      url: url,
      png: png,
      fileName: fileName,
    );
    return;
  }
  try {
    await SharePlus.instance.share(
      ShareParams(
        files: png == null
            ? null
            : [XFile.fromData(png, mimeType: 'image/png', name: fileName)],
        fileNameOverrides: png == null ? null : [fileName],
        text: text,
        subject: title,
        title: title,
        sharePositionOrigin: sharePositionOrigin,
      ),
    );
  } catch (_) {
    if (!context.mounted) return;
    // محاولة أخيرة: مشاركة النص واللينك فقط.
    try {
      await SharePlus.instance.share(ShareParams(text: text, subject: title));
    } catch (_) {
      if (context.mounted) _showMessage(context, 'تعذّرت المشاركة');
    }
  }
}

/// نتيجة محاولة المشاركة عبر Web Share API.
enum InvoiceQrWebShareOutcome { shared, cancelled, unsupported }

/// «مشاركة» على الويب: Web Share API (مع صورة الـ QR لو المتصفح بيدعم مشاركة الملفات)،
/// وإلا قائمة بدائل: واتساب، البريد الإلكتروني، نسخ الرابط.
Future<void> shareInvoiceQrOnWeb(
  BuildContext context, {
  required String title,
  required String text,
  required String url,
  required Uint8List? png,
  required String fileName,
}) async {
  final outcome = await tryWebShareInvoiceQr(
    title: title,
    text: text,
    png: png,
    fileName: fileName,
  );
  if (!context.mounted) return;
  if (outcome == InvoiceQrWebShareOutcome.unsupported) {
    await _showWebShareFallback(context, title: title, text: text, url: url);
  }
}

/// «تجهيز للطباعة»: يفتح معاينة/طباعة صفحة A4 فيها الـ QR.
Future<void> printInvoiceQr(
  BuildContext context, {
  required String url,
  required String projectName,
  required String? extractNumber,
  required DateTime date,
}) async {
  try {
    final bytes = await buildInvoiceQrPrintPdf(
      url: url,
      projectName: projectName,
      extractNumber: extractNumber,
      date: date,
    );
    await Printing.layoutPdf(
      onLayout: (_) async => bytes,
      name: _safeFileName(
        invoiceQrShareTitle(
          projectName: projectName,
          extractNumber: extractNumber,
        ),
      ),
      format: PdfPageFormat.a4,
    );
  } catch (_) {
    if (context.mounted) _showMessage(context, 'تعذّر تجهيز صفحة الطباعة');
  }
}

Future<void> _showWebShareFallback(
  BuildContext context, {
  required String title,
  required String text,
  required String url,
}) {
  Future<void> open(Uri uri) async {
    try {
      final ok = await launchUrl(uri, mode: LaunchMode.externalApplication);
      if (!ok && context.mounted) _showMessage(context, 'تعذّر فتح الرابط');
    } catch (_) {
      if (context.mounted) _showMessage(context, 'تعذّر فتح الرابط');
    }
  }

  return showModalBottomSheet<void>(
    context: context,
    builder: (ctx) => SafeArea(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const ListTile(
            title: Text(
              'مشاركة QR المستخلص',
              style: TextStyle(fontWeight: FontWeight.bold),
            ),
          ),
          ListTile(
            leading: const Icon(Icons.chat, color: Color(0xFF25D366)),
            title: const Text('مشاركة عبر واتساب'),
            onTap: () {
              Navigator.of(ctx).pop();
              open(
                Uri.parse('https://wa.me/?text=${Uri.encodeComponent(text)}'),
              );
            },
          ),
          ListTile(
            leading: const Icon(Icons.email_outlined),
            title: const Text('مشاركة عبر البريد الإلكتروني'),
            onTap: () {
              Navigator.of(ctx).pop();
              open(
                Uri.parse(
                  'mailto:?subject=${Uri.encodeComponent(title)}'
                  '&body=${Uri.encodeComponent(text)}',
                ),
              );
            },
          ),
          ListTile(
            leading: const Icon(Icons.link),
            title: const Text('نسخ الرابط'),
            onTap: () async {
              Navigator.of(ctx).pop();
              await Clipboard.setData(ClipboardData(text: url));
              if (context.mounted) _showMessage(context, 'تم نسخ الرابط');
            },
          ),
        ],
      ),
    ),
  );
}
