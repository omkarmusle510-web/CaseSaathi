import 'dart:async';

import 'package:flutter/foundation.dart';

import 'notification_models.dart';

class NotificationController extends ChangeNotifier {
  NotificationController({
    required this.api,
    required this.pushClient,
    required this.installationStore,
  });

  final NotificationApi api;
  final PushClient pushClient;
  final InstallationStore installationStore;

  NotificationPage page = const NotificationPage(
    notifications: <NotificationRecord>[],
    unreadCount: 0,
  );
  NotificationPreferencesState? preferencesState;
  List<NotificationDelivery> deliveries = const <NotificationDelivery>[];
  PushPermissionResult? permission;
  bool loading = false;
  bool loadingPreferences = false;
  bool loadingMore = false;
  String? error;
  String? preferencesError;
  String? deliveriesError;
  String? foregroundNotice;
  String? pendingNotificationId;

  bool _authenticated = false;
  bool _unlocked = false;
  bool _initialized = false;
  int _epoch = 0;
  StreamSubscription<PushEvent>? _pushSubscription;

  bool get canOperate => _authenticated && _unlocked;
  bool get configured => pushClient.configured;
  String get setupMessage => pushClient.unavailableReason;
  bool get hasMore => page.nextCursor != null;

  Future<void> initialize() async {
    if (_initialized) return;
    _initialized = true;
    _pushSubscription = pushClient.events.listen(_handlePushEvent);
    await pushClient.initialize();
    if (configured) {
      permission = await pushClient.currentPermission();
      notifyListeners();
    }
  }

  void onSessionStarted() {
    _authenticated = true;
    _unlocked = false;
    _resetData(clearPending: false);
    notifyListeners();
  }

  void onSessionEnded() {
    _authenticated = false;
    _unlocked = false;
    _resetData(clearPending: true);
    notifyListeners();
  }

  Future<void> onUnlock() async {
    _authenticated = true;
    _unlocked = true;
    pendingNotificationId ??=
        await installationStore.getPendingNotificationId();
    notifyListeners();
  }

  void onLock() {
    _unlocked = false;
    _epoch++;
    page = const NotificationPage(
      notifications: <NotificationRecord>[],
      unreadCount: 0,
    );
    preferencesState = null;
    deliveries = const <NotificationDelivery>[];
    loading = false;
    loadingPreferences = false;
    loadingMore = false;
    error = null;
    preferencesError = null;
    deliveriesError = null;
    foregroundNotice = null;
    notifyListeners();
  }

  Future<void> revokeBeforeSessionEnd() async {
    _epoch++;
    final deviceId = await installationStore.getDeviceId();
    if (deviceId != null && deviceId.isNotEmpty && _authenticated) {
      try {
        await api.revokeNotificationDevice(deviceId);
      } catch (_) {
        // The server treats already revoked/stale devices as safe cleanup.
      }
    }
    try {
      await installationStore.clearDeviceId();
    } catch (_) {
      // Device identifiers are non-secret local state; continue revocation.
    }
    try {
      await pushClient.disable();
    } catch (_) {
      // Local cleanup still completes when the native SDK is unavailable.
    }
  }

  Future<void> clearForSignOut() async {
    _authenticated = false;
    _unlocked = false;
    _resetData(clearPending: true);
    notifyListeners();
  }

  Future<void> refreshInbox({int limit = 20}) async {
    if (!canOperate) return;
    final requestEpoch = _epoch;
    loading = true;
    error = null;
    notifyListeners();
    try {
      final result = await api.listNotifications(limit: limit);
      if (!_isCurrent(requestEpoch)) return;
      page = result;
    } catch (_) {
      if (_isCurrent(requestEpoch)) {
        error = 'Notifications could not be loaded. Try again.';
      }
    } finally {
      if (_isCurrent(requestEpoch)) {
        loading = false;
        notifyListeners();
      }
    }
  }

  Future<void> loadMore() async {
    if (!canOperate || !hasMore || loadingMore) return;
    final cursor = page.nextCursor;
    if (cursor == null) return;
    final requestEpoch = _epoch;
    loadingMore = true;
    notifyListeners();
    try {
      final result = await api.listNotifications(cursor: cursor);
      if (!_isCurrent(requestEpoch)) return;
      page = NotificationPage(
        notifications: <NotificationRecord>[
          ...page.notifications,
          ...result.notifications,
        ],
        unreadCount: result.unreadCount,
        nextCursor: result.nextCursor,
      );
    } catch (_) {
      if (_isCurrent(requestEpoch)) {
        error = 'More notifications could not be loaded.';
      }
    } finally {
      if (_isCurrent(requestEpoch)) {
        loadingMore = false;
        notifyListeners();
      }
    }
  }

