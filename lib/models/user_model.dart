import '../core/cont_invoices_constants.dart';
import '../core/invoices_owner_constants.dart';
import '../core/shop_drawing_constants.dart';
import 'expense_statement_model.dart';

/// نموذج المستخدم - مهندس موقع أو مدير المشروعات أو Projects Manager
class UserModel {
  static const String siteEngineerManagerRoleLabel = 'مدير المشروعات';
  static const String projectsManagerRoleLabel = 'Projects Manager';
  static const String generalSupervisorRoleLabel = 'مشرف عام';
  static const String documentControllerRoleLabel = 'Document Controller';
  static const String technicalOfficeRoleLabel = 'المكتب الفني';
  static const String topManagementRoleLabel = 'Top Managment';
  static const String opCoordinatorRoleLabel = 'Op-Coordinator';
  static const String subAdminRoleLabel = 'Sub-Admin';
  static const String qsRoleLabel = 'QS';
  static const String financeRoleLabel = 'Finance';
  static const String purchaserRoleLabel = 'Purchaser';
  /// إيميل مسؤول الوضع المحلي (SQLite/المتصفح بدون API) فقط — مش إيميل المسؤول الحقيقي.
  /// المسؤول الأساسي الحقيقي يحدده الخادم عبر [isPrimaryAdmin].
  static const String localAdminEmail = 'admin@wood-more.local';
  /// محاسب Invoices (Owner) — Ah.Amin فقط من دور المحاسب.
  static const String invoicesOwnerAccountantEmail = 'ah-amin';

  /// قيمة الدور في قاعدة البيانات.
  static const String roleProjectsManager = 'projects_manager';
  static const String roleSubAdmin = 'sub_admin';
  static const String roleQs = 'qs';
  static const String roleFinance = 'finance';
  static const String rolePurchaser = 'purchaser';

  final int id;
  final String name;
  final String email;
  /// الدور الحقيقي في قاعدة البيانات (لا يتغير مع View as).
  final String dbRole;
  /// عند تعيينه للمسؤول الأساسي: يُعامل كأنه هذا الدور (أيقونات/صلاحيات).
  /// `null` = وضع المسؤول الأساسي الكامل.
  final String? viewAsRole;

  /// يحدده الخادم (isPrimaryAdmin في رد تسجيل الدخول) — التطبيق لا يعرف إيميل المسؤول الأساسي.
  final bool isPrimaryAdmin;

  const UserModel({
    required this.id,
    required this.name,
    required this.email,
    required String role,
    this.viewAsRole,
    this.isPrimaryAdmin = false,
  }) : dbRole = role;

  /// الدور الفعّال للصلاحيات والأيقونات (View as إن وُجد، وإلا dbRole).
  String get role {
    final v = viewAsRole?.trim();
    if (v != null && v.isNotEmpty) return v;
    return dbRole;
  }

  /// هل المسؤول الأساسي في وضع View as لدور آخر؟
  bool get isViewingAsOtherRole {
    final v = viewAsRole?.trim();
    return v != null && v.isNotEmpty;
  }

  /// هل يحق لهذا الحساب استخدام قائمة View as؟
  bool get canUseViewAsRole => isPrimaryAdmin;

  UserModel withViewAsRole(String? role) {
    final v = role?.trim();
    if (v == null || v.isEmpty || v == 'app_admin') {
      return UserModel(
        id: id,
        name: name,
        email: email,
        role: dbRole,
        isPrimaryAdmin: isPrimaryAdmin,
      );
    }
    return UserModel(
      id: id,
      name: name,
      email: email,
      role: dbRole,
      viewAsRole: v,
      isPrimaryAdmin: isPrimaryAdmin,
    );
  }

