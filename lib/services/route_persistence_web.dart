import 'dart:html' as html;

/// Get the initial route from URL hash (web only).
/// Used on app startup to restore deep links like #/verify/<token>.
Future<String?> getInitialRoute() async {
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
  return null;
}
