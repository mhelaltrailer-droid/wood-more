class SystemLockConfig {
  final bool enabled;
  final bool lockAll;
  final Set<String> lockedRoles;
  final Set<int> allowedUserIds;
  final Set<int> lockedUserIds;

  const SystemLockConfig({
    this.enabled = false,
    this.lockAll = false,
    this.lockedRoles = const {},
    this.allowedUserIds = const {},
    this.lockedUserIds = const {},
  });

  factory SystemLockConfig.fromMap(Map<String, dynamic>? map) {
    if (map == null) return const SystemLockConfig();
    Set<int> ids(String key) => (map[key] as List? ?? const [])
        .map((e) => int.tryParse(e.toString()))
        .whereType<int>()
        .where((e) => e > 0)
        .toSet();
    final allowed = ids('allowedUserIds');
    return SystemLockConfig(
      enabled: map['enabled'] == true,
      lockAll: map['lockAll'] == true,
      lockedRoles: (map['lockedRoles'] as List? ?? const [])
          .map((e) => e.toString().trim())
          .where((e) => e.isNotEmpty)
          .toSet(),
      allowedUserIds: allowed,
      lockedUserIds: ids('lockedUserIds').difference(allowed),
    );
  }

  Map<String, dynamic> toMap() => {
    'enabled': enabled,
    'lockAll': lockAll,
    'lockedRoles': lockedRoles.toList()..sort(),
    'allowedUserIds': allowedUserIds.toList()..sort(),
    'lockedUserIds': lockedUserIds.difference(allowedUserIds).toList()..sort(),
  };

  SystemLockConfig copyWith({
    bool? enabled,
    bool? lockAll,
    Set<String>? lockedRoles,
    Set<int>? allowedUserIds,
    Set<int>? lockedUserIds,
  }) => SystemLockConfig(
    enabled: enabled ?? this.enabled,
    lockAll: lockAll ?? this.lockAll,
    lockedRoles: lockedRoles ?? this.lockedRoles,
    allowedUserIds: allowedUserIds ?? this.allowedUserIds,
    lockedUserIds: lockedUserIds ?? this.lockedUserIds,
  );
}

const List<String> systemLockRoles = [
  'site_engineer',
  'site_engineer_manager',
  'projects_manager',
  'general_supervisor',
  'operation_manager',
  'app_admin',
  'sub_admin',
  'accountant',
  'document_controller',
  'technical_office',
  'top_management',
  'op_coordinator',
  'qs',
  'finance',
  'purchaser',
];