  Future<void> refreshPreferences() async {
    if (!canOperate) return;
    final requestEpoch = _epoch;
    loadingPreferences = true;
    preferencesError = null;
    notifyListeners();
    try {
      final result = await api.getNotificationPreferences();
      if (!_isCurrent(requestEpoch)) return;
      preferencesState = result;
      if (_pushEnabled && configured) {
        await _ensurePushRegistration();
      }
    } catch (_) {
      if (_isCurrent(requestEpoch)) {
        preferencesError = 'Notification preferences could not be loaded.';
      }
    } finally {
      if (_isCurrent(requestEpoch)) {
        loadingPreferences = false;
        notifyListeners();
      }
    }
  }

  Future<bool> setPreference(String channel, bool enabled) async {
    if (!canOperate || preferencesState == null) return false;
    if (channel == 'push') return _setPushEnabled(enabled);
    final current = preferencesState!.preferences;
    final next = switch (channel) {
      'whatsapp' => current.copyWith(whatsappEnabled: enabled),
      'email' => current.copyWith(emailFallbackEnabled: enabled),
      'sms' => current.copyWith(smsEnabled: enabled),
      _ => current,
    };
    if (identical(next, current)) return false;
    return _savePreferences(next);
  }

  Future<bool> _setPushEnabled(bool enabled) async {
    final requestEpoch = _epoch;
    final current = preferencesState!.preferences;
    if (!enabled) {
      await revokeBeforeSessionEnd();
      return _savePreferences(current.copyWith(pushEnabled: false));
    }
    if (preferencesState!.capabilities.push.available != true) {
      preferencesError =
          preferencesState!.capabilities.push.reason ?? 'Push is unavailable.';
      notifyListeners();
      return false;
    }
    final requested = await pushClient.requestPermission();
    permission = requested;
    if (!requested.canRegister) {
      preferencesError = requested.message ??
          'Push notifications remain disabled because permission was not granted.';
      notifyListeners();
      return false;
    }
    final registered = await _ensurePushRegistration(permission: requested);
    if (!_isCurrent(requestEpoch)) return false;
    if (!registered) {
      preferencesError = 'This device could not be registered for push.';
      notifyListeners();
      return false;
    }
    return await _savePreferences(current.copyWith(pushEnabled: true));
  }

  Future<bool> _savePreferences(NotificationPreferences next) async {
    final requestEpoch = _epoch;
    try {
      final result = await api.updateNotificationPreferences(next);
      if (!_isCurrent(requestEpoch)) return false;
      preferencesState = result;
      preferencesError = null;
      notifyListeners();
      return true;
    } catch (_) {
      if (_isCurrent(requestEpoch)) {
        preferencesError = 'Notification preferences could not be saved.';
        notifyListeners();
      }
      return false;
    }
  }

  Future<void> markRead(String notificationId, {bool read = true}) async {
    if (!canOperate) return;
    final requestEpoch = _epoch;
    try {
      final updated = await api.updateNotification(
          notificationId: notificationId, read: read);
      if (!_isCurrent(requestEpoch)) return;
      page = _replace(updated);
      notifyListeners();
    } catch (_) {
      if (_isCurrent(requestEpoch)) {
        error = 'Notification state could not be updated.';
        notifyListeners();
      }
    }
  }

  Future<void> markAllRead() async {
    if (!canOperate) return;
    final unread = page.notifications
        .where((item) => !item.isRead)
        .toList(growable: false);
    for (final item in unread) {
      await markRead(item.id);
    }
  }

  Future<void> acknowledge(String notificationId) async {
    if (!canOperate) return;
    final requestEpoch = _epoch;
    try {
      final updated = await api.updateNotification(
          notificationId: notificationId, acknowledged: true);
      if (!_isCurrent(requestEpoch)) return;
      page = _replace(updated);
      notifyListeners();
    } catch (_) {
      if (_isCurrent(requestEpoch)) {
        error = 'Notification acknowledgement could not be saved.';
        notifyListeners();
      }
    }
  }

  Future<List<NotificationDelivery>> loadDeliveries(
      String notificationId) async {
    if (!canOperate) return const <NotificationDelivery>[];
    final requestEpoch = _epoch;
    deliveriesError = null;
    try {
      final result = await api.listNotificationDeliveries(notificationId);
      if (!_isCurrent(requestEpoch)) return const <NotificationDelivery>[];
      deliveries = result;
      notifyListeners();
      return result;
    } catch (_) {
      if (_isCurrent(requestEpoch)) {
        deliveriesError = 'Delivery status is unavailable.';
        notifyListeners();
      }
      return const <NotificationDelivery>[];
    }
  }

  String? takePendingNotificationId() {
    if (!canOperate) return null;
    final value = pendingNotificationId;
    pendingNotificationId = null;
    if (value != null) {
      unawaited(installationStore.clearPendingNotificationId());
    }
    return value;
  }

