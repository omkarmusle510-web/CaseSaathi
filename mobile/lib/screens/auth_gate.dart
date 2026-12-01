import 'package:flutter/material.dart';

import '../session_controller.dart';
import '../theme.dart';
import '../widgets.dart';
import 'app_shell.dart';
import 'security_screen.dart';
import 'notification_screen.dart';
import 'trusted_circle_screen.dart';

class AuthGate extends StatefulWidget {
  const AuthGate({super.key, required this.controller});

  final ZenomController controller;

  @override
  State<AuthGate> createState() => _AuthGateState();
}

class _AuthGateState extends State<AuthGate> with WidgetsBindingObserver {
  ZenomController get controller => widget.controller;
  bool _obscured = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    controller.handleLifecycleState(state);
    final obscured = state != AppLifecycleState.resumed;
    if (obscured != _obscured && mounted) setState(() => _obscured = obscured);
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: controller,
      builder: (context, _) {
        final screen = _screen();
        // The screen keeps slot 0 in every frame so obscuring the workspace
        // never unmounts the shell and discards in-progress work.
        return Stack(
          fit: StackFit.expand,
          children: <Widget>[
            screen,
            if (_obscured && screen is AppShell)
              const Positioned.fill(child: PrivacyCover()),
          ],
        );
      },
    );
  }

  Widget _screen() {
    if (controller.sessionLoading) {
      return const Scaffold(
          body: Center(child: LoadingState(message: 'Checking session…')));
    }
    if (controller.session == null) return LoginScreen(controller: controller);
    if (controller.securityLoading ||
        (controller.securityStatus == null &&
            controller.securityError == null)) {
      return const Scaffold(
          body:
              Center(child: LoadingState(message: 'Checking security setup…')));
    }
    if (controller.securityError != null && controller.securityStatus == null) {
      return SecurityUnavailableScreen(controller: controller);
    }
    if (controller.securityStatus?.recipientOnly == true) {
      return RecipientOnlyScreen(controller: controller);
    }
    if (controller.securityStatus?.setupComplete != true) {
      return SecuritySetupScreen(controller: controller);
    }
    if (!controller.unlocked) return AppLockScreen(controller: controller);
    return AppShell(controller: controller);
  }
}

class PrivacyCover extends StatelessWidget {
  const PrivacyCover({super.key});

  @override
  Widget build(BuildContext context) {
    return const ColoredBox(
      color: ZenomColors.surfaceSoft,
      child: Center(child: ZenomLogo()),
    );
  }
}

class RecipientOnlyScreen extends StatefulWidget {
  const RecipientOnlyScreen({super.key, required this.controller});

  final ZenomController controller;

  @override
  State<RecipientOnlyScreen> createState() => _RecipientOnlyScreenState();
}

class _RecipientOnlyScreenState extends State<RecipientOnlyScreen> {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback(
        (_) => widget.controller.notifications.onUnlock());
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Trusted Circle inbox'),
        actions: <Widget>[
          IconButton(
              onPressed: widget.controller.signOut,
              icon: const Icon(Icons.logout),
              tooltip: 'Sign out')
        ],
      ),
      body: Column(
        children: <Widget>[
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 14, 16, 0),
            child: IncomingTrustedRequestsPanel(controller: widget.controller),
          ),
          Expanded(child: NotificationScreen(controller: widget.controller)),
        ],
      ),
    );
  }
}

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key, required this.controller});

  final ZenomController controller;

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _emailController = TextEditingController();
  bool _sending = false;

  @override
  void dispose() {
    _emailController.dispose();
    super.dispose();
  }

  Future<void> _signIn() async {
    final email = _emailController.text.trim();
    if (email.isEmpty || !email.contains('@')) {
      widget.controller.setNotice(
          'Enter a valid email address for a magic link.', NoticeType.warning);
      return;
    }
    setState(() => _sending = true);
    await widget.controller.signInWithMagicLink(email);
    if (mounted) setState(() => _sending = false);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(22, 40, 22, 34),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 520),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  const ZenomLogo(),
                  const SizedBox(height: 58),
                  const Eyebrow('PRIVATE WORKSPACE'),
                  Text(
                    'A little more clarity,\none step at a time.',
                    style: Theme.of(context).textTheme.displaySmall?.copyWith(
                          fontSize: 31,
                          fontWeight: FontWeight.w600,
                          letterSpacing: -1.2,
                          height: 1.12,
                        ),
                  ),
                  const SizedBox(height: 13),
                  const Text(
                    'Keep your records organized at your own pace. Nothing here requires you to take the next step before you are ready.',
                    style: TextStyle(
                        color: ZenomColors.muted, fontSize: 13, height: 1.65),
                  ),
                  const SizedBox(height: 26),
                  Card(
                    color: const Color(0xFFF0F3ED),
                    child: Padding(
                      padding: const EdgeInsets.all(20),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: <Widget>[
                          const Text('Sign in with a magic link',
                              style: TextStyle(
                                  fontSize: 16, fontWeight: FontWeight.w700)),
                          const SizedBox(height: 7),
                          const Text(
                            'Your protected case records are loaded only after Supabase confirms your session. No password is collected here.',
                            style: TextStyle(
                                color: ZenomColors.muted,
                                fontSize: 11,
                                height: 1.55),
                          ),
                          const SizedBox(height: 17),
                          TextField(
                            controller: _emailController,
                            enabled: !_sending,
                            keyboardType: TextInputType.emailAddress,
                            textInputAction: TextInputAction.done,
                            onSubmitted: (_) => _signIn(),
                            decoration: const InputDecoration(
                                labelText: 'Email for a magic link',
                                hintText: 'you@example.com'),
                          ),
                          const SizedBox(height: 10),
                          SizedBox(
                            width: double.infinity,
                            child: ElevatedButton.icon(
                              onPressed: _sending ? null : _signIn,
                              icon: _sending
                                  ? const SizedBox(
                                      width: 16,
                                      height: 16,
                                      child: CircularProgressIndicator(
                                          strokeWidth: 2, color: Colors.white))
                                  : const Icon(Icons.arrow_forward, size: 16),
                              label: Text(
                                  _sending ? 'Sending…' : 'Send sign-in link'),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 16),
                  const ZenomNotice(
                    message:
                        'Private by default. CaseSaathi assists; the user decides. Review every record before sharing it.',
                    type: NoticeType.info,
                    icon: Icons.lock_outline,
                  ),
                  AnimatedBuilder(
                    animation: widget.controller,
                    builder: (context, _) {
                      final notice = widget.controller.notice;
                      if (notice == null) return const SizedBox.shrink();
                      return ZenomNotice(
                          message: notice.message, type: notice.type);
                    },
                  ),
                  const SizedBox(height: 8),
                  const Text(
                    'Protected case operations run through Supabase Auth, PostgreSQL, private Storage, and Edge Functions.',
                    style: TextStyle(
                        color: ZenomColors.mutedLight,
                        fontSize: 10,
                        height: 1.55),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
