// Route is stored together with user in auth_persistence so it survives refresh.
export 'auth_persistence.dart' show getLastRoute, saveLastRoute, clearLastRoute;

export 'route_persistence_stub.dart'
    if (dart.library.html) 'route_persistence_web.dart';