  bool get isSiteEngineer => role == 'site_engineer';
  bool get isDocumentController => role == 'document_controller';
  bool get isGeneralSupervisor => role == 'general_supervisor';
  bool get isTechnicalOffice => role == shopDrawingRoleTechnicalOffice;
  bool get isTopManagement => role == shopDrawingRoleTopManagement;
  bool get isOperationManager => role == 'operation_manager';
  bool get isOpCoordinator => role == 'op_coordinator';
  bool get isSubAdmin => role == roleSubAdmin;
  bool get isQs => role == roleQs;
  bool get isFinance => role == roleFinance;
  bool get isPurchaser => role == rolePurchaser;
  bool get isSiteEngineerManager => role == 'site_engineer_manager';
  bool get isProjectsManager => role == roleProjectsManager;

  /// حالياً نفس صلاحيات مدير المشروعات — للتوسعة لاحقاً على Projects Manager فقط.
  bool get hasSiteEngineerManagerPrivileges =>
      isSiteEngineerManager || isProjectsManager;

  /// أيقونة Meetings + جرس إشعارات الاجتماعات في الشاشة الرئيسية.
  /// للأدمن: المسؤول الرئيسي فقط (يحدده الخادم).
  bool get canAccessMeetings =>
      isOpCoordinator ||
      isOperationManager ||
      hasSiteEngineerManagerPrivileges ||
      isTechnicalOffice ||
      isSubAdmin ||
      isPrimaryAppAdmin;

  bool get canUseMeetingsNotification => canAccessMeetings;

  /// إنشاء/رفع/استبدال ملفات الاجتماعات — Op-Coordinator فقط.
  bool get canUploadMeetings => isOpCoordinator;

  /// حذف ملف أو اجتماع بالكامل — المسؤول الرئيسي فقط.
  bool get canDeleteMeetings => isPrimaryAppAdmin;
  /// مدير مشروعات Shop-Drawing: البريد المحدد، أو دور Projects Manager بالكامل.
  bool get isShopDrawingProjectManager =>
      isProjectsManager ||
      (isSiteEngineerManager && isShopDrawingPmEmail(email));

  /// رفع سجلات MS-SD (Document Controller فقط).
  bool get canUploadMsSd => isDocumentController;

  /// عرض سجلات MS-SD (DC + مهندس/مدير/مشرف/عمليات).
  bool get canViewMsSd =>
      isDocumentController ||
      isSiteEngineer ||
      isManager ||
      isGeneralSupervisor;

  /// تعديل/حذف سجلات MS-SD بعد الحفظ — المسؤول المحدد فقط.
  bool get canManageMsSdRecords => isPrimaryAppAdmin;

  /// رفع سجلات MoS-ITP (Document Controller فقط).
  bool get canUploadMosItp => isDocumentController;

  /// عرض سجلات MoS-ITP (DC + مهندس/مدير/مشرف/عمليات).
  bool get canViewMosItp =>
      isDocumentController ||
      isSiteEngineer ||
      isManager ||
      isGeneralSupervisor;

  /// تعديل/حذف سجلات MoS-ITP بعد الحفظ — المسؤول المحدد فقط.
  bool get canManageMosItpRecords => isPrimaryAppAdmin;

  /// رفع مرفقات IR / MIR (مهندس موقع أو Document Controller).
  bool get canUploadIrMir => isSiteEngineer || isDocumentController;

  /// عرض مرفقات IR/MIR ووحدات المستندات (بدون رفع من مهندس الموقع).
  bool get canViewUploadedDocuments =>
      isManager || isAdmin || isSubAdmin || isDocumentController;
  bool get isManager =>
      hasSiteEngineerManagerPrivileges ||
      role == 'general_supervisor' ||
      role == 'operation_manager' ||
      role == 'app_admin';

  /// زر الإشعارات في الشاشة الرئيسية (بدون طلبات السحب لـ مشرف عام).
  bool get canUseNotifications =>
      role == 'site_engineer' ||
      hasSiteEngineerManagerPrivileges ||
      role == 'general_supervisor' ||
      role == 'operation_manager' ||
      role == 'app_admin' ||
      isSubAdmin;
  bool get isAdmin => role == 'app_admin';
  bool get isAccountant => role == 'accountant';

  /// إدارة أرصدة المستخدمين (إضافة/سحب) — المحاسب ومدير المشروعات.
  bool get canManageUserBalances =>
      isAccountant || hasSiteEngineerManagerPrivileges;

