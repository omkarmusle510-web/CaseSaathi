import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:zenom_mobile/complaint_draft_store.dart';
import 'package:zenom_mobile/models.dart';
import 'package:zenom_mobile/repository.dart';
import 'package:zenom_mobile/session_controller.dart';

class _FakeRepository extends ZenomRepository {
  _FakeRepository()
      : super(
          client: SupabaseClient('http://localhost:54321', 'test-anon-key'),
          supabaseUrl: 'http://localhost:54321',
          anonKey: 'test-anon-key',
        );

  String token = '';
  final List<String> triggerKeys = <String>[];
  final List<String> tokensAtTrigger = <String>[];
  Completer<EmergencyTriggerResult>? pendingTrigger;
  int lockCalls = 0;
  PinVerificationResult redeemResult =
      const PinVerificationResult(status: 'invalid');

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
  Future<EmergencyTriggerResult> triggerEmergency(String idempotencyKey) {
    triggerKeys.add(idempotencyKey);
    tokensAtTrigger.add(token);
    pendingTrigger = Completer<EmergencyTriggerResult>();
    return pendingTrigger!.future;
  }

  @override
  Future<JsonMap> updateEmergencyLocation(
          {required String eventId,
          required String status,
          double? latitude,
          double? longitude,
          double? accuracyMeters,
          DateTime? capturedAt,
          bool stale = false}) async =>
      <String, dynamic>{};

  @override
  Future<PinVerificationResult> redeemEmergencyRecoveryCode(
          String code) async =>
      redeemResult;

  @override
  Future<WorkspaceData> loadWorkspace({String? caseId}) async =>
      const WorkspaceData.empty();

  @override
  Future<SecurityStatus> getSecurityStatus() async => _status();

  @override
  Future<StorageStatus> getStorageStatus() async =>
      throw const ZenomRepositoryException('Storage unavailable in tests.');

  final List<String> requestResponses = <String>[];

  @override
  Future<JsonMap> respondToTrustedRequest(String contactId,
      {required bool accept}) async {
    requestResponses.add('${accept ? 'accept' : 'decline'}:$contactId');
    return <String, dynamic>{
      'status': accept ? 'accepted' : 'declined',
      'message': accept ? 'Request accepted.' : 'Request declined.',
      'pinConfigured': true,
      'setupComplete': true,
      'contacts': <dynamic>[],
      'incomingRequests': <dynamic>[
        if (accept)
          <String, dynamic>{
            'id': contactId,
            'name': 'Asha',
            'status': 'accepted',
            'recipientLinked': true,
          },
      ],
    };
  }
}

