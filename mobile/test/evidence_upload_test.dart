import 'dart:async';
import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:zenom_mobile/models.dart';
import 'package:zenom_mobile/notification_models.dart';
import 'package:zenom_mobile/repository.dart';
import 'package:zenom_mobile/screens/app_shell.dart';
import 'package:zenom_mobile/screens/auth_gate.dart';
import 'package:zenom_mobile/screens/evidence_vault_screen.dart';
import 'package:zenom_mobile/session_controller.dart';
import 'package:zenom_mobile/widgets.dart';

class _FakeRepository extends ZenomRepository {
  _FakeRepository()
      : super(
          client: SupabaseClient('http://localhost:54321', 'test-anon-key',
              authOptions: const AuthClientOptions(autoRefreshToken: false)),
          supabaseUrl: 'http://localhost:54321',
          anonKey: 'test-anon-key',
        );

  String token = '';
  int lockCalls = 0;

  final List<String> uploadCases = <String>[];
  final List<String?> uploadIncidents = <String?>[];
  final List<bool> uploadConsents = <bool>[];
  final List<String> uploadTokens = <String>[];
  Completer<EvidenceUploadResult>? pendingUpload;
  Object? uploadError;
  EvidenceUploadResult uploadResult =
      const EvidenceUploadResult(status: 'uploaded', message: 'Stored.');
  int workspaceLoads = 0;

  @override
  void setAppUnlockToken(String value) {
    token = value;
    super.setAppUnlockToken(value);
  }

  @override
  void clearAppUnlockToken() {
    token = '';
    super.clearAppUnlockToken();
  }

  @override
  Future<void> lockApp() async {
    lockCalls++;
    clearAppUnlockToken();
  }

  @override
  Future<EvidenceUploadResult> uploadEvidence({
    required String caseId,
    String? incidentId,
    required String filename,
    required List<int> bytes,
    required bool externalProcessingConsent,
  }) {
    uploadCases.add(caseId);
    uploadIncidents.add(incidentId);
    uploadConsents.add(externalProcessingConsent);
    uploadTokens.add(token);
    final error = uploadError;
    if (error != null) throw error;
    final pending = pendingUpload;
    if (pending != null) return pending.future;
    return Future<EvidenceUploadResult>.value(uploadResult);
  }

  @override
  Future<WorkspaceData> loadWorkspace({String? caseId}) async {
    workspaceLoads++;
    return _workspace();
  }

  @override
  Future<SecurityStatus> getSecurityStatus() async => _securityStatus();

  @override
  Future<StorageStatus> getStorageStatus() async =>
      StorageStatus.fromJson(<String, dynamic>{});

  @override
  Future<NotificationPage> listNotifications({
    int limit = 20,
    NotificationCursor? cursor,
  }) async =>
      const NotificationPage(
          notifications: <NotificationRecord>[], unreadCount: 0);

  @override
  Future<NotificationPreferencesState> getNotificationPreferences() async =>
      NotificationPreferencesState.fromJson(<String, dynamic>{});
}

SecurityStatus _securityStatus() => SecurityStatus.fromJson(<String, dynamic>{
      'pinConfigured': true,
      'setupComplete': true,
      'trustedContactCount': 0,
      'contacts': <dynamic>[],
    });

WorkspaceData _workspace() => WorkspaceData.fromJson(<String, dynamic>{
      'cases': <dynamic>[
        <String, dynamic>{
          'id': 'case-1',
          'owner_id': 'user-1',
          'title': 'Harassment record',
        },
      ],
      'incidents': <dynamic>[],
      'timeline': <dynamic>[],
      'evidence': <dynamic>[],
    });

Session _session(String accessToken) => Session(
      accessToken: accessToken,
      tokenType: 'bearer',
      user: const User(
        id: 'user-1',
        appMetadata: <String, dynamic>{},
        userMetadata: <String, dynamic>{},
        aud: 'authenticated',
        createdAt: '2026-01-01T00:00:00Z',
      ),
    );

class _FakeFilePicker extends FilePicker {
  FilePickerResult? result;
  int calls = 0;

  @override
  Future<FilePickerResult?> pickFiles({
    String? dialogTitle,
    String? initialDirectory,
    FileType type = FileType.any,
    List<String>? allowedExtensions,
    Function(FilePickerStatus)? onFileLoading,
    bool allowCompression = true,
    int compressionQuality = 30,
    bool allowMultiple = false,
    bool withData = false,
    bool withReadStream = false,
    bool lockParentWindow = false,
    bool readSequential = false,
  }) async {
    calls++;
    return result;
  }
}

