const String invoiceVerifyBaseUrl =
    'https://wood-more.woodmore.workers.dev/#/verify/';

String buildInvoiceVerifyUrl(String? token) {
  final value = token?.trim() ?? '';
  if (value.isEmpty) return '';
  return '$invoiceVerifyBaseUrl${Uri.encodeComponent(value)}';
}