SecurityStatus _status() => SecurityStatus.fromJson(<String, dynamic>{
      'pinConfigured': true,
      'setupComplete': true,
      'locationConsent': false,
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

({ZenomController controller, _FakeRepository repository})
    _unlockedController() {
  final repository = _FakeRepository();
  final controller = ZenomController(
    repository: repository,
    configured: true,
    draftStore: ComplaintDraftStore(),
  )
    ..debugSession = _session()
    ..securityStatus = _status()
    ..unlocked = true;
  repository.setAppUnlockToken('unlock-token');
  return (controller: controller, repository: repository);
}

void main() {
  setUp(() => SharedPreferences.setMockInitialValues(<String, Object>{}));

  test(
      'emergency locks locally before the backend responds and keeps the token for the request',
      () async {
    final (:controller, :repository) = _unlockedController();

    final running = controller.triggerManualEmergency();

    expect(controller.unlocked, isFalse);
    expect(controller.emergencyInFlight, isTrue);
    expect(repository.tokensAtTrigger, <String>['unlock-token']);
    expect(controller.emergencyRecovery?.status, 'requesting');

    repository.pendingTrigger!.complete(const EmergencyTriggerResult(
        eventId: 'event-1',
        alertStatus: 'no_eligible_contacts',
        notifiedRecipientCount: 0));
    await running;

    expect(controller.emergencyInFlight, isFalse);
    expect(repository.lockCalls, 1);
    expect(repository.token, isEmpty);
    expect(controller.notice!.message, contains('no alert was created'));
    expect(controller.notice!.message,
        contains('Emergency services were not contacted'));
  });

  test(
      'emergency stays locked locally and reports truthfully when the backend fails',
      () async {
    final (:controller, :repository) = _unlockedController();

    final running = controller.triggerManualEmergency();
    repository.pendingTrigger!
        .completeError(const ZenomRepositoryException('Network unavailable.'));
    await running;

    expect(controller.unlocked, isFalse);
    expect(controller.emergencyRecovery?.status, 'event_unconfirmed');
    expect(controller.emergencyRecovery?.message,
        contains('No Trusted Circle alert was created'));
    expect(repository.lockCalls, 1);
    expect(repository.token, isEmpty);
  });

  test('repeated emergency taps while in flight send exactly one request',
      () async {
    final (:controller, :repository) = _unlockedController();

    final first = controller.triggerManualEmergency();
    await controller.triggerManualEmergency();
    await controller.triggerManualEmergency();
    expect(repository.triggerKeys, hasLength(1));

    repository.pendingTrigger!.complete(const EmergencyTriggerResult(
        eventId: 'event-1',
        alertStatus: 'in_app_recorded',
        notifiedRecipientCount: 2));
    await first;
    expect(controller.notice!.message,
        contains('2 linked Trusted Circle accounts'));
    expect(controller.notice!.message,
        contains('cannot confirm they have been seen'));
  });

  test('an invalid recovery code keeps the app locked with a specific message',
      () async {
    final (:controller, :repository) = _unlockedController();
    controller.lock();
    controller.emergencyRecovery =
        const RecoveryStatus(status: 'code_sent', message: 'A code was sent.');
    repository.redeemResult =
        const PinVerificationResult(status: 'too_many_attempts');

    final ok = await controller.redeemRecoveryCode('12345678');

    expect(ok, isFalse);
    expect(controller.unlocked, isFalse);
    expect(controller.emergencyRecovery?.status, 'too_many_attempts');
    expect(controller.emergencyRecovery?.message,
        contains('Too many recovery attempts'));
  });

  test('a malformed recovery code is rejected without a request', () async {
    final (:controller, :repository) = _unlockedController();
    controller.lock();

    expect(await controller.redeemRecoveryCode('1234'), isFalse);
    expect(controller.securityError, 'Enter the eight-digit recovery code.');
  });

  test('a valid recovery code unlocks and clears the recovery state', () async {
    final (:controller, :repository) = _unlockedController();
    controller.lock();
    controller.emergencyRecovery =
        const RecoveryStatus(status: 'code_sent', message: 'A code was sent.');
    repository.redeemResult = const PinVerificationResult(
        status: 'success', appUnlockToken: 'recovered-token');

    expect(await controller.redeemRecoveryCode('12345678'), isTrue);
    expect(controller.unlocked, isTrue);
    expect(controller.emergencyRecovery, isNull);
    expect(repository.token, 'recovered-token');
  });

  test('accepting and declining a Trusted Circle request refreshes status',
      () async {
    final (:controller, :repository) = _unlockedController();

    await controller.respondToTrustedRequest('contact-1', accept: true);
    expect(repository.requestResponses, <String>['accept:contact-1']);
    expect(controller.securityStatus!.incomingRequests.single.recipientLinked,
        isTrue);
    expect(controller.notice!.message, 'Request accepted.');
    expect(controller.securityBusy, isFalse);

    await controller.respondToTrustedRequest('contact-1', accept: false);
    expect(controller.securityStatus!.incomingRequests, isEmpty);
    expect(controller.securityStatus!.setupComplete, isTrue);
    expect(controller.notice!.message, 'Request declined.');
  });
}
