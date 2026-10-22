import 'dart:math';

import 'package:shared_preferences/shared_preferences.dart';

import 'notification_models.dart';

class SharedPreferencesInstallationStore implements InstallationStore {
  SharedPreferencesInstallationStore({Future<SharedPreferences>? preferences})
      : _preferences = preferences ?? SharedPreferences.getInstance();

  static const _installationIdKey = 'zenom.notification.installation_id';
  static const _deviceIdKey = 'zenom.notification.device_id';
  static const _pendingNotificationIdKey =
      'zenom.notification.pending_notification_id';

  final Future<SharedPreferences> _preferences;

  @override
  Future<String> getOrCreateInstallationId() async {
    final preferences = await _preferences;
    final current = preferences.getString(_installationIdKey);
    if (current != null && current.isNotEmpty) return current;
    final created = _randomInstallationId();
    await preferences.setString(_installationIdKey, created);
    return created;
  }

  @override
  Future<String?> getDeviceId() async {
    return (await _preferences).getString(_deviceIdKey);
  }

  @override
  Future<void> setDeviceId(String deviceId) async {
    await (await _preferences).setString(_deviceIdKey, deviceId);
  }

  @override
  Future<void> clearDeviceId() async {
    await (await _preferences).remove(_deviceIdKey);
  }

  @override
  Future<String?> getPendingNotificationId() async {
    return (await _preferences).getString(_pendingNotificationIdKey);
  }

  @override
  Future<void> setPendingNotificationId(String notificationId) async {
    await (await _preferences)
        .setString(_pendingNotificationIdKey, notificationId);
  }

  @override
  Future<void> clearPendingNotificationId() async {
    await (await _preferences).remove(_pendingNotificationIdKey);
  }

  String _randomInstallationId() {
    final random = Random.secure();
    final bytes = List<int>.generate(16, (_) => random.nextInt(256));
    return bytes.map((byte) => byte.toRadixString(16).padLeft(2, '0')).join();
  }
}

class MemoryInstallationStore implements InstallationStore {
  MemoryInstallationStore({String installationId = 'test-installation'})
      : _installationId = installationId;

  final String _installationId;
  String? _deviceId;
  String? _pendingNotificationId;

  @override
  Future<String> getOrCreateInstallationId() async => _installationId;

  @override
  Future<String?> getDeviceId() async => _deviceId;

  @override
  Future<void> setDeviceId(String deviceId) async {
    _deviceId = deviceId;
  }

  @override
  Future<void> clearDeviceId() async {
    _deviceId = null;
  }

  @override
  Future<String?> getPendingNotificationId() async => _pendingNotificationId;

  @override
  Future<void> setPendingNotificationId(String notificationId) async {
    _pendingNotificationId = notificationId;
  }

  @override
  Future<void> clearPendingNotificationId() async {
    _pendingNotificationId = null;
  }
}