  /// ضبط رصيد مستخدم يدوياً (تعيين مباشر بدون سجل حركات) — المسؤول الأساسي فقط.
  bool get canSetUserBalancesDirectly => isPrimaryAppAdmin;

  /// موافقة / رفض طلبات سحب الخامات (مدير المشروعات أو مدير العمليات).
  bool get canActOnWithdrawalRequests =>
      hasSiteEngineerManagerPrivileges || role == 'operation_manager';

  /// رفع نسخ التطبيق (APK) وإدارة الإصدارات — البريد الأساسي فقط.
  bool get canManageAppVersions => isPrimaryAppAdmin;

  /// عرض أيقونة Versions — مؤقتاً لدور app_admin فقط (مخفية عن باقي الأدوار).
  bool get canViewAppVersionsIcon => isAdmin && !isViewingAsOtherRole;

  /// إدارة إلغاء سحب الخامات من المخزن (لوحة التحكم): مسؤول التطبيق بهذا البريد فقط.
  bool get canManageWarehouseWithdrawalReset => isPrimaryAppAdmin && isAdmin;

  /// حذف/تعديل أي خطة عمل اليوم أو الغد (تقارير مفصّلة) — لهذا البريد فقط.
  bool get canManageAnySiteWorkPlan => isPrimaryAppAdmin;

  /// التحكم في إظهار/إخفاء أيقونات الواجهة — لهذا البريد فقط.
  bool get canManageIconsControl => isPrimaryAppAdmin;

  /// تقارير التأجيل/الغرامات: مدير العمليات، Sub-Admin، أو المسؤول الأساسي.
  bool get canAccessPostponeFinesReports =>
      role == 'operation_manager' || isSubAdmin || isPrimaryAppAdmin;

  /// حذف مرفقات IR / MIR — مسؤول التطبيق بهذا البريد فقط.
  bool get canDeleteIrMirAttachments => isPrimaryAppAdmin && isAdmin;

  /// عرض بيانات الصرف (مسار الاعتماد) + حذف — مسؤول التطبيق بهذا البريد فقط.
  bool get canManageSiteEngineerExpensesReport =>
      isPrimaryAppAdmin && isAdmin;

  /// اعتماد/رفض بيانات صرف مهندسي المواقع — البريد المعتمد أو Projects Manager.
  bool get canApproveExpenseStatements =>
      isProjectsManager ||
      email.trim().toLowerCase() == ExpenseStatementModel.approverEmail;

  /// الاطلاع على بيانات الصرف المعتمدة/المرفوضة (مدير العمليات + المسؤول الأساسي).
  bool get canViewCustodyExpensesArchive =>
      isOperationManager || isPrimaryAppAdmin;

  /// حذف أي بيان صرف — المسؤول الأساسي فقط.
  bool get canDeleteExpenseStatements => isPrimaryAppAdmin;

  /// حذف أي حركة من سجل العهد/المصروفات — المسؤول الأساسي فقط.
  bool get canDeleteCustodyLogMovements => isPrimaryAppAdmin;

  /// Cont-Invoices — QS / Ah.Amin / PM / OM / app_admin / Sub-Admin (الظهور أيضاً عبر Icons Control).
  bool get canAccessContInvoices =>
      isQs ||
      isAccountant ||
      isProjectsManager ||
      isOperationManager ||
      isAdmin ||
      isSubAdmin;

  /// حسابات المقاولين — أهلية الدور؛ الظهور الفعلي عبر Icons Control
  /// (افتراضي On لكل app_admin / Sub-Admin).
  bool get canAccessContractorAccounts =>
      isAdmin ||
      isSubAdmin ||
      isQs ||
      isAccountant ||
      isFinance ||
      isOperationManager ||
      isProjectsManager;

  /// مستخلص مقاول-Progress — الأدمن و QS-User يدخلان نسب الإنجاز.
  bool get canAccessContProgress =>
      isAdmin || isSubAdmin || isQs || isContInvoicesQsEmail(email);

  /// تعديل/حذف إنجازات Progress — المسؤول الأساسي فقط.
  bool get canManageContProgressReports => isPrimaryAppAdmin;