  void clearForegroundNotice() {
    foregroundNotice = null;
    notifyListeners();
  }

  Future<void> disposeController() async {
    await _pushSubscription?.cancel();
    _pushSubscription = null;
    await pushClient.dispose();
    dispose();
  }

  void _handlePushEvent(PushEvent event) {
    switch (event.type) {
      case PushEventType.foreground:
        foregroundNotice =
            'You have a new notification. Open CaseSaathi to review it.';
        notifyListeners();
        if (canOperate) unawaited(refreshInbox());
      case PushEventType.opened:
        final notificationId = event.notificationId;
        if (notificationId == null || notificationId.trim().isEmpty) return;
        pendingNotificationId = notificationId;
        unawaited(installationStore.setPendingNotificationId(notificationId));
        notifyListeners();
        if (canOperate) unawaited(refreshInbox());
      case PushEventType.tokenRefresh:
        if (_authenticated && _unlocked && _pushEnabled) {
          unawaited(_registerToken(event.token));
        }
    }
  }

  bool get _pushEnabled => preferencesState?.preferences.pushEnabled == true;

  Future<void> _registerToken(String? token) async {
    if (token == null || token.trim().isEmpty || !_pushEnabled || !canOperate) {
      return;
    }
    final requestEpoch = _epoch;
    final platform = _platformName();
    if (platform == null) return;
    try {
      if (!_isCurrent(requestEpoch)) return;
      final installationId =
          await installationStore.getOrCreateInstallationId();
      if (!_isCurrent(requestEpoch)) return;
      final device = await api.registerNotificationDevice(
        token: token,
        platform: platform,
        installationId: installationId,
        permission:
            permission?.label == 'provisional' ? 'provisional' : 'authorized',
      );
      if (!_isCurrent(requestEpoch)) return;
      await installationStore.setDeviceId(device.id);
    } catch (_) {
      // Token rotation can race a revoked session; keep the UI quiet.
    }
  }

  Future<bool> _ensurePushRegistration({
    PushPermissionResult? permission,
  }) async {
    final requestEpoch = _epoch;
    final currentPermission =
        permission ?? this.permission ?? await pushClient.currentPermission();
    this.permission = currentPermission;
    if (!_isCurrent(requestEpoch) ||
        !currentPermission.canRegister ||
        !configured ||
        !canOperate) {
      return false;
    }
    final platform = _platformName();
    if (platform == null) return false;
    try {
      await pushClient.enable();
      final token = await pushClient.getToken();
      if (!_isCurrent(requestEpoch) || token == null || token.trim().isEmpty) {
        return false;
      }
      final installationId =
          await installationStore.getOrCreateInstallationId();
      if (!_isCurrent(requestEpoch)) return false;
      final device = await api.registerNotificationDevice(
        token: token,
        platform: platform,
        installationId: installationId,
        permission: currentPermission.status == PushPermissionStatus.provisional
            ? 'provisional'
            : 'authorized',
      );
      if (!_isCurrent(requestEpoch)) return false;
      await installationStore.setDeviceId(device.id);
      return true;
    } catch (_) {
      return false;
    }
  }

  NotificationPage _replace(NotificationRecord updated) {
    NotificationRecord? previous;
    for (final item in page.notifications) {
      if (item.id == updated.id) {
        previous = item;
        break;
      }
    }
    final notifications = page.notifications
        .map((item) => item.id == updated.id ? updated : item)
        .toList(growable: false);
    var unreadCount = page.unreadCount;
    if (previous != null && previous.isRead != updated.isRead) {
      unreadCount = updated.isRead
          ? (unreadCount > 0 ? unreadCount - 1 : 0)
          : unreadCount + 1;
    }
    return NotificationPage(
      notifications: notifications,
      unreadCount: unreadCount,
      nextCursor: page.nextCursor,
    );
  }

  bool _isCurrent(int requestEpoch) =>
      requestEpoch == _epoch && _authenticated && _unlocked;

  String? _platformName() {
    switch (defaultTargetPlatform) {
      case TargetPlatform.android:
        return 'android';
      case TargetPlatform.iOS:
        return 'ios';
      case TargetPlatform.fuchsia:
      case TargetPlatform.linux:
      case TargetPlatform.macOS:
      case TargetPlatform.windows:
        return null;
    }
  }

  void _resetData({required bool clearPending}) {
    _epoch++;
    page = const NotificationPage(
      notifications: <NotificationRecord>[],
      unreadCount: 0,
    );
    preferencesState = null;
    deliveries = const <NotificationDelivery>[];
    loading = false;
    loadingPreferences = false;
    loadingMore = false;
    error = null;
    preferencesError = null;
    deliveriesError = null;
    foregroundNotice = null;
    if (clearPending) {
      pendingNotificationId = null;
      unawaited(installationStore.clearPendingNotificationId());
    }
  }
}
