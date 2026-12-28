import 'package:flutter/material.dart';

import '../models/project_location_model.dart';

/// اختيار مكان العمل: هيكل مواقع المشروع (مستويات) أو نص حر يدوي.
class SelfPlanLocationValue {
  final String mode; // structure | manual
  final List<int> locationPath;
  final int? locationId;
  final String? manualText;
  final List<String> locationNames;

  const SelfPlanLocationValue({
    required this.mode,
    this.locationPath = const [],
    this.locationId,
    this.manualText,
    this.locationNames = const [],
  });

  Map<String, dynamic> toJson() => {
        'mode': mode,
        'locationPath': locationPath,
        'locationId': locationId,
        'manualText': manualText,
        'locationNames': locationNames,
      };

  factory SelfPlanLocationValue.fromJson(Map<String, dynamic>? m) {
    if (m == null) {
      return const SelfPlanLocationValue(mode: 'structure');
    }
    final mode = (m['mode'] ?? 'structure').toString();
    final pathRaw = m['locationPath'] ?? m['location_path'] ?? const [];
    final path = <int>[];
    if (pathRaw is List) {
      for (final e in pathRaw) {
        final id = e is int ? e : int.tryParse(e.toString());
        if (id != null) path.add(id);
      }
    }
    final namesRaw = m['locationNames'] ?? m['location_names'] ?? const [];
    final names = <String>[];
    if (namesRaw is List) {
      for (final e in namesRaw) {
        names.add(e.toString());
      }
    }
    int? locId;
    final rawId = m['locationId'] ?? m['location_id'];
    if (rawId != null) {
      locId = rawId is int ? rawId : int.tryParse(rawId.toString());
    }
    return SelfPlanLocationValue(
      mode: mode == 'manual' ? 'manual' : 'structure',
      locationPath: path,
      locationId: locId,
      manualText: (m['manualText'] ?? m['manual_text'])?.toString(),
      locationNames: names,
    );
  }

  String get displayLabel {
    if (mode == 'manual') {
      final t = (manualText ?? '').trim();
      return t.isEmpty ? '—' : t;
    }
    if (locationNames.isNotEmpty) return locationNames.join(' › ');
    return locationId == null ? '—' : 'موقع #$locationId';
  }
}

class SelfPlanLocationPicker extends StatefulWidget {
  final List<ProjectLocationModel> locations;
  final SelfPlanLocationValue value;
  final bool enabled;
  final bool allowManualToggle;
  final ValueChanged<SelfPlanLocationValue> onChanged;

  const SelfPlanLocationPicker({
    super.key,
    required this.locations,
    required this.value,
    required this.onChanged,
    this.enabled = true,
    this.allowManualToggle = true,
  });

  @override
  State<SelfPlanLocationPicker> createState() => _SelfPlanLocationPickerState();
}

class _SelfPlanLocationPickerState extends State<SelfPlanLocationPicker> {
  late TextEditingController _manualCtrl;

  @override
  void initState() {
    super.initState();
    _manualCtrl = TextEditingController(text: widget.value.manualText ?? '');
  }

  @override
  void didUpdateWidget(covariant SelfPlanLocationPicker oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.value.manualText != oldWidget.value.manualText &&
        widget.value.manualText != _manualCtrl.text) {
      _manualCtrl.text = widget.value.manualText ?? '';
    }
  }

  @override
  void dispose() {
    _manualCtrl.dispose();
    super.dispose();
  }

  List<ProjectLocationModel> _childrenOf(int? parentId) {
    final list =
        widget.locations.where((l) => l.parentId == parentId).toList()
          ..sort((a, b) => a.displayOrder.compareTo(b.displayOrder));
    return list;
  }

  void _emitStructure(List<int> path) {
    final names = <String>[];
    int? lastId;
    for (final id in path) {
      ProjectLocationModel? node;
      for (final l in widget.locations) {
        if (l.id == id) {
          node = l;
          break;
        }
      }
      if (node != null) {
        names.add(node.name);
        lastId = node.id;
      }
    }
    // locationId = آخر عقدة مختارة (يفضّل موقع عمل)
    widget.onChanged(
      SelfPlanLocationValue(
        mode: 'structure',
        locationPath: path,
        locationId: lastId,
        locationNames: names,
      ),
    );
  }

  List<Widget> _buildCascade() {
    final widgets = <Widget>[];
    int? parentId;
    var depth = 0;
    final path = widget.value.locationPath;
    while (true) {
      final children = _childrenOf(parentId);
      if (children.isEmpty) break;
      final selectedAtDepth = depth < path.length ? path[depth] : null;
      final validSelected =
          selectedAtDepth != null && children.any((c) => c.id == selectedAtDepth)
              ? selectedAtDepth
              : null;
      final d = depth;
      widgets.add(
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: DropdownButtonFormField<int>(
            value: validSelected,
            isExpanded: true,
            decoration: InputDecoration(
              labelText: depth == 0
                  ? 'موقع المشروع (المستوى 1)'
                  : 'المستوى ${depth + 1}',
              border: const OutlineInputBorder(),
              isDense: true,
            ),
            items: [
              const DropdownMenuItem<int>(value: null, child: Text('— اختر —')),
              ...children.map(
                (c) => DropdownMenuItem(
                  value: c.id,
                  child: Text(c.name, overflow: TextOverflow.ellipsis),
                ),
              ),
            ],
            onChanged: !widget.enabled
                ? null
                : (id) {
                    if (id == null) {
                      _emitStructure(path.take(d).toList());
                      return;
                    }
                    _emitStructure([...path.take(d), id]);
                  },
          ),
        ),
      );
      if (validSelected == null) break;
      final node = children.firstWhere((c) => c.id == validSelected);
      if (node.isWorkSite) break;
      parentId = validSelected;
      depth++;
    }
    return widgets;
  }

  @override
  Widget build(BuildContext context) {
    final isManual = widget.value.mode == 'manual';
    final hasStructure = widget.locations.isNotEmpty;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          'مكان العمل',
          style: Theme.of(context).textTheme.titleSmall,
        ),
        if (widget.allowManualToggle) ...[
          const SizedBox(height: 8),
          SegmentedButton<String>(
          segments: const [
            ButtonSegment(value: 'structure', label: Text('هيكل المواقع')),
            ButtonSegment(value: 'manual', label: Text('يدوي')),
          ],
          selected: {isManual ? 'manual' : 'structure'},
          onSelectionChanged: !widget.enabled
              ? null
              : (s) {
                  final mode = s.first;
                  if (mode == 'manual') {
                    widget.onChanged(
                      SelfPlanLocationValue(
                        mode: 'manual',
                        manualText: _manualCtrl.text,
                      ),
                    );
                  } else {
                    _emitStructure(const []);
                  }
                },
          ),
        ],
        const SizedBox(height: 12),
        if (isManual)
          TextField(
            controller: _manualCtrl,
            enabled: widget.enabled,
            decoration: const InputDecoration(
              labelText: 'مكان / موقع العمل',
              border: OutlineInputBorder(),
              isDense: true,
            ),
            onChanged: (t) {
              widget.onChanged(
                SelfPlanLocationValue(mode: 'manual', manualText: t),
              );
            },
          )
        else if (!hasStructure)
          Text(
            'لا يوجد هيكل مواقع لهذا المشروع — استخدم الخيار اليدوي.',
            style: TextStyle(color: Colors.orange.shade800),
          )
        else
          ..._buildCascade(),
      ],
    );
  }
}
