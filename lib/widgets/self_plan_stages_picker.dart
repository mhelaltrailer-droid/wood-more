import 'package:flutter/material.dart';

import '../models/work_phase_model.dart';

/// اختيار مراحل العمل فقط (بدون مقاول أو أعداد عمال) — نفس مصدر /work-phases.
class SelfPlanStagesPicker extends StatelessWidget {
  final List<WorkPhaseModel> phases;
  final List<Map<String, dynamic>> selected;
  final bool enabled;
  final ValueChanged<List<Map<String, dynamic>>> onChanged;

  const SelfPlanStagesPicker({
    super.key,
    required this.phases,
    required this.selected,
    required this.onChanged,
    this.enabled = true,
  });

  Set<int> get _selectedIds {
    final ids = <int>{};
    for (final s in selected) {
      final raw = s['phaseId'] ?? s['phase_id'];
      final id = raw is int ? raw : int.tryParse(raw?.toString() ?? '');
      if (id != null) ids.add(id);
    }
    return ids;
  }

  void _toggle(WorkPhaseModel phase) {
    if (!enabled) return;
    final ids = _selectedIds;
    final next = <Map<String, dynamic>>[];
    if (ids.contains(phase.id)) {
      for (final s in selected) {
        final raw = s['phaseId'] ?? s['phase_id'];
        final id = raw is int ? raw : int.tryParse(raw?.toString() ?? '');
        if (id != phase.id) next.add(s);
      }
    } else {
      next.addAll(selected);
      next.add({'phaseId': phase.id, 'phaseName': phase.name});
    }
    onChanged(next);
  }

  @override
  Widget build(BuildContext context) {
    if (phases.isEmpty) {
      return Text(
        'تعذر تحميل مراحل العمل',
        style: TextStyle(color: Colors.red.shade700),
      );
    }
    final ids = _selectedIds;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text('المراحل', style: Theme.of(context).textTheme.titleSmall),
        const SizedBox(height: 8),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final p in phases)
              FilterChip(
                label: Text(p.name),
                selected: ids.contains(p.id),
                onSelected: enabled ? (_) => _toggle(p) : null,
              ),
          ],
        ),
      ],
    );
  }
}
