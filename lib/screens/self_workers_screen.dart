import 'package:flutter/material.dart';

import '../models/self_worker_model.dart';
import '../models/user_model.dart';
import '../services/api_storage_service.dart';
import '../services/storage_service.dart';

/// إدارة عمالة التنفيذ الذاتي (HDF / WPC).
class SelfWorkersScreen extends StatefulWidget {
  final UserModel currentUser;

  const SelfWorkersScreen({super.key, required this.currentUser});

  @override
  State<SelfWorkersScreen> createState() => _SelfWorkersScreenState();
}

class _SelfWorkersScreenState extends State<SelfWorkersScreen> {
  final _db = getStorage();
  List<SelfWorkerModel> _all = [];
  bool _loading = true;
  String? _error;
  String? _specialtyFilter; // null = الكل
  String _activeFilter = 'all'; // all | active | inactive

  bool get _canWrite {
    final role = widget.currentUser.role;
    return role == 'general_supervisor' ||
        role == 'app_admin' ||
        role == 'sub_admin';
  }

  @override
  void initState() {
    super.initState();
    _load();
  }

  List<SelfWorkerModel> get _filtered {
    return _all.where((w) {
      if (_specialtyFilter != null && w.specialty != _specialtyFilter) {
        return false;
      }
      if (_activeFilter == 'active' && !w.isActive) return false;
      if (_activeFilter == 'inactive' && w.isActive) return false;
      return true;
    }).toList();
  }