  /// أيقونة Invoices (Owner) — QS، Finance، المكتب الفني، العمليات، Projects Manager، Sub-Admin، Ah.Amin، والمسؤول الأساسي.
  bool get canAccessInvoicesOwner =>
      isQs ||
      isFinance ||
      isTechnicalOffice ||
      isOperationManager ||
      isProjectsManager ||
      isSubAdmin ||
      canCreateInvoicesOwner ||
      canManageInvoicesOwner;

  /// إنشاء / إعادة إرسال Invoices (Owner) — بالبريد: ah-amin، QS-User، Ali.
  bool get canCreateInvoicesOwner => isInvoicesOwnerCreatorEmail(email);

  /// Ah.Amin يرى طلباته فقط ولا يشارك في اعتماد خطوات التداول.
  bool get isInvoicesOwnerAhAminOnlyViewer => isInvoicesOwnerAhAminEmail(email);

  /// اعتماد/إرجاع في خطوات التداول (QS، المكتب الفني، PM، Finance، OM).
  bool get canActAsInvoicesOwnerApprover =>
      isQs ||
      isTechnicalOffice ||
      isProjectsManager ||
      isFinance ||
      isOperationManager;

  /// إدارة Invoices (Owner): حذف مستخلص/مرفق — المسؤول الأساسي فقط (اطلاع + حذف).
  bool get canManageInvoicesOwner => isPrimaryAppAdmin;

  /// سجل تداول Invoices (Owner) — المسؤول الأساسي + مدير العمليات.
  bool get canViewInvoicesOwnerActivityLog =>
      isPrimaryAppAdmin || isOperationManager || isTechnicalOffice;

  /// تبويب Monthly Checklist + إدارة قائمة المشاريع والعلامات اليدوية.
  bool get canAccessInvoicesOwnerMonthlyChecklist =>
      isPrimaryAppAdmin || isOperationManager;

  /// التصرف في خطوة الحالة الحالية (اعتماد أو إعادة).
  bool canActOnInvoicesOwnerStatus(String status) {
    switch (status.trim()) {
      case 'returned_to_creator':
        return canCreateInvoicesOwner;
      case 'pending_qs':
        return isQs;
      case 'pending_technical_office':
        return isTechnicalOffice;
      case 'pending_projects_manager':
        return isProjectsManager;
      case 'pending_finance':
        return isFinance;
      case 'pending_operation_manager':
        return isOperationManager;
      default:
        return false;
    }
  }

  bool isInvoicesOwnerCurrentAssignee({
    required int? currentAssigneeUserId,
  }) =>
      currentAssigneeUserId != null && currentAssigneeUserId == id;

  /// تنزيل المرفقات:
  /// - قبل الاعتماد: المسند إليه فقط
  /// - بعد الاعتماد النهائي: كل المتداولين (اطلاع + تنزيل فقط)
  bool canDownloadInvoicesOwnerAttachments({
    required String status,
    required int? currentAssigneeUserId,
    int? createdByUserId,
  }) {
    if (status == invoicesOwnerStatusApproved) {
      if (!canAccessInvoicesOwner) return false;
      if (isInvoicesOwnerAhAminOnlyViewer) {
        return createdByUserId != null && createdByUserId == id;
      }
      return true;
    }
    if (status == invoicesOwnerStatusReturnedCreator) {
      return false;
    }
    if (!isInvoicesOwnerCurrentAssignee(
      currentAssigneeUserId: currentAssigneeUserId,
    )) {
      return false;
    }
    return canActOnInvoicesOwnerStatus(status);
  }

  /// إضافة/حذف/استبدال المرفقات — المسند إليه فقط قبل الاعتماد.
  bool canManageInvoicesOwnerAttachmentsAsAssignee({
    required String status,
    required int? currentAssigneeUserId,
  }) {
    if (status == invoicesOwnerStatusApproved ||
        status == invoicesOwnerStatusReturnedCreator) {
      return false;
    }
    if (!isInvoicesOwnerCurrentAssignee(
      currentAssigneeUserId: currentAssigneeUserId,
    )) {
      return false;
    }
    return canActOnInvoicesOwnerStatus(status);
  }