({ZenomController controller, _FakeRepository repository})
    _unlockedController() {
  final repository = _FakeRepository();
  final controller = ZenomController(
    repository: repository,
    configured: true,
  )
    ..debugSession = _session('access-token-a')
    ..sessionLoading = false
    ..securityStatus = _securityStatus()
    ..unlocked = true
    ..workspace = _workspace()
    ..selectedCaseId = 'case-1';
  repository.setAppUnlockToken('unlock-token');
  return (controller: controller, repository: repository);
}

void main() {
  setUp(() => SharedPreferences.setMockInitialValues(<String, Object>{}));

  group('auth state transitions', () {
    test('a token refresh keeps the unlocked workspace and unlock token',
        () async {
      final (:controller, :repository) = _unlockedController();
      controller.setNotice('Uploading…', NoticeType.info);

      controller.debugHandleAuthState(AuthState(
          AuthChangeEvent.tokenRefreshed, _session('access-token-b')));

      expect(controller.session!.accessToken, 'access-token-b');
      expect(controller.unlocked, isTrue);
      expect(repository.token, 'unlock-token');
      expect(controller.selectedCaseId, 'case-1');
      expect(controller.workspace.cases.single.id, 'case-1');
      expect(controller.notice?.message, 'Uploading…');
    });

    test('a new sign-in still resets the workspace and unlock state',
        () async {
      final (:controller, :repository) = _unlockedController();

      controller.debugHandleAuthState(
          AuthState(AuthChangeEvent.signedIn, _session('access-token-b')));
      await Future<void>.delayed(Duration.zero);

      expect(controller.unlocked, isFalse);
      expect(repository.token, isEmpty);
      expect(controller.selectedCaseId, isEmpty);
      expect(controller.workspace.cases, isEmpty);
    });

    test('a signed-out event clears the workspace and lock state', () async {
      final (:controller, :repository) = _unlockedController();

      controller.debugHandleAuthState(
          const AuthState(AuthChangeEvent.signedOut, null));
      await Future<void>.delayed(Duration.zero);

      expect(controller.session, isNull);
      expect(controller.unlocked, isFalse);
      expect(controller.workspace.cases, isEmpty);
      expect(repository.lockCalls, 1);
    });
  });

  group('upload evidence', () {
    test('a successful upload reports success and reloads the workspace',
        () async {
      final (:controller, :repository) = _unlockedController();

      final ok = await controller.uploadEvidence(
          filename: 'note.pdf',
          bytes: Uint8List.fromList(<int>[1, 2, 3]),
          incidentId: null,
          externalProcessingConsent: false);

      expect(ok, isTrue);
      expect(repository.uploadCases, <String>['case-1']);
      expect(repository.uploadTokens, <String>['unlock-token']);
      expect(controller.notice?.type, NoticeType.success);
      expect(controller.workspace.cases.single.id, 'case-1');
      expect(controller.selectedCaseId, 'case-1');
      expect(controller.busy, isFalse);
      expect(controller.unlocked, isTrue);
    });

    test('an incident association and consent flag reach the request',
        () async {
      final (:controller, :repository) = _unlockedController();

      await controller.uploadEvidence(
          filename: 'note.pdf',
          bytes: Uint8List.fromList(<int>[1]),
          incidentId: 'incident-7',
          externalProcessingConsent: true);

      expect(repository.uploadIncidents, <String?>['incident-7']);
      expect(repository.uploadConsents, <bool>[true]);
    });

    test('an unauthorized response is shown without locking the workspace',
        () async {
      final (:controller, :repository) = _unlockedController();
      repository.uploadError =
          const ZenomRepositoryException('Authentication is required.');

      final ok = await controller.uploadEvidence(
          filename: 'note.pdf',
          bytes: Uint8List.fromList(<int>[1]),
          incidentId: null,
          externalProcessingConsent: false);

      expect(ok, isFalse);
      expect(controller.unlocked, isTrue);
      expect(repository.lockCalls, 0);
      expect(repository.token, 'unlock-token');
      expect(controller.notice?.type, NoticeType.error);
      expect(controller.notice?.message, contains('Authentication is required'));
      expect(controller.busy, isFalse);
    });

    test('an edge function server error is shown without locking', () async {
      final (:controller, :repository) = _unlockedController();
      repository.uploadError = const ZenomRepositoryException(
          'The provider rejected the original; nothing was stored.');

      final ok = await controller.uploadEvidence(
          filename: 'note.pdf',
          bytes: Uint8List.fromList(<int>[1]),
          incidentId: null,
          externalProcessingConsent: false);

      expect(ok, isFalse);
      expect(controller.unlocked, isTrue);
      expect(repository.lockCalls, 0);
      expect(controller.notice?.message, contains('nothing was stored'));
    });

    test('a network failure is shown without locking or clearing the case',
        () async {
      final (:controller, :repository) = _unlockedController();
      repository.uploadError =
          const ZenomRepositoryException('Client is offline.');

      final ok = await controller.uploadEvidence(
          filename: 'note.pdf',
          bytes: Uint8List.fromList(<int>[1]),
          incidentId: null,
          externalProcessingConsent: false);

      expect(ok, isFalse);
      expect(controller.unlocked, isTrue);
      expect(repository.lockCalls, 0);
      expect(controller.selectedCaseId, 'case-1');
      expect(controller.notice?.type, NoticeType.error);
    });

    test('an app-unlock-required response still locks the workspace',
        () async {
      final (:controller, :repository) = _unlockedController();
      repository.uploadError = const ZenomRepositoryException(
          'App lock verification is required.');

      final ok = await controller.uploadEvidence(
          filename: 'note.pdf',
          bytes: Uint8List.fromList(<int>[1]),
          incidentId: null,
          externalProcessingConsent: false);

      expect(ok, isFalse);
      expect(controller.unlocked, isFalse);
      expect(repository.lockCalls, 1);
      expect(repository.token, isEmpty);
      expect(controller.notice?.message, contains('locked'));
    });

    test('a duplicate upload is rejected while one is in flight', () async {
      final (:controller, :repository) = _unlockedController();
      repository.pendingUpload = Completer<EvidenceUploadResult>();

      final first = controller.uploadEvidence(
          filename: 'note.pdf',
          bytes: Uint8List.fromList(<int>[1]),
          incidentId: null,
          externalProcessingConsent: false);
      final second = await controller.uploadEvidence(
          filename: 'other.pdf',
          bytes: Uint8List.fromList(<int>[2]),
          incidentId: null,
          externalProcessingConsent: false);
      expect(second, isFalse);

      repository.pendingUpload!
          .complete(const EvidenceUploadResult(status: 'uploaded'));
      expect(await first, isTrue);
      expect(repository.uploadCases, <String>['case-1']);
      expect(controller.busy, isFalse);
    });

    test('a successful upload is visible in the refreshed workspace',
        () async {
      final (:controller, :repository) = _unlockedController();
      repository.workspaceLoads = 0;

      await controller.uploadEvidence(
          filename: 'note.pdf',
          bytes: Uint8List.fromList(<int>[1]),
          incidentId: null,
          externalProcessingConsent: false);

      expect(repository.workspaceLoads, 1,
          reason: 'uploadEvidence refreshes the workspace so the new record '
              'is visible without leaving the screen');
    });
  });

  group('evidence vault screen', () {
    Widget host(ZenomController controller) => MaterialApp(
          home: AppShellScope(
            navigate: (_) {},
            child: Scaffold(
                body: EvidenceVaultScreen(controller: controller)),
          ),
        );

    testWidgets('a cancelled file picker leaves the form unchanged',
        (WidgetTester tester) async {
      final (:controller, :repository) = _unlockedController();
      final picker = _FakeFilePicker();
      FilePicker.platform = picker;

      await tester.pumpWidget(host(controller));
      await tester.dragUntilVisible(find.text('Choose evidence file'),
          find.byType(ListView), const Offset(0, -200));
      await tester.ensureVisible(find.text('Choose evidence file'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Choose evidence file'));
      await tester.pumpAndSettle();

      expect(picker.calls, 1);
      expect(controller.notice, isNull);
      expect(find.byIcon(Icons.insert_drive_file_outlined), findsNothing);
      expect(repository.uploadCases, isEmpty);
    });

    testWidgets('a picked file survives a token refresh while unlocked',
        (WidgetTester tester) async {
      final (:controller, :repository) = _unlockedController();
      final picker = _FakeFilePicker();
      picker.result = FilePickerResult(<PlatformFile>[
        PlatformFile(
            name: 'note.pdf',
            size: 4,
            bytes: Uint8List.fromList(<int>[1, 2, 3, 4])),
      ]);
      FilePicker.platform = picker;

      await tester.pumpWidget(host(controller));
      await tester.dragUntilVisible(find.text('Choose evidence file'),
          find.byType(ListView), const Offset(0, -200));
      await tester.ensureVisible(find.text('Choose evidence file'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Choose evidence file'));
      await tester.pumpAndSettle();
      expect(find.textContaining('note.pdf'), findsOneWidget);

      controller.debugHandleAuthState(AuthState(
          AuthChangeEvent.tokenRefreshed, _session('access-token-b')));
      await tester.pump();

      expect(find.textContaining('note.pdf'), findsOneWidget,
          reason: 'the selected file must survive a routine token refresh');
      expect(controller.unlocked, isTrue);
      expect(repository.token, 'unlock-token');
    });

    testWidgets('a failed upload keeps the file selected and shows an error',
        (WidgetTester tester) async {
      final (:controller, :repository) = _unlockedController();
      final picker = _FakeFilePicker();
      picker.result = FilePickerResult(<PlatformFile>[
        PlatformFile(
            name: 'note.pdf',
            size: 4,
            bytes: Uint8List.fromList(<int>[1, 2, 3, 4])),
      ]);
      FilePicker.platform = picker;
      repository.uploadError =
          const ZenomRepositoryException('Authentication is required.');

      await tester.pumpWidget(host(controller));
      await tester.dragUntilVisible(find.text('Choose evidence file'),
          find.byType(ListView), const Offset(0, -200));
      await tester.ensureVisible(find.text('Choose evidence file'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Choose evidence file'));
      await tester.pumpAndSettle();

      await tester.dragUntilVisible(find.text('Upload and verify original'),
          find.byType(ListView), const Offset(0, -200));
      await tester.ensureVisible(find.text('Upload and verify original'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Upload and verify original'));
      await tester.pumpAndSettle();

      expect(repository.uploadCases, <String>['case-1']);
      expect(controller.notice?.type, NoticeType.error);
      expect(controller.unlocked, isTrue,
          reason: 'an ordinary upload failure must not lock the workspace');
      expect(find.textContaining('note.pdf'), findsOneWidget,
          reason: 'the selected file stays so the upload can be retried');
    });

    testWidgets('a successful upload clears the selected file',
        (WidgetTester tester) async {
      final (:controller, :repository) = _unlockedController();
      final picker = _FakeFilePicker();
      picker.result = FilePickerResult(<PlatformFile>[
        PlatformFile(
            name: 'note.pdf',
            size: 4,
            bytes: Uint8List.fromList(<int>[1, 2, 3, 4])),
      ]);
      FilePicker.platform = picker;

      await tester.pumpWidget(host(controller));
      await tester.dragUntilVisible(find.text('Choose evidence file'),
          find.byType(ListView), const Offset(0, -200));
      await tester.ensureVisible(find.text('Choose evidence file'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Choose evidence file'));
      await tester.pumpAndSettle();

      await tester.dragUntilVisible(find.text('Upload and verify original'),
          find.byType(ListView), const Offset(0, -200));
      await tester.ensureVisible(find.text('Upload and verify original'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Upload and verify original'));
      await tester.pumpAndSettle();

      expect(repository.uploadCases, <String>['case-1']);
      expect(controller.notice?.type, NoticeType.success);
      expect(find.byIcon(Icons.insert_drive_file_outlined), findsNothing);
      expect(controller.busy, isFalse);
    });
  });

  group('app lifecycle obscuring', () {
    int shellSectionIndex(WidgetTester tester) => tester
        .widgetList<IndexedStack>(find.byType(IndexedStack))
        .firstWhere(
            (stack) => stack.children.length == AppSection.values.length)
        .index!;

    testWidgets('the workspace shell survives an obscure and resume cycle',
        (WidgetTester tester) async {
      final session = _unlockedController();
      await tester.pumpWidget(
          MaterialApp(home: AuthGate(controller: session.controller)));
      await tester.pump(const Duration(milliseconds: 400));

      await tester.tap(find.text('Evidence'));
      await tester.pump(const Duration(milliseconds: 400));
      final evidenceIndex = AppSection.values.indexOf(AppSection.evidence);
      expect(shellSectionIndex(tester), evidenceIndex);
      final shellState = tester.state<State>(find.byType(AppShell));
      final vaultState = tester.state<State>(find.byType(EvidenceVaultScreen));

      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      await tester.pump();
      expect(find.byType(PrivacyCover), findsOneWidget,
          reason: 'leaving the app still covers the workspace');

      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pump();

      expect(find.byType(PrivacyCover), findsNothing);
      expect(identical(tester.state<State>(find.byType(AppShell)), shellState),
          isTrue,
          reason: 'the shell must keep its state so returning from a system '
              'picker does not reset navigation');
      expect(
          identical(
              tester.state<State>(find.byType(EvidenceVaultScreen)),
              vaultState),
          isTrue,
          reason: 'the vault must keep its state so a picked file survives');
      expect(shellSectionIndex(tester), evidenceIndex,
          reason: 'the user stays on the section they were using');
    });
  });
}
