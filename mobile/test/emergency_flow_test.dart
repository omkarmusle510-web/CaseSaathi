import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:zenom_mobile/complaint_draft_store.dart';
import 'package:zenom_mobile/emergency_location.dart';
import 'package:zenom_mobile/models.dart';
import 'package:zenom_mobile/repository.dart';
import 'package:zenom_mobile/screens/emergency_location_widgets.dart';
import 'package:zenom_mobile/session_controller.dart';

class _FakeRepository extends ZenomRepository {
  _FakeRepository()
      : super(
          client: SupabaseClient('http://localhost:54321', 'test-anon-key',
              authOptions: const AuthClientOptions(autoRefreshToken: false)),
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

  final List<JsonMap> locationUpdates = <JsonMap>[];
  Object? locationUpdateError;

  @override
  Future<JsonMap> updateEmergencyLocation(
      {required String eventId,
      required String status,
      double? latitude,
      double? longitude,
      double? accuracyMeters,
      DateTime? capturedAt,
      bool stale = false}) async {
    locationUpdates.add(<String, dynamic>{
      'eventId': eventId,
      'status': status,
      'latitude': latitude,
      'longitude': longitude,
      'stale': stale,
    });
    final error = locationUpdateError;
    if (error != null) throw error;
    return <String, dynamic>{'status': status};
  }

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

class _FakeLocator implements EmergencyLocator {
  _FakeLocator(this.result);

  LocationLookup result;
  int calls = 0;

  @override
  Future<LocationLookup> locate() async {
    calls++;
    return result;
  }
}

SecurityStatus _status({bool locationConsent = false}) =>
    SecurityStatus.fromJson(<String, dynamic>{
      'pinConfigured': true,
      'setupComplete': true,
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

({ZenomController controller, _FakeRepository repository}) _unlockedController(
    {bool locationConsent = false, EmergencyLocator? locator}) {
  final repository = _FakeRepository();
  final controller = ZenomController(
    repository: repository,
    configured: true,
    draftStore: ComplaintDraftStore(),
    locator: locator ??
        _FakeLocator(const LocationLookup.failed(LocationFailure.error)),
  )
    ..debugSession = _session()
    ..securityStatus = _status(locationConsent: locationConsent)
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

  group('emergency location', () {
    final freshFix = LocationFix(
        latitude: 18.520430,
        longitude: 73.856743,
        accuracyMeters: 12,
        capturedAt: DateTime.now().toUtc());

    Future<void> trigger(ZenomController controller, _FakeRepository repository,
        {int recipients = 1, Future<LocationLookup>? preview}) async {
      final running =
          controller.triggerManualEmergency(locationPreview: preview);
      repository.pendingTrigger!.complete(EmergencyTriggerResult(
          eventId: 'event-1',
          alertStatus: 'in_app_recorded',
          notifiedRecipientCount: recipients));
      await running;
      for (var i = 0;
          i < 20 &&
              controller.emergencyLocation?.state ==
                  EmergencyLocationState.locating;
          i++) {
        await Future<void>.delayed(Duration.zero);
      }
    }

    test('a server-confirmed fix is attached with its Google Maps link',
        () async {
      final locator = _FakeLocator(LocationLookup.found(freshFix));
      final (:controller, :repository) =
          _unlockedController(locationConsent: true, locator: locator);

      await trigger(controller, repository, recipients: 2);

      expect(repository.locationUpdates.single['status'], 'available');
      expect(repository.locationUpdates.single['latitude'], 18.520430);
      final outcome = controller.emergencyLocation!;
      expect(outcome.state, EmergencyLocationState.shared);
      expect(
          outcome.mapsUrl, 'https://www.google.com/maps?q=18.520430,73.856743');
      expect(outcome.message, contains('server confirmed'));
      expect(outcome.message, contains('cannot confirm it has been seen'));
    });

    test('the confirmation preview is reused instead of locating twice',
        () async {
      final locator = _FakeLocator(LocationLookup.found(freshFix));
      final (:controller, :repository) =
          _unlockedController(locationConsent: true, locator: locator);

      final preview = controller.previewEmergencyLocation();
      await trigger(controller, repository, preview: preview);

      expect(locator.calls, 1);
      expect(
          controller.emergencyLocation!.state, EmergencyLocationState.shared);
    });

    test('permission denial continues the emergency without coordinates',
        () async {
      final locator = _FakeLocator(
          const LocationLookup.failed(LocationFailure.permissionDenied));
      final (:controller, :repository) =
          _unlockedController(locationConsent: true, locator: locator);

      await trigger(controller, repository);

      expect(controller.emergencyRecovery?.status, isNot('event_unconfirmed'));
      expect(repository.locationUpdates.single['status'], 'permission_denied');
      expect(repository.locationUpdates.single['latitude'], isNull);
      final outcome = controller.emergencyLocation!;
      expect(outcome.state, EmergencyLocationState.unavailable);
      expect(outcome.mapsUrl, isNull);
      expect(outcome.message, contains('permission is not granted'));
      expect(outcome.message, contains('No coordinates were attached'));
    });

    test('with consent off, the device location is never requested', () async {
      final locator = _FakeLocator(LocationLookup.found(freshFix));
      final (:controller, :repository) = _unlockedController(locator: locator);

      await trigger(controller, repository);

      expect(locator.calls, 0);
      expect(repository.locationUpdates.single['status'], 'permission_denied');
      expect(controller.emergencyLocation!.state,
          EmergencyLocationState.unavailable);
    });

    test('a timeout without a recent fix records the location as unavailable',
        () async {
      final locator =
          _FakeLocator(const LocationLookup.failed(LocationFailure.timedOut));
      final (:controller, :repository) =
          _unlockedController(locationConsent: true, locator: locator);

      await trigger(controller, repository);

      expect(repository.locationUpdates.single['status'], 'unavailable');
      expect(controller.emergencyLocation!.message,
          contains('could not be found within 10 seconds'));
    });

    test('a location update error is not reported as shared', () async {
      final locator = _FakeLocator(LocationLookup.found(freshFix));
      final (:controller, :repository) =
          _unlockedController(locationConsent: true, locator: locator);
      repository.locationUpdateError =
          const ZenomRepositoryException('Network unavailable.');

      await trigger(controller, repository);

      final outcome = controller.emergencyLocation!;
      expect(outcome.state, EmergencyLocationState.notAttached);
      expect(outcome.message, contains('did not confirm'));
    });

    test('no location is shared when the emergency event is not recorded',
        () async {
      final locator = _FakeLocator(LocationLookup.found(freshFix));
      final (:controller, :repository) =
          _unlockedController(locationConsent: true, locator: locator);

      final running = controller.triggerManualEmergency();
      repository.pendingTrigger!.completeError(
          const ZenomRepositoryException('Network unavailable.'));
      await running;

      expect(repository.locationUpdates, isEmpty);
      expect(controller.emergencyLocation!.state,
          EmergencyLocationState.notAttached);
    });

    Future<void> pumpDialog(WidgetTester tester, ZenomController controller) =>
        tester.pumpWidget(MaterialApp(
            home: Scaffold(
                body: EmergencyConfirmDialog(
                    controller: controller, alertCopy: 'alert nobody'))));

    testWidgets('the confirmation dialog previews the location and Maps link',
        (tester) async {
      final (:controller, :repository) = _unlockedController(
          locationConsent: true,
          locator: _FakeLocator(LocationLookup.found(freshFix)));
      await pumpDialog(tester, controller);
      await tester.pump();

      expect(find.byKey(const Key('emergency-location-preview-found')),
          findsOneWidget);
      expect(find.text('https://www.google.com/maps?q=18.520430,73.856743'),
          findsOneWidget);
      expect(find.text('Open in Google Maps'), findsOneWidget);
      expect(find.text('Confirm Emergency'), findsOneWidget);
    });

    testWidgets(
        'the confirmation dialog explains a denied location and stays usable',
        (tester) async {
      final (:controller, :repository) = _unlockedController(
          locationConsent: true,
          locator: _FakeLocator(
              const LocationLookup.failed(LocationFailure.permissionDenied)));
      await pumpDialog(tester, controller);
      await tester.pump();

      expect(find.byKey(const Key('emergency-location-preview-failed')),
          findsOneWidget);
      expect(
          find.textContaining('continue without coordinates'), findsOneWidget);
      expect(find.text('Open in Google Maps'), findsNothing);
      final confirm = tester.widget<ElevatedButton>(
          find.widgetWithText(ElevatedButton, 'Confirm Emergency'));
      expect(confirm.onPressed, isNotNull);
    });
  });
}