  /// أيقونة Reports-SYS في الواجهة الرئيسية.
  bool get canAccessReportsSysHomeIcon => canParticipateInReportsSys;

  /// المشاركة في تداول Reports-SYS (استلام وتوجيه عبر الإشعارات).
  bool get canParticipateInReportsSys => true;

  /// عرض النظام كاملاً: أرشيف + كل المرفوضة + تبويب «الكل».
  bool get canViewReportsSysFullAccess =>
      role == 'app_admin' ||
      isSubAdmin ||
      role == 'operation_manager' ||
      hasSiteEngineerManagerPrivileges ||
      role == 'general_supervisor' ||
      role == 'document_controller';

  /// أرشفة تقارير Reports-SYS — نفس أدوار العرض الكامل.
  bool get canArchiveReportsSys => canViewReportsSysFullAccess;

  bool get canViewReportsSysArchiveTab => canViewReportsSysFullAccess;

  bool get canViewReportsSysAllTab => canViewReportsSysFullAccess;

  /// تصدير PDF للتقارير المؤرشفة — مدير العمليات + مسؤولو التطبيق + Sub-Admin.
  bool get canExportReportsSysArchivePdf =>
      isOperationManager || isAdmin || isSubAdmin;

  /// تبويب سجل حركات Reports-SYS — Operation Manager + المسؤول الأساسي فقط.
  bool get canViewReportsSysActivityLog =>
      isOperationManager || isPrimaryAppAdmin;

  /// أيقونة Shop-drawing في الشاشة الرئيسية.
  bool get canAccessShopDrawingHomeIcon =>
      isTechnicalOffice ||
      isTopManagement ||
      isShopDrawingProjectManager ||
      isOperationManager ||
      canManageShopDrawingApproved;

  /// إجراءات مدير المشروعات في Shop-drawing.
  bool get canActAsShopDrawingProjectManager => isShopDrawingProjectManager;

  /// اعتماد نهائي من مدير العمليات.
  bool get canApproveShopDrawingAsOm => isOperationManager;

  /// إرجاع OM للمكتب الفني + تعديل checkboxes/مرفقات قبل الاعتماد.
  bool get canEditOrReturnShopDrawingAsOm => isOperationManager;

  /// عرض Shop-Drawing & PO للقراءة فقط (Top Management).
  bool get canViewShopDrawingReadOnly => isTopManagement;

  /// إدارة Shop-Drawing & PO (حذف بأي مرحلة، عرض كامل…) — مسؤول التطبيق المحدد فقط.
  bool get canManageShopDrawingApproved => isPrimaryAppAdmin;

  /// المسؤول الأساسي بصلاحياته الكاملة — تُلغى أثناء View as لدور آخر.
  bool get isPrimaryAppAdmin => isPrimaryAdmin && !isViewingAsOtherRole;

  /// جرس shop-darwing-notification في الشاشة الرئيسية (مدير العمليات + المسؤول).
  bool get canUseShopDarwingNotification =>
      isOperationManager || canManageShopDrawingApproved;

  /// إشعارات داخل أيقونة Shop-drawing (مكتب فني + مدير المشروعات المحدد).
  bool get canSeeShopDrawingModuleNotifications =>
      isTechnicalOffice || isShopDrawingProjectManager;

  Map<String, dynamic> toMap() {
    return {
      'id': id,
      'name': name,
      'email': email,
      'role': dbRole,
      'isPrimaryAdmin': isPrimaryAdmin,
    };
  }

  factory UserModel.fromMap(Map<String, dynamic> map) {
    int parseId(dynamic v) => v is int ? v : int.parse(v.toString());
    return UserModel(
      id: parseId(map['id']),
      name: (map['name'] ?? '').toString(),
      email: (map['email'] ?? '').toString(),
      role: (map['role'] ?? 'site_engineer').toString(),
      isPrimaryAdmin: map['isPrimaryAdmin'] == true,
    );
  }
}
