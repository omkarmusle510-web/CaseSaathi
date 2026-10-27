import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:zenom_mobile/emergency_location.dart';
import 'package:zenom_mobile/models.dart';
import 'package:zenom_mobile/repository.dart';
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

  SecurityStatus status = _status();
  final List<bool> consentWrites = <bool>[];
  Object? consentError;

  @override
  Future<void> lockApp() async => clearAppUnlockToken();

  @override
  Future<PinVerificationResult> verifyAppPin(String pin) async =>
      const PinVerificationResult(
          status: 'success', appUnlockToken: 'unlock-token');

  @override
  Future<SecurityStatus> getSecurityStatus() async => status;

  @override
  Future<SecurityStatus> setLocationConsent(bool enabled) async {
    consentWrites.add(enabled);
    final error = consentError;
    if (error != null) throw error;
    status = _status(locationConsent: enabled);
    return status;
  }

  @override
  Future<WorkspaceData> loadWorkspace({String? caseId}) async =>
      const WorkspaceData.empty();

  @override
  Future<StorageStatus> getStorageStatus() async =>
      StorageStatus.fromJson(<String, dynamic>{});
}

class _FakePermissionGateway implements LocationPermissionGateway {
  _FakePermissionGateway(this.initial, {LocationPermissionOutcome? afterRequest})
      : afterRequest = afterRequest ?? initial;

  LocationPermissionOutcome initial;
  LocationPermissionOutcome afterRequest;
  int currentCalls = 0;
  int requestCalls = 0;

  @override
  Future<LocationPermissionOutcome> current() async {
    currentCalls++;
    return initial;
  }

  @override
  Future<LocationPermissionOutcome> request() async {
    requestCalls++;
    initial = afterRequest;
    return afterRequest;
  }
}

SecurityStatus _status(
        {bool locationConsent = false,
        bool setupComplete = true,
        bool recipientOnly = false}) =>
    SecurityStatus.fromJson(<String, dynamic>{
      'pinConfigured': true,
      'setupComplete': setupComplete,
      'recipientOnly': recipientOnly,
      'locationConsent': locationConsent,
      'trustedContactCount': 0,
      'contacts': <dynamic>[],
    });

Session _session() => Session(
      accessToken: 'test-access-token',
      tokenType: 'bearer',
      user: const User(
        id: 'user-1',
        appMetadata: <String, dynamic>{},
        userMetadata: <String, dynamic>{},
        aud: 'authenticated',
        createdAt: '2026-01-01T00:00:00Z',
      ),
    );

({ZenomController controller, _FakeRepository repository}) _lockedController(
    _FakePermissionGateway gateway,
    {bool locationConsent = false,
    bool recipientOnly = false}) {
  final repository = _FakeRepository()
    ..status = _status(
        locationConsent: locationConsent, recipientOnly: recipientOnly);
  final controller = ZenomController(
    repository: repository,
    configured: true,
    locationPermissions: gateway,
  )
    ..debugSession = _session()
    ..sessionLoading = false
    ..securityStatus = repository.status;
  return (controller: controller, repository: repository);
}

void main() {
  setUp(() => SharedPreferences.setMockInitialValues(<String, Object>{}));

  test('signing in asks for the device location permission', () async {
    final gateway = _FakePermissionGateway(LocationPermissionOutcome.denied,
        afterRequest: LocationPermissionOutcome.granted);
    final (:controller, :repository) =
        _lockedController(gateway, locationConsent: true);

    expect(await controller.unlockWithPin('123456'), isTrue);
    await pumpEventQueue();

    expect(gateway.requestCalls, 1,
        reason: 'the device prompt must appear even when the website already '
            'enabled account-level consent');
    expect(repository.consentWrites, isEmpty,
        reason: 'consent is already on, so nothing needs saving');
    expect(controller.unlocked, isTrue);
  });

  test('granting permission turns on account consent that was still off',
      () async {
    final gateway = _FakePermissionGateway(LocationPermissionOutcome.denied,
        afterRequest: LocationPermissionOutcome.granted);
    final (:controller, :repository) = _lockedController(gateway);

    await controller.unlockWithPin('123456');
    await pumpEventQueue();

    expect(repository.consentWrites, <bool>[true]);
    expect(controller.securityStatus?.locationConsent, isTrue);
    expect(controller.notice?.type, NoticeType.success);
  });

  test('declining permission warns but keeps the user signed in', () async {
    final gateway = _FakePermissionGateway(LocationPermissionOutcome.denied);
    final (:controller, :repository) =
        _lockedController(gateway, locationConsent: true);

    expect(await controller.unlockWithPin('123456'), isTrue);
    await pumpEventQueue();

    expect(gateway.requestCalls, 1);
    expect(controller.unlocked, isTrue,
        reason: 'the location prompt is never mandatory');
    expect(controller.notice?.type, NoticeType.warning);
    expect(controller.notice?.message, contains('not granted'));
    expect(repository.consentWrites, isEmpty,
        reason: 'a decline must never switch the account consent flag off');
    expect(controller.securityStatus?.locationConsent, isTrue);
  });

  test('a blocked permission warns about device settings without prompting',
      () async {
    final gateway = _FakePermissionGateway(LocationPermissionOutcome.blocked);
    final (:controller, :repository) = _lockedController(gateway);

    await controller.unlockWithPin('123456');
    await pumpEventQueue();

    expect(gateway.requestCalls, 0);
    expect(controller.notice?.type, NoticeType.warning);
    expect(controller.notice?.message, contains('device settings'));
    expect(repository.consentWrites, isEmpty);
  });

  test('an already granted permission is silent and leaves consent alone',
      () async {
    final gateway = _FakePermissionGateway(LocationPermissionOutcome.granted);
    final (:controller, :repository) = _lockedController(gateway);

    await controller.unlockWithPin('123456');
    await pumpEventQueue();

    expect(gateway.requestCalls, 0);
    expect(controller.notice, isNull);
    expect(repository.consentWrites, isEmpty,
        reason: 'a deliberate consent opt-out is not reversed silently');
  });

  test('a recipient-only account is never prompted', () async {
    final gateway = _FakePermissionGateway(LocationPermissionOutcome.denied);
    final (:controller, repository: _) =
        _lockedController(gateway, recipientOnly: true);

    await controller.unlockWithPin('123456');
    await pumpEventQueue();

    expect(gateway.currentCalls, 0);
    expect(gateway.requestCalls, 0);
    expect(controller.notice, isNull);
  });

  test('the prompt is not repeated on a later unlock in the same session',
      () async {
    final gateway = _FakePermissionGateway(LocationPermissionOutcome.denied);
    final (:controller, repository: _) =
        _lockedController(gateway, locationConsent: true);

    await controller.unlockWithPin('123456');
    await pumpEventQueue();
    controller.lock();
    await controller.unlockWithPin('123456');
    await pumpEventQueue();

    expect(gateway.requestCalls, 1);
  });
}
