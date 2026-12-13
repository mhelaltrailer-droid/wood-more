import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../models/self_plan_model.dart';

/// حقل وقت: اختيار من منتقي + إدخال يدوي HH:mm.
class SelfPlanTimeField extends StatelessWidget {
  final String label;
  final TextEditingController controller;
  final bool enabled;
  final bool requiredField;
  final ValueChanged<String>? onChanged;

  const SelfPlanTimeField({
    super.key,
    required this.label,
    required this.controller,
    this.enabled = true,
    this.requiredField = false,
    this.onChanged,
  });

  Future<void> _pick(BuildContext context) async {
    final current = SelfPlanTimeUtils.normalize(controller.text);
    var initial = const TimeOfDay(hour: 9, minute: 0);
    if (current != null) {
      final parts = current.split(':');
      initial = TimeOfDay(
        hour: int.parse(parts[0]),
        minute: int.parse(parts[1]),
      );
    }
    final picked = await showTimePicker(
      context: context,
      initialTime: initial,
      builder: (ctx, child) {
        return MediaQuery(
          data: MediaQuery.of(ctx).copyWith(alwaysUse24HourFormat: true),
          child: child ?? const SizedBox.shrink(),
        );
      },
    );
    if (picked == null) return;
    final text =
        '${picked.hour.toString().padLeft(2, '0')}:${picked.minute.toString().padLeft(2, '0')}';
    controller.text = text;
    onChanged?.call(text);
  }

  @override
  Widget build(BuildContext context) {
    return TextFormField(
      controller: controller,
      enabled: enabled,
      keyboardType: TextInputType.datetime,
      textDirection: TextDirection.ltr,
      inputFormatters: [
        FilteringTextInputFormatter.allow(RegExp(r'[0-9:]')),
        LengthLimitingTextInputFormatter(5),
      ],
      decoration: InputDecoration(
        labelText: requiredField ? '$label *' : label,
        border: const OutlineInputBorder(),
        isDense: true,
        suffixIcon: IconButton(
          tooltip: 'اختيار الوقت',
          onPressed: enabled ? () => _pick(context) : null,
          icon: const Icon(Icons.access_time),
        ),
      ),
      validator: (v) {
        final text = (v ?? '').trim();
        if (!requiredField && text.isEmpty) return null;
        if (requiredField && text.isEmpty) return 'مطلوب';
        if (SelfPlanTimeUtils.normalize(text) == null) {
          return 'صيغة الوقت HH:mm';
        }
        return null;
      },
      onChanged: onChanged,
    );
  }
}
