import '../models/user_model.dart';
import 'auth_persistence.dart';
import 'storage_service.dart';

bool shouldForceSignOutForMaintenance(UserModel user, bool locked) =>
    locked && !user.isPrimaryAdmin;

/// Returns true when the stored session was cleared for maintenance lock.
Future<bool> enforceMaintenanceSignOutIfNeeded(UserModel user) async {
  if (!shouldForceSignOutForMaintenance(
    user,
    await getStorage().isSystemLocked(),
  )) {
    return false;
  }
  await clearCurrentUser();
  return true;
}
