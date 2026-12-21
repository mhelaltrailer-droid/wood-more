import 'dart:async';

import 'package:app_links/app_links.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'core/app_theme.dart';
import 'firebase_options.dart';
import 'models/user_model.dart';
import 'screens/home_screen.dart';
import 'screens/login_screen.dart';
import 'screens/animated_logo_splash_screen.dart';
import 'screens/invoices_owner_verify_screen.dart';
import 'services/api_storage_service.dart';
import 'services/auth_persistence.dart';
import 'services/auth_token_session.dart';
import 'services/view_as_role_session.dart';
import 'services/local_cache_service.dart';
import 'services/route_persistence.dart';
import 'core/route_observer.dart';
import 'services/route_restore.dart';
import 'services/storage_service.dart';
import 'services/system_lock_service.dart';
import 'widgets/system_lock_watch.dart';

final GlobalKey<NavigatorState> navigatorKey = GlobalKey<NavigatorState>();

void main() async {
  // تأكد من إضافة هذين السطرين قبل runApp
  WidgetsFlutterBinding.ensureInitialized();

  try {
    await Firebase.initializeApp(
      options: DefaultFirebaseOptions.currentPlatform,
    );
  } catch (e) {
    // لا نمنع تشغيل التطبيق بالكامل عند فشل Firebase على بعض أجهزة release.
    debugPrint('Firebase init failed: $e');
  }

  await LocalCacheService.init();
  await initAuthPersistence();
  await initStorage();
  AuthTokenSession.onAuthFailure = _handleAuthFailure;

  runApp(const WoodAndMoreApp());
  _initAppLinks();
}

/// التوكن مرفوض (منتهي/ملغي) أو الخادم يطلب تحديث التطبيق → شاشة الدخول.
Future<void> _handleAuthFailure({required bool updateRequired}) async {
  ViewAsRoleSession.clear();
  await clearCurrentUser();
  final nav = navigatorKey.currentState;
  final ctx = navigatorKey.currentContext;
  if (nav == null) return;
  if (updateRequired && ctx != null && ctx.mounted) {
    ScaffoldMessenger.maybeOf(ctx)?.showSnackBar(
      const SnackBar(content: Text('من فضلك حدّث التطبيق')),
    );
  }
  nav.pushAndRemoveUntil(
    MaterialPageRoute(builder: (_) => const LoginScreen()),
    (_) => false,
  );
}

void _initAppLinks() async {
  final appLinks = AppLinks();
  
  // Handle links when app is already running
  appLinks.uriLinkStream.listen((uri) {
    _handleIncomingLink(uri);
  }, onError: (err) {
    debugPrint('App Links error: $err');
  });

  // Handle initial link when app starts from a link (cold start)
  try {
    final uri = await appLinks.getInitialLink();
    if (uri != null) {
      // Delay to ensure navigation is ready
      Future.delayed(const Duration(milliseconds: 500), () {
        _handleIncomingLink(uri);
      });
    }
  } catch (e) {
    debugPrint('Failed to get initial link: $e');
  }
}

void _handleIncomingLink(Uri uri) {
  debugPrint('Received app link: $uri');
  
  // Parse token from fragment (#/verify/<token>) or path (/verify/<token>)
  String? token;
  
  if (uri.fragment.isNotEmpty) {
    // Handle #/verify/<token>
    final fragment = uri.fragment;
    if (fragment.startsWith('/verify/')) {
      token = fragment.substring('/verify/'.length);
    } else if (fragment.startsWith('verify/')) {
      token = fragment.substring('verify/'.length);
    }
  } else if (uri.path.isNotEmpty) {
    // Handle /verify/<token>
    final path = uri.path;
    if (path.startsWith('/verify/')) {
      token = path.substring('/verify/'.length);
    }
  }
  
  if (token == null || token.isEmpty) {
    debugPrint('Invalid verify URL: no token found');
    return;
  }
  
  debugPrint('Parsed verify token: $token');
  
  // Navigate to verify screen
  _navigateToVerify(token);
}

void _navigateToVerify(String token) async {
  final context = navigatorKey.currentContext;
  if (context == null) {
    debugPrint('Navigator context not ready yet');
    return;
  }

  // Save so employee login can return to the authenticated verify screen.
  await saveLastRoute('verify/$token');

  final user = await getStoredUser();
  if (!context.mounted) return;

  // Logged-in: full authenticated verify. Visitor: public verify (no login).
  Navigator.of(context).push(
    MaterialPageRoute(
      builder: (_) => InvoicesOwnerVerifyScreen(
        currentUser: user,
        verifyToken: token,
      ),
    ),
  );
}

