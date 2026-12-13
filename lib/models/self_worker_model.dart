/// عامل ضمن فريق التنفيذ الذاتي (HDF / WPC).
class SelfWorkerModel {
  static const specialties = ['HDF', 'WPC'];

  final int id;
  final String name;
  final String specialty;
  final bool isActive;
  final int? createdBy;
  final String? createdAt;
  final String? updatedAt;

  const SelfWorkerModel({
    required this.id,
    required this.name,
    required this.specialty,
    required this.isActive,
    this.createdBy,
    this.createdAt,
    this.updatedAt,
  });

  factory SelfWorkerModel.fromMap(Map<String, dynamic> m) {
    final idRaw = m['id'];
    final id = idRaw is int ? idRaw : int.tryParse('$idRaw') ?? 0;
    final createdByRaw = m['createdBy'] ?? m['created_by'];
    final createdBy = createdByRaw == null
        ? null
        : (createdByRaw is int
            ? createdByRaw
            : int.tryParse('$createdByRaw'));
    final isActiveRaw = m['isActive'] ?? m['is_active'];
    final isActive = isActiveRaw == true ||
        isActiveRaw == 1 ||
        isActiveRaw == '1' ||
        isActiveRaw == 't' ||
        isActiveRaw == 'true';
    return SelfWorkerModel(
      id: id,
      name: (m['name'] ?? '').toString(),
      specialty: (m['specialty'] ?? '').toString().toUpperCase(),
      isActive: isActive,
      createdBy: createdBy,
      createdAt: m['createdAt']?.toString() ?? m['created_at']?.toString(),
      updatedAt: m['updatedAt']?.toString() ?? m['updated_at']?.toString(),
    );
  }

  Map<String, dynamic> toMap() => {
        'id': id,
        'name': name,
        'specialty': specialty,
        'isActive': isActive,
        'createdBy': createdBy,
        'createdAt': createdAt,
        'updatedAt': updatedAt,
      };

  SelfWorkerModel copyWith({
    int? id,
    String? name,
    String? specialty,
    bool? isActive,
    int? createdBy,
    String? createdAt,
    String? updatedAt,
  }) {
    return SelfWorkerModel(
      id: id ?? this.id,
      name: name ?? this.name,
      specialty: specialty ?? this.specialty,
      isActive: isActive ?? this.isActive,
      createdBy: createdBy ?? this.createdBy,
      createdAt: createdAt ?? this.createdAt,
      updatedAt: updatedAt ?? this.updatedAt,
    );
  }
}