  Future<void> _load() async {
    final db = _db;
    if (db is! ApiStorageService) {
      setState(() {
        _loading = false;
        _error = 'هذه الشاشة تتطلب الاتصال بالخادم (وضع API).';
      });
      return;
    }
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final list = await db.listSelfWorkers(
        actorUserId: widget.currentUser.id,
      );
      if (!mounted) return;
      setState(() {
        _all = list;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = 'تعذر تحميل العمالة: $e';
      });
    }
  }

  Future<void> _showForm([SelfWorkerModel? item]) async {
    if (!_canWrite) return;
    final nameC = TextEditingController(text: item?.name ?? '');
    String specialty = item?.specialty ?? 'HDF';
    if (specialty != 'HDF' && specialty != 'WPC') specialty = 'HDF';

    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) {
        return StatefulBuilder(
          builder: (ctx, setLocal) {
            return AlertDialog(
              title: Text(item == null ? 'إضافة عامل' : 'تعديل عامل'),
              content: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  TextField(
                    controller: nameC,
                    decoration: const InputDecoration(
                      labelText: 'الاسم',
                      border: OutlineInputBorder(),
                    ),
                    textInputAction: TextInputAction.next,
                  ),
                  const SizedBox(height: 16),
                  InputDecorator(
                    decoration: const InputDecoration(
                      labelText: 'التخصص',
                      border: OutlineInputBorder(),
                    ),
                    child: DropdownButtonHideUnderline(
                      child: DropdownButton<String>(
                        isExpanded: true,
                        value: specialty,
                        items: SelfWorkerModel.specialties
                            .map(
                              (s) =>
                                  DropdownMenuItem(value: s, child: Text(s)),
                            )
                            .toList(),
                        onChanged: (v) {
                          if (v == null) return;
                          setLocal(() => specialty = v);
                        },
                      ),
                    ),
                  ),
                ],
              ),
              actions: [
                TextButton(
                  onPressed: () => Navigator.pop(ctx, false),
                  child: const Text('إلغاء'),
                ),
                FilledButton(
                  onPressed: () {
                    if (nameC.text.trim().isEmpty) return;
                    Navigator.pop(ctx, true);
                  },
                  child: const Text('حفظ'),
                ),
              ],
            );
          },
        );
      },
    );

    final name = nameC.text.trim();
    nameC.dispose();
    if (ok != true || name.isEmpty || !mounted) return;

    final db = _db;
    if (db is! ApiStorageService) return;
    try {
      if (item == null) {
        await db.createSelfWorker(
          actorUserId: widget.currentUser.id,
          name: name,
          specialty: specialty,
        );
      } else {
        await db.updateSelfWorker(
          actorUserId: widget.currentUser.id,
          id: item.id,
          name: name,
          specialty: specialty,
        );
      }
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('تم الحفظ'),
          backgroundColor: Colors.green,
        ),
      );
      await _load();
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('خطأ: $e'), backgroundColor: Colors.red),
      );
    }
  }

  Future<void> _toggleActive(SelfWorkerModel worker) async {
    if (!_canWrite) return;
    final activate = !worker.isActive;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(activate ? 'تفعيل' : 'إيقاف'),
        content: Text(
          activate
              ? 'تفعيل العامل «${worker.name}»؟'
              : 'إيقاف العامل «${worker.name}»؟ (لن يُحذف)',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('إلغاء'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(activate ? 'تفعيل' : 'إيقاف'),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    final db = _db;
    if (db is! ApiStorageService) return;
    try {
      await db.setSelfWorkerActive(
        actorUserId: widget.currentUser.id,
        id: worker.id,
        isActive: activate,
      );
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(activate ? 'تم التفعيل' : 'تم الإيقاف'),
          backgroundColor: Colors.green,
        ),
      );
      await _load();
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('خطأ: $e'), backgroundColor: Colors.red),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final items = _filtered;
    return Scaffold(
      appBar: AppBar(
        title: const Text('إدارة العمالة'),
        backgroundColor: const Color(0xFF1B5E20),
        foregroundColor: Colors.white,
      ),
      floatingActionButton: _canWrite
          ? FloatingActionButton(
              onPressed: () => _showForm(),
              backgroundColor: const Color(0xFF1B5E20),
              child: const Icon(Icons.add),
            )
          : null,
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : Column(
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
                  child: Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      ChoiceChip(
                        label: const Text('الكل'),
                        selected: _specialtyFilter == null,
                        onSelected: (_) =>
                            setState(() => _specialtyFilter = null),
                      ),
                      for (final s in SelfWorkerModel.specialties)
                        ChoiceChip(
                          label: Text(s),
                          selected: _specialtyFilter == s,
                          onSelected: (_) =>
                              setState(() => _specialtyFilter = s),
                        ),
                      const SizedBox(width: 8),
                      ChoiceChip(
                        label: const Text('نشط'),
                        selected: _activeFilter == 'active',
                        onSelected: (_) =>
                            setState(() => _activeFilter = 'active'),
                      ),
                      ChoiceChip(
                        label: const Text('موقوف'),
                        selected: _activeFilter == 'inactive',
                        onSelected: (_) =>
                            setState(() => _activeFilter = 'inactive'),
                      ),
                      ChoiceChip(
                        label: const Text('الكل (الحالة)'),
                        selected: _activeFilter == 'all',
                        onSelected: (_) =>
                            setState(() => _activeFilter = 'all'),
                      ),
                    ],
                  ),
                ),
                if (_error != null)
                  Padding(
                    padding: const EdgeInsets.all(16),
                    child: Text(_error!, style: const TextStyle(color: Colors.red)),
                  ),
                Expanded(
                  child: items.isEmpty
                      ? Center(
                          child: Text(
                            _error == null ? 'لا توجد عمالة' : '',
                            style: TextStyle(color: Colors.grey.shade700),
                          ),
                        )
                      : RefreshIndicator(
                          onRefresh: _load,
                          child: ListView.builder(
                            padding: const EdgeInsets.all(16),
                            itemCount: items.length,
                            itemBuilder: (context, i) {
                              final w = items[i];
                              return Card(
                                margin: const EdgeInsets.only(bottom: 8),
                                child: ListTile(
                                  title: Text(
                                    w.name,
                                    style: TextStyle(
                                      fontWeight: FontWeight.w600,
                                      color: w.isActive
                                          ? null
                                          : Colors.grey.shade600,
                                    ),
                                  ),
                                  subtitle: Padding(
                                    padding: const EdgeInsets.only(top: 6),
                                    child: Wrap(
                                      spacing: 8,
                                      runSpacing: 4,
                                      children: [
                                        Chip(
                                          label: Text(w.specialty),
                                          visualDensity: VisualDensity.compact,
                                          backgroundColor: const Color(
                                            0xFFE8F5E9,
                                          ),
                                          labelStyle: const TextStyle(
                                            color: Color(0xFF1B5E20),
                                            fontWeight: FontWeight.w600,
                                          ),
                                        ),
                                        Chip(
                                          label: Text(
                                            w.isActive ? 'نشط' : 'موقوف',
                                          ),
                                          visualDensity: VisualDensity.compact,
                                          backgroundColor: w.isActive
                                              ? Colors.green.shade50
                                              : Colors.grey.shade200,
                                        ),
                                      ],
                                    ),
                                  ),
                                  trailing: _canWrite
                                      ? Row(
                                          mainAxisSize: MainAxisSize.min,
                                          children: [
                                            IconButton(
                                              tooltip: 'تعديل',
                                              icon: const Icon(Icons.edit),
                                              onPressed: () => _showForm(w),
                                            ),
                                            TextButton(
                                              onPressed: () =>
                                                  _toggleActive(w),
                                              child: Text(
                                                w.isActive ? 'إيقاف' : 'تفعيل',
                                              ),
                                            ),
                                          ],
                                        )
                                      : null,
                                ),
                              );
                            },
                          ),
                        ),
                ),
              ],
            ),
    );
  }
}