class WoodAndMoreApp extends StatelessWidget {
  const WoodAndMoreApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Wood & More',
      debugShowCheckedModeBanner: false,
      theme: AppTheme.theme,
      navigatorKey: navigatorKey,
      navigatorObservers: [RouteObserverProvider.routeObserver],
      localizationsDelegates: const [
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
      supportedLocales: const [Locale('ar'), Locale('en')],
      locale: const Locale('ar'),
      home: const AnimatedLogoSplashScreen(child: _AuthGate()),
    );
  }
}

/// Shows LoginScreen, public verify, or HomeScreen depending on stored user / deep link.
class _AuthGate extends StatelessWidget {
  const _AuthGate();

  Future<UserModel?> _getValidatedUser() async {
    final user = await getStoredUser();
    if (user == null) return null;
    final storage = getStorage();
    if (storage is ApiStorageService) {
      // جلسة محفوظة من نسخة قديمة بدون توكن → تسجيل دخول مرة أخرى.
      if (!hasStoredAuthToken) {
        await clearCurrentUser();
        return null;
      }
      try {
        final current = await storage.getUserByEmail(user.email);
        if (current == null) {
          await clearCurrentUser();
          return null;
        }
        if (await enforceMaintenanceSignOutIfNeeded(user)) return null;
        return user;
      } catch (_) {
        await clearCurrentUser();
        return null;
      }
    }
    if (await enforceMaintenanceSignOutIfNeeded(user)) return null;
    return user;
  }

  /// عند عدم تسجيل الدخول: افتح التحقق العام إن كان الرابط `#/verify/<token>`.
  Future<String?> _publicVerifyTokenIfAny() async {
    final name = await getInitialRoute() ?? await getLastRoute();
    if (name == null || !name.startsWith('verify/')) return null;
    final token = name.substring('verify/'.length).trim();
    return token.isEmpty ? null : token;
  }

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<UserModel?>(
      future: _getValidatedUser(),
      builder: (context, snapshot) {
        if (snapshot.connectionState == ConnectionState.waiting) {
          return const Scaffold(
            body: Center(child: CircularProgressIndicator()),
          );
        }
        final user = snapshot.data;
        if (user != null) {
          return SystemLockWatch(
            user: user,
            child: _HomeWithRouteRestore(user: user),
          );
        }
        return FutureBuilder<String?>(
          future: _publicVerifyTokenIfAny(),
          builder: (context, verifySnap) {
            if (verifySnap.connectionState == ConnectionState.waiting) {
              return const Scaffold(
                body: Center(child: CircularProgressIndicator()),
              );
            }
            final token = verifySnap.data;
            if (token != null) {
              return InvoicesOwnerVerifyScreen(verifyToken: token);
            }
            return const LoginScreen();
          },
        );
      },
    );
  }
}

/// Shows HomeScreen or the restored sub-route directly (no dashboard flash on refresh).
class _HomeWithRouteRestore extends StatefulWidget {
  final UserModel user;

  const _HomeWithRouteRestore({required this.user});

  @override
  State<_HomeWithRouteRestore> createState() => _HomeWithRouteRestoreState();
}

class _HomeWithRouteRestoreState extends State<_HomeWithRouteRestore> {
  String? _routeToShow; // null = loading, 'home' = home, else = sub-route name

  @override
  void initState() {
    super.initState();
    _loadRoute();
  }

  Future<void> _loadRoute() async {
    String? name = await getInitialRoute();
    name ??= await getLastRoute();
    if (!mounted) return;
    setState(() {
      _routeToShow = (name != null && name.isNotEmpty && name != 'home')
          ? name
          : 'home';
    });
  }

  @override
  Widget build(BuildContext context) {
    if (_routeToShow == null) {
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    }
    if (_routeToShow == 'home') {
      return HomeScreen(currentUser: widget.user);
    }
    final screen = getScreenForRoute(_routeToShow!, widget.user);
    if (screen == null) {
      return HomeScreen(currentUser: widget.user);
    }
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (bool didPop, dynamic result) async {
        if (!didPop && mounted) {
          await saveLastRoute('home');
          if (!mounted) return;
          Navigator.of(context).pushReplacement(
            MaterialPageRoute(
              builder: (_) => SystemLockWatch(
                user: widget.user,
                child: HomeScreen(currentUser: widget.user),
              ),
            ),
          );
        }
      },
      child: screen,
    );
  }
}
