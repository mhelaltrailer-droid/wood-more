import 'package:flutter/material.dart';

import '../core/friendly_errors.dart';
import '../core/role_labels.dart';
import '../models/system_lock_config.dart';
import '../models/user_model.dart';
import '../services/storage_service.dart';

class SystemLockAdminScreen extends StatefulWidget {
  final UserModel currentUser;
  const SystemLockAdminScreen({super.key, required this.currentUser});

  @override
  State<SystemLockAdminScreen> createState() => _SystemLockAdminScreenState();
}

class _SystemLockAdminScreenState extends State<SystemLockAdminScreen> {
  final _db = getStorage();
  final _search = TextEditingController();
  SystemLockConfig _config = const SystemLockConfig();
  List<UserModel> _users = const [];
  bool _loading = true;
  bool _saving = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final results = await Future.wait<dynamic>([
        _db.getSystemLockConfig(),
        _db.getUsers(requesterEmail: widget.currentUser.email),
      ]);
      if (!mounted) return;
      setState(() {
        _config = results[0] as SystemLockConfig;
        _users =
            (results[1] as List<UserModel>)
                .where((u) => u.id != widget.currentUser.id)
                .toList()
              ..sort((a, b) => a.name.compareTo(b.name));
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = friendlyErrorMessage(e);
      });
    }
  }

  Future<void> _save() async {
    setState(() => _saving = true);
    try {
      final saved = await _db.saveSystemLockConfig(_config);
      if (!mounted) return;
      setState(() => _config = saved);
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('تم حفظ إعدادات قفل النظام')),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(friendlyErrorMessage(e))));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  void _toggleRole(String role, bool value) {
    final roles = {..._config.lockedRoles};
    value ? roles.add(role) : roles.remove(role);
    setState(() => _config = _config.copyWith(lockedRoles: roles));
  }

  void _toggleUser(int id, {required bool allowed, required bool value}) {
    final allowedIds = {..._config.allowedUserIds};
    final lockedIds = {..._config.lockedUserIds};
    if (allowed) {
      value ? allowedIds.add(id) : allowedIds.remove(id);
      if (value) lockedIds.remove(id);
    } else {
      value ? lockedIds.add(id) : lockedIds.remove(id);
      if (value) allowedIds.remove(id);
    }
    setState(
      () => _config = _config.copyWith(
        allowedUserIds: allowedIds,
        lockedUserIds: lockedIds,
      ),
    );
  }

  Widget _userPicker({required bool allowed}) {
    final query = _search.text.trim().toLowerCase();
    final users = _users.where((u) {
      if (query.isEmpty) return true;
      return u.name.toLowerCase().contains(query) ||
          u.email.toLowerCase().contains(query) ||
          arabicRoleLabel(u.dbRole).contains(query);
    }).toList();
    if (users.isEmpty) {
      return const Padding(
        padding: EdgeInsets.all(16),
        child: Text('لا يوجد مستخدمون مطابقون'),
      );
    }
    return ConstrainedBox(
      constraints: const BoxConstraints(maxHeight: 320),
      child: ListView.builder(
        shrinkWrap: true,
        itemCount: users.length,
        itemBuilder: (_, i) {
          final user = users[i];
          final selected = allowed
              ? _config.allowedUserIds.contains(user.id)
              : _config.lockedUserIds.contains(user.id);
          return CheckboxListTile(
            value: selected,
            onChanged: _config.enabled && !_config.lockAll
                ? (v) =>
                      _toggleUser(user.id, allowed: allowed, value: v == true)
                : null,
            title: Text(user.name),
            subtitle: Text('${user.email} — ${arabicRoleLabel(user.dbRole)}'),
            controlAffinity: ListTileControlAffinity.leading,
          );
        },
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Directionality(
      textDirection: TextDirection.rtl,
      child: Scaffold(
        appBar: AppBar(
          title: const Text('قفل النظام (الصيانة)'),
          backgroundColor: const Color(0xFF1B5E20),
          foregroundColor: Colors.white,
        ),
        body: _loading
            ? const Center(child: CircularProgressIndicator())
            : _error != null
            ? Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(_error!, textAlign: TextAlign.center),
                    const SizedBox(height: 12),
                    FilledButton(
                      onPressed: _load,
                      child: const Text('إعادة المحاولة'),
                    ),
                  ],
                ),
              )
            : ListView(
                padding: const EdgeInsets.all(16),
                children: [
                  Card(
                    child: SwitchListTile(
                      title: const Text('تفعيل قفل النظام'),
                      subtitle: const Text(
                        'المسؤول الأساسي يفضل شغال دائمًا، والمقفول عليهم يخرجوا وتترفض كتاباتهم من السيرفر.',
                      ),
                      value: _config.enabled,
                      onChanged: (v) => setState(
                        () => _config = _config.copyWith(enabled: v),
                      ),
                    ),
                  ),
                  Card(
                    child: SwitchListTile(
                      title: const Text('قفل على الكل'),
                      subtitle: const Text(
                        'بدل اختيار أدوار أو مستخدمين معينين',
                      ),
                      value: _config.lockAll,
                      onChanged: _config.enabled
                          ? (v) => setState(
                              () => _config = _config.copyWith(lockAll: v),
                            )
                          : null,
                    ),
                  ),
                  const SizedBox(height: 12),
                  Text(
                    'الأدوار المقفول عليها',
                    style: Theme.of(context).textTheme.titleMedium,
                  ),
                  Card(
                    child: Column(
                      children: [
                        for (final role in systemLockRoles)
                          CheckboxListTile(
                            value: _config.lockedRoles.contains(role),
                            onChanged: _config.enabled && !_config.lockAll
                                ? (v) => _toggleRole(role, v == true)
                                : null,
                            title: Text(arabicRoleLabel(role)),
                            controlAffinity: ListTileControlAffinity.leading,
                          ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: _search,
                    onChanged: (_) => setState(() {}),
                    decoration: const InputDecoration(
                      labelText: 'بحث في المستخدمين',
                      prefixIcon: Icon(Icons.search),
                      border: OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 12),
                  Card(
                    child: ExpansionTile(
                      title: Text(
                        'دائمًا مسموح لهم (${_config.allowedUserIds.length})',
                      ),
                      subtitle: const Text(
                        'استثناءات تفضل شغالة حتى لو دورها مقفول',
                      ),
                      children: [_userPicker(allowed: true)],
                    ),
                  ),
                  Card(
                    child: ExpansionTile(
                      title: Text(
                        'دائمًا مقفول عليهم (${_config.lockedUserIds.length})',
                      ),
                      subtitle: const Text(
                        'استثناءات تتقفل حتى لو دورها مش مقفول',
                      ),
                      children: [_userPicker(allowed: false)],
                    ),
                  ),
                  const SizedBox(height: 16),
                  FilledButton.icon(
                    onPressed: _saving ? null : _save,
                    icon: _saving
                        ? const SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Icon(Icons.save),
                    label: const Text('حفظ'),
                  ),
                ],
              ),
      ),
    );
  }
}
