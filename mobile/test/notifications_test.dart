import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:zenom_mobile/notification_controller.dart';
import 'package:zenom_mobile/notification_models.dart';
import 'package:zenom_mobile/notification_storage.dart';
import 'package:zenom_mobile/screens/notification_screen.dart';

class _FakePushClient implements PushClient {
  _FakePushClient({this.isConfigured = true, this.initialEvent});

  final bool isConfigured;
  final PushEvent? initialEvent;
  final StreamController<PushEvent> _events =
      StreamController<PushEvent>.broadcast();
  bool enabled = false;

  void emit(PushEvent event) => _events.add(event);

  @override
  bool get configured => isConfigured;

  @override
  String get unavailableReason => isConfigured
      ? ''
       : 'Push delivery is disabled in the in-app-only implementation.';

  @override
  Stream<PushEvent> get events => _events.stream;

  @override
  Future<PushPermissionResult> currentPermission() async =>
      const PushPermissionResult(PushPermissionStatus.authorized);

  @override
  Future<void> initialize() async {
    if (initialEvent != null) emit(initialEvent!);
  }

  @override
  Future<PushPermissionResult> requestPermission() async =>
      const PushPermissionResult(PushPermissionStatus.authorized);

  @override
  Future<void> enable() async => enabled = true;

  @override
  Future<String?> getToken() async => 'test-token';

  @override
  Future<void> disable() async => enabled = false;

  @override
  Future<void> dispose() async => _events.close();
}

class _FakeNotificationApi implements NotificationApi {
  int listCalls = 0;
  int updatePreferenceCalls = 0;
  String? registeredToken;
  Completer<NotificationPage>? pendingPage;
  NotificationPreferencesState state = _preferencesState();

  @override
  Future<NotificationPage> listNotifications({
    int limit = 20,
    NotificationCursor? cursor,
  }) {
    listCalls++;
    final completer = pendingPage;
    if (completer != null) return completer.future;
    return Future<NotificationPage>.value(_page());
  }

  @override
  Future<NotificationRecord> updateNotification({
    required String notificationId,
    bool? read,
    bool? acknowledged,
  }) async {
    final item = NotificationRecord(
      id: notificationId,
      type: 'emergency',
      title: 'Zenom',
      body: 'You have a new notification.',
      createdAt: DateTime.utc(2026, 10, 21),
      readAt: read == true ? DateTime.utc(2026, 10, 21) : null,
      acknowledgedAt: acknowledged == true ? DateTime.utc(2026, 10, 21) : null,
    );
    return item;
  }

  @override
  Future<NotificationPreferencesState> getNotificationPreferences() async =>
      state;

  @override
  Future<NotificationPreferencesState> updateNotificationPreferences(
      NotificationPreferences preferences) async {
    updatePreferenceCalls++;
    state = NotificationPreferencesState(
      preferences: preferences,
      capabilities: state.capabilities,
      devices: state.devices,
    );
    return state;
  }

  @override
  Future<NotificationDevice> registerNotificationDevice({
    required String token,
    required String platform,
    required String installationId,
    required String permission,
  }) async {
    registeredToken = token;
    return const NotificationDevice(
      id: 'device-1',
      platform: 'android',
      createdAt: null,
      lastSeenAt: null,
    );
  }

  @override
  Future<void> revokeNotificationDevice(String deviceId) async {}

  @override
  Future<List<NotificationDelivery>> listNotificationDeliveries(
          String notificationId) async =>
      const <NotificationDelivery>[];

  NotificationPage _page() => NotificationPage(
        notifications: <NotificationRecord>[
          NotificationRecord(
            id: 'notification-1',
            type: 'emergency',
            title: 'Zenom',
            body: 'You have a new notification.',
            createdAt: DateTime.utc(2026, 10, 21),
          ),
        ],
        unreadCount: 1,
      );
}

NotificationPreferencesState _preferencesState() =>
    const NotificationPreferencesState(
      preferences: NotificationPreferences.defaults(),
      capabilities: NotificationCapabilities(
        whatsapp: NotificationCapability(available: true),
        push: NotificationCapability(available: true),
        email:
            NotificationCapability(available: false, reason: 'not configured'),
        sms: NotificationCapability(
            available: false, reason: 'disabled by policy'),
      ),
      devices: <NotificationDevice>[],
    );

