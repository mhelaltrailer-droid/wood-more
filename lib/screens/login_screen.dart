import 'package:flutter/material.dart';
import '../core/friendly_errors.dart';
import '../models/user_model.dart';
import '../services/auth_persistence.dart';
import '../services/last_project_persistence.dart';
import '../services/password_reset_message.dart';
import '../services/route_persistence.dart';
import '../services/route_restore.dart';
import '../services/storage_service.dart';
import '../services/auth_token_session.dart';
import '../widgets/system_lock_watch.dart';
import 'home_screen.dart';
import 'invoices_owner_verify_screen.dart';

/// شاشة تسجيل الدخول - البريد الإلكتروني يحدد المستخدم ودوره
class LoginScreen extends StatefulWidget {
  final bool forcedMaintenanceSignOut;

  const LoginScreen({super.key, this.forcedMaintenanceSignOut = false});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _formKey = GlobalKey<FormState>();
  final _emailController = TextEditingController();
  final _passwordController = TextEditingController();
  final _passwordFocusNode = FocusNode();
  final _db = getStorage();
  bool _isLoading = false;
  bool _obscurePassword = true;
  String? _errorMessage;
  @override
  void dispose() {
    _emailController.dispose();
    _passwordController.dispose();
    _passwordFocusNode.dispose();
    super.dispose();
  }

