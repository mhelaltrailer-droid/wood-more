// Route is stored together with user in auth_persistence so it survives refresh.
export 'auth_persistence.dart' show getLastRoute, saveLastRoute, clearLastRoute;

import 'dart:html' as html;
import 'package:flutter/foundation.dart' show kIsWeb;

/// Get the initial route from URL hash (web only), or from storage.
/// Used on app startup to restore deep links like #/verify/<token>.
Future<String?> getInitialRoute() async {
  if (kIsWeb) {
    final hash = html.window.location.hash;
    if (hash.isNotEmpty) {
      // Remove leading '#' or '#/'
      String route = hash;
      if (route.startsWith('#/')) {
        route = route.substring(2);
      } else if (route.startsWith('#')) {
        route = route.substring(1);
      }
      if (route.isNotEmpty && route != 'home') {
        return route;
      }
    }
  }
  return null;
}
