DateTime selfPlanDateOnly(DateTime d) => DateTime(d.year, d.month, d.day);

DateTime selfPlanTodayOnly() => selfPlanDateOnly(DateTime.now());

DateTime selfPlanTomorrowOnly() =>
    selfPlanTodayOnly().add(const Duration(days: 1));

DateTime selfPlanYesterdayOnly() =>
    selfPlanTodayOnly().subtract(const Duration(days: 1));

String selfPlanFormatYmd(DateTime d) {
  final y = d.year.toString().padLeft(4, '0');
  final m = d.month.toString().padLeft(2, '0');
  final day = d.day.toString().padLeft(2, '0');
  return '$y-$m-$day';
}

DateTime? selfPlanParseYmd(String? s) {
  final raw = (s ?? '').trim();
  if (raw.length < 10) return null;
  final y = int.tryParse(raw.substring(0, 4));
  final m = int.tryParse(raw.substring(5, 7));
  final d = int.tryParse(raw.substring(8, 10));
  if (y == null || m == null || d == null) return null;
  return DateTime(y, m, d);
}