  Future<void> _login() async {
    if (_isLoading) return;
    if (!_formKey.currentState!.validate()) return;

    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });

    try {
      final email = _emailController.text.trim().toLowerCase();
      // الخادم هو اللي يحدد المسؤول الأساسي: لو النظام مقفول يرد 423 لأي حد غيره.
      UserModel? loginResult;
      try {
        loginResult = await _db.validateLogin(email, _passwordController.text.trim());
      } catch (e) {
        if (!isMaintenanceLockError(e)) rethrow;
        if (!mounted) return;
        setState(() => _isLoading = false);
        Navigator.of(
          context,
        ).push(MaterialPageRoute(builder: (_) => const _SystemLockedScreen()));
        return;
      }
      if (!mounted) return;
      final user = loginResult;

      if (user == null) {
        setState(() {
          _errorMessage = 'البريد الإلكتروني أو كلمة السر غير صحيحة';
          _isLoading = false;
        });
        return;
      }

      if (!user.isPrimaryAdmin && await _db.isSystemLocked()) {
        AuthTokenSession.clear();
        if (!mounted) return;
        setState(() => _isLoading = false);
        Navigator.of(
          context,
        ).push(MaterialPageRoute(builder: (_) => const _SystemLockedScreen()));
        return;
      }

      // احفظ مسار ما بعد الدخول (مثل verify/<token> من شاشة الزائر).
      final pendingRoute = await getLastRoute() ?? await getInitialRoute();
      await saveCurrentUser(user, pendingRoute);
      try {
        final records = await _db.getAttendanceRecordsByUser(user.id);
        if (records.isNotEmpty) {
          records.sort((a, b) => b.dateTime.compareTo(a.dateTime));
          final latestWithProject = records.firstWhere(
            (r) => (r.projectName ?? '').trim().isNotEmpty,
            orElse: () => records.first,
          );
          final projectName = (latestWithProject.projectName ?? '').trim();
          if (projectName.isNotEmpty) {
            await saveLastLoginProject(
              projectId: latestWithProject.projectId,
              projectName: projectName,
            );
          }
        }
      } catch (_) {}
      if (!mounted) return;

      Widget destination = HomeScreen(currentUser: user);
      final route = pendingRoute?.trim() ?? '';
      if (route.isNotEmpty && route != 'home') {
        if (route.startsWith('verify/')) {
          final token = route.substring('verify/'.length).trim();
          if (token.isNotEmpty) {
            destination = InvoicesOwnerVerifyScreen(
              currentUser: user,
              verifyToken: token,
            );
          }
        } else {
          destination = getScreenForRoute(route, user) ?? destination;
        }
      }

      Navigator.of(context).pushReplacement(
        MaterialPageRoute(
          builder: (_) => SystemLockWatch(
            user: user,
            child: destination,
          ),
        ),
      );
    } catch (e) {
      if (mounted) {
        setState(() {
          _errorMessage = friendlyErrorMessage(e);
          _isLoading = false;
        });
      }
    }
  }

  /// «نسيت كلمة السر؟»: المستخدم يكتب بريده/اسم دخوله، والرد دائماً نفس الرسالة (بدون أي إيميل).
  Future<void> _showForgotPasswordDialog() async {
    final idC = TextEditingController(text: _emailController.text.trim());
    var sending = false;
    var sent = false;
    String? error;
    await showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialog) => AlertDialog(
          title: const Text('نسيت كلمة السر؟'),
          content: sent
              ? const Text(kForgotPasswordSentMessage)
              : Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    const Text('اكتب البريد الإلكتروني أو اسم المستخدم الخاص بك'),
                    const SizedBox(height: 12),
                    TextField(
                      controller: idC,
                      textDirection: TextDirection.ltr,
                      keyboardType: TextInputType.emailAddress,
                      decoration: const InputDecoration(
                        labelText: 'البريد الإلكتروني / اسم المستخدم',
                        border: OutlineInputBorder(),
                      ),
                    ),
                    if (error != null) ...[
                      const SizedBox(height: 12),
                      Text(error!, style: TextStyle(color: Colors.orange.shade800)),
                    ],
                  ],
                ),
          actions: sent
              ? [
                  FilledButton(
                    onPressed: () => Navigator.pop(ctx),
                    child: const Text('حسنًا'),
                  ),
                ]
              : [
                  TextButton(
                    onPressed: sending ? null : () => Navigator.pop(ctx),
                    child: const Text('إلغاء'),
                  ),
                  FilledButton(
                    onPressed: sending
                        ? null
                        : () async {
                            final id = idC.text.trim();
                            if (id.isEmpty) {
                              setDialog(() => error = 'أدخل البريد الإلكتروني أو اسم المستخدم');
                              return;
                            }
                            setDialog(() {
                              sending = true;
                              error = null;
                            });
                            try {
                              await _db.requestPasswordReset(id);
                              setDialog(() {
                                sending = false;
                                sent = true;
                              });
                            } catch (_) {
                              setDialog(() {
                                sending = false;
                                error = 'تعذر إرسال الطلب، حاول مرة أخرى';
                              });
                            }
                          },
                    child: sending
                        ? const SizedBox(
                            height: 18,
                            width: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Text('إرسال الطلب'),
                  ),
                ],
        ),
      ),
    );
    idC.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Container(
        decoration: const BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [Color(0xFF1B5E20), Color(0xFF0D3B0D)],
          ),
        ),
        child: SafeArea(
          child: Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(24),
              child: Form(
                key: _formKey,
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    if (widget.forcedMaintenanceSignOut) ...[
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(12),
                        margin: const EdgeInsets.only(bottom: 16),
                        decoration: BoxDecoration(
                          color: Colors.orange.shade50,
                          borderRadius: BorderRadius.circular(8),
                          border: Border.all(color: Colors.orange.shade200),
                        ),
                        child: Row(
                          children: [
                            Icon(
                              Icons.build_circle_outlined,
                              color: Colors.orange.shade800,
                            ),
                            const SizedBox(width: 8),
                            const Expanded(
                              child: Text(
                                'تم إنهاء جلستك تلقائياً لأن النظام في وضع الصيانة.',
                                style: TextStyle(fontWeight: FontWeight.w600),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                    Image.asset(
                      'assets/images/logo.png',
                      height: 120,
                      fit: BoxFit.contain,
                      errorBuilder: (_, __, ___) => const Icon(
                        Icons.forest,
                        size: 80,
                        color: Colors.white,
                      ),
                    ),
                    const SizedBox(height: 24),
                    const Text(
                      'Wood & More Interiors',
                      style: TextStyle(
                        fontSize: 22,
                        fontWeight: FontWeight.bold,
                        color: Colors.white,
                        letterSpacing: 1,
                      ),
                    ),
                    const SizedBox(height: 48),
                    Container(
                      padding: const EdgeInsets.all(24),
                      decoration: BoxDecoration(
                        color: Colors.white,
                        borderRadius: BorderRadius.circular(16),
                        boxShadow: [
                          BoxShadow(
                            color: Colors.black.withOpacity(0.2),
                            blurRadius: 12,
                            offset: const Offset(0, 4),
                          ),
                        ],
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          const Text(
                            'تسجيل الدخول',
                            style: TextStyle(
                              fontSize: 22,
                              fontWeight: FontWeight.bold,
                            ),
                            textAlign: TextAlign.center,
                          ),
                          const SizedBox(height: 24),
                          TextFormField(
                            controller: _emailController,
                            keyboardType: TextInputType.emailAddress,
                            textDirection: TextDirection.ltr,
                            textInputAction: TextInputAction.next,
                            autofillHints: const [AutofillHints.username],
                            onFieldSubmitted: (_) =>
                                _passwordFocusNode.requestFocus(),
                            decoration: const InputDecoration(
                              labelText: 'البريد الإلكتروني',
                              hintText: 'user@mail.com',
                              prefixIcon: Icon(Icons.email_outlined),
                              border: OutlineInputBorder(),
                            ),
                            validator: (v) {
                              if (v == null || v.trim().isEmpty) {
                                return 'أدخل البريد الإلكتروني';
                              }
                              return null;
                            },
                          ),
                          const SizedBox(height: 16),
                          TextFormField(
                            controller: _passwordController,
                            focusNode: _passwordFocusNode,
                            obscureText: _obscurePassword,
                            textDirection: TextDirection.ltr,
                            textInputAction: TextInputAction.done,
                            autofillHints: const [AutofillHints.password],
                            onFieldSubmitted: (_) => _login(),
                            decoration: InputDecoration(
                              labelText: 'كلمة السر',
                              hintText: 'الافتراضية المؤقتة: 0000',
                              prefixIcon: const Icon(Icons.lock_outline),
                              border: const OutlineInputBorder(),
                              suffixIcon: IconButton(
                                icon: Icon(
                                  _obscurePassword
                                      ? Icons.visibility_off
                                      : Icons.visibility,
                                ),
                                onPressed: () => setState(
                                  () => _obscurePassword = !_obscurePassword,
                                ),
                              ),
                            ),
                            validator: (v) {
                              if (v == null || v.isEmpty) {
                                return 'أدخل كلمة السر';
                              }
                              return null;
                            },
                          ),
                          Align(
                            alignment: AlignmentDirectional.centerStart,
                            child: TextButton(
                              onPressed: _isLoading ? null : _showForgotPasswordDialog,
                              child: const Text('نسيت كلمة السر؟'),
                            ),
                          ),
                          if (_errorMessage != null) ...[
                            const SizedBox(height: 16),
                            Container(
                              padding: const EdgeInsets.all(12),
                              decoration: BoxDecoration(
                                color: Colors.orange.shade50,
                                borderRadius: BorderRadius.circular(8),
                              ),
                              child: Row(
                                children: [
                                  Icon(
                                    Icons.error_outline,
                                    color: Colors.orange.shade800,
                                  ),
                                  const SizedBox(width: 8),
                                  Expanded(
                                    child: Text(
                                      _errorMessage!,
                                      style: TextStyle(
                                        color: Colors.orange.shade800,
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ],
                          const SizedBox(height: 24),
                          SizedBox(
                            width: double.infinity,
                            child: FilledButton(
                              onPressed: _isLoading ? null : _login,
                              style: FilledButton.styleFrom(
                                padding: const EdgeInsets.symmetric(
                                  vertical: 16,
                                ),
                                backgroundColor: const Color(0xFF1B5E20),
                              ),
                              child: _isLoading
                                  ? const SizedBox(
                                      height: 24,
                                      width: 24,
                                      child: CircularProgressIndicator(
                                        color: Colors.white,
                                        strokeWidth: 2,
                                      ),
                                    )
                                  : const Text('دخول'),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _SystemLockedScreen extends StatelessWidget {
  const _SystemLockedScreen();

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Container(
        width: double.infinity,
        padding: const EdgeInsets.all(24),
        child: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                Icons.build_circle_outlined,
                size: 90,
                color: Colors.orange.shade700,
              ),
              const SizedBox(height: 16),
              const Text(
                systemLockedScreenMessage,
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold),
              ),
              const SizedBox(height: 24),
              FilledButton.icon(
                onPressed: () => Navigator.of(context).pop(),
                icon: const Icon(Icons.arrow_back),
                label: const Text('رجوع'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
