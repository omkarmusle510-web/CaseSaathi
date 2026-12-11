import 'package:flutter/material.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import 'repository.dart';
import 'screens/auth_gate.dart';
import 'session_controller.dart';
import 'theme.dart';
import 'widgets.dart';

const _supabaseUrl = String.fromEnvironment('SUPABASE_URL');
const _supabaseAnonKey = String.fromEnvironment('SUPABASE_ANON_KEY');

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final configured =
      _supabaseUrl.trim().isNotEmpty && _supabaseAnonKey.trim().isNotEmpty;
  ZenomController? controller;
  String? initializationError;

  if (configured) {
    try {
      await Supabase.initialize(
        url: _supabaseUrl,
        publishableKey: _supabaseAnonKey,
        authOptions:
            const FlutterAuthClientOptions(authFlowType: AuthFlowType.pkce),
      );
      controller = ZenomController(
        configured: true,
        repository: ZenomRepository(
          client: Supabase.instance.client,
          supabaseUrl: _supabaseUrl,
          anonKey: _supabaseAnonKey,
        ),
      );
      await controller.initialize();
    } catch (error) {
      initializationError =
          error.toString().replaceFirst(RegExp(r'^Exception:\s*'), '');
    }
  }

  runApp(ZenomApp(
      controller: controller, configurationError: initializationError));
}

class ZenomApp extends StatelessWidget {
  const ZenomApp({super.key, this.controller, this.configurationError});

  final ZenomController? controller;
  final String? configurationError;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'CaseSaathi',
      debugShowCheckedModeBanner: false,
      theme: ZenomTheme.light(),
      home: controller == null
          ? ConfigurationUnavailableScreen(error: configurationError)
          : AuthGate(controller: controller!),
    );
  }
}

class ConfigurationUnavailableScreen extends StatelessWidget {
  const ConfigurationUnavailableScreen({super.key, this.error});

  final String? error;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 560),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  const ZenomLogo(),
                  const SizedBox(height: 48),
                  const Eyebrow('CONFIGURATION REQUIRED'),
                  Text('Supabase is not configured.',
                      style: Theme.of(context)
                          .textTheme
                          .headlineMedium
                          ?.copyWith(
                              fontWeight: FontWeight.w600,
                              letterSpacing: -0.7)),
                  const SizedBox(height: 10),
                  const Text(
                      'Add the public Supabase URL and anon key at runtime before using protected case operations. No local mock records are created in this state.',
                      style: TextStyle(
                          color: ZenomColors.muted,
                          fontSize: 13,
                          height: 1.65)),
                  const SizedBox(height: 20),
                  ZenomPanel(
                    eyebrow: 'PUBLIC VALUES ONLY',
                    title: 'Start the app with --dart-define',
                    child: const SelectableText(
                      'flutter run --dart-define=SUPABASE_URL=https://YOUR_PROJECT.supabase.co --dart-define=SUPABASE_ANON_KEY=YOUR_PUBLIC_ANON_KEY',
                      style: TextStyle(
                          color: ZenomColors.inkSecondary,
                          fontSize: 12,
                          height: 1.6,
                          fontFamily: 'monospace'),
                    ),
                  ),
                  if (error != null && error!.isNotEmpty) ...<Widget>[
                    const SizedBox(height: 14),
                    ZenomNotice(
                        message:
                            'Supabase initialization was unavailable: $error',
                        type: NoticeType.error),
                  ],
                  const SizedBox(height: 12),
                  const Text(
                      'See mobile/README.md for the magic-link redirect setup and the exact backend functions used by this client.',
                      style: TextStyle(
                          color: ZenomColors.mutedLight,
                          fontSize: 10,
                          height: 1.55)),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