void main() {
  test('does not fetch the private inbox while the app is locked', () async {
    final api = _FakeNotificationApi();
    final push = _FakePushClient(isConfigured: false);
    final controller = NotificationController(
      api: api,
      pushClient: push,
      installationStore: MemoryInstallationStore(),
    );

    controller.onSessionStarted();
    await controller.refreshInbox();

    expect(api.listCalls, 0);
    expect(controller.page.notifications, isEmpty);
    await controller.disposeController();
  });

  test('drops a late inbox response after lock', () async {
    final api = _FakeNotificationApi()
      ..pendingPage = Completer<NotificationPage>();
    final controller = NotificationController(
      api: api,
      pushClient: _FakePushClient(isConfigured: false),
      installationStore: MemoryInstallationStore(),
    );

    controller.onSessionStarted();
    await controller.onUnlock();
    final request = controller.refreshInbox();
    expect(api.listCalls, 1);
    controller.onLock();
    api.pendingPage!.complete(api._page());
    await request;

    expect(controller.page.notifications, isEmpty);
    expect(controller.loading, isFalse);
    await controller.disposeController();
  });

  test('queues a notification tap until after PIN unlock', () async {
    final push = _FakePushClient();
    final store = MemoryInstallationStore();
    final controller = NotificationController(
      api: _FakeNotificationApi(),
      pushClient: push,
      installationStore: store,
    );
    await controller.initialize();
    controller.onSessionStarted();
    push.emit(const PushEvent.opened('notification-opaque-id'));
    await Future<void>.delayed(Duration.zero);

    expect(controller.takePendingNotificationId(), isNull);
    await controller.onUnlock();
    expect(controller.takePendingNotificationId(), 'notification-opaque-id');
    expect(await store.getPendingNotificationId(), isNull);
    await controller.disposeController();
  });

  test('does not lose a terminated-app tap during push initialization',
      () async {
    final controller = NotificationController(
      api: _FakeNotificationApi(),
      pushClient: _FakePushClient(
          initialEvent: const PushEvent.opened('initial-notification-id')),
      installationStore: MemoryInstallationStore(),
    );
    await controller.initialize();
    await Future<void>.delayed(Duration.zero);
    controller.onSessionStarted();
    await controller.onUnlock();

    expect(controller.takePendingNotificationId(), 'initial-notification-id');
    await controller.disposeController();
  });

  test('external push remains explicitly disabled in this phase', () async {
    final push = const UnavailablePushClient(
        'Push delivery is disabled in the in-app-only implementation.');
    expect(push.configured, isFalse);
    expect((await push.requestPermission()).status,
        PushPermissionStatus.unavailable);
    expect(push.unavailableReason, contains('disabled'));
  });

  test('preference changes use the safe backend projection', () async {
    final api = _FakeNotificationApi();
    final controller = NotificationController(
      api: api,
      pushClient: _FakePushClient(isConfigured: false),
      installationStore: MemoryInstallationStore(),
    );
    controller.onSessionStarted();
    await controller.onUnlock();
    controller.preferencesState = api.state;

    final saved = await controller.setPreference('whatsapp', false);

    expect(saved, isTrue);
    expect(api.updatePreferenceCalls, 1);
    expect(controller.preferencesState!.preferences.whatsappEnabled, isFalse);
    await controller.disposeController();
  });

  test('read state updates the loaded item without exposing delivery data',
      () async {
    final controller = NotificationController(
      api: _FakeNotificationApi(),
      pushClient: _FakePushClient(isConfigured: false),
      installationStore: MemoryInstallationStore(),
    );
    controller.onSessionStarted();
    await controller.onUnlock();
    await controller.refreshInbox();
    expect(controller.page.unreadCount, 1);

    await controller.markRead('notification-1');

    expect(controller.page.notifications.single.isRead, isTrue);
    expect(controller.page.unreadCount, 0);
    await controller.disposeController();
  });

  testWidgets('locked notification view is generic', (tester) async {
    await tester.pumpWidget(const MaterialApp(home: LockedNotificationView()));

    expect(find.text('Unlock to view notifications'), findsOneWidget);
    expect(find.textContaining('case'), findsNothing);
  });
}
