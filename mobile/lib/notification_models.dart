import 'emergency_location.dart';
import 'models.dart';

enum PushPermissionStatus {
  authorized,
  provisional,
  denied,
  notDetermined,
  unsupported,
  unavailable,
}

class PushPermissionResult {
  const PushPermissionResult(this.status, {this.message});

  final PushPermissionStatus status;
  final String? message;

  bool get canRegister =>
      status == PushPermissionStatus.authorized ||
      status == PushPermissionStatus.provisional;

  String get label {
    switch (status) {
      case PushPermissionStatus.authorized:
        return 'authorized';
      case PushPermissionStatus.provisional:
        return 'provisional';
      case PushPermissionStatus.denied:
        return 'denied';
      case PushPermissionStatus.notDetermined:
        return 'not_determined';
      case PushPermissionStatus.unsupported:
        return 'unsupported';
      case PushPermissionStatus.unavailable:
        return 'unavailable';
    }
  }
}

enum PushEventType { foreground, opened, tokenRefresh }

class PushEvent {
  const PushEvent._(this.type, {this.notificationId, this.token});

  const PushEvent.foreground({String? notificationId})
      : this._(PushEventType.foreground, notificationId: notificationId);

  const PushEvent.opened(String notificationId)
      : this._(PushEventType.opened, notificationId: notificationId);

  const PushEvent.tokenRefresh(String token)
      : this._(PushEventType.tokenRefresh, token: token);

  final PushEventType type;
  final String? notificationId;
  final String? token;
}

abstract class PushClient {
  bool get configured;

  String get unavailableReason;

  Stream<PushEvent> get events;

  Future<void> initialize();

  Future<PushPermissionResult> requestPermission();

  Future<PushPermissionResult> currentPermission();

  Future<void> enable();

  Future<String?> getToken();

  Future<void> disable();

  Future<void> dispose();
}

class UnavailablePushClient implements PushClient {
  const UnavailablePushClient(this.unavailableReason);

  @override
  final String unavailableReason;

  @override
  bool get configured => false;

  @override
  Stream<PushEvent> get events => const Stream<PushEvent>.empty();

  @override
  Future<void> initialize() async {}

  @override
  Future<PushPermissionResult> requestPermission() async =>
      PushPermissionResult(PushPermissionStatus.unavailable,
          message: unavailableReason);

  @override
  Future<PushPermissionResult> currentPermission() async =>
      PushPermissionResult(PushPermissionStatus.unavailable,
          message: unavailableReason);

  @override
  Future<void> enable() async {}

  @override
  Future<String?> getToken() async => null;

  @override
  Future<void> disable() async {}

  @override
  Future<void> dispose() async {}
}

class NotificationRecord {
  const NotificationRecord({
    required this.id,
    required this.type,
    required this.title,
    required this.body,
    required this.createdAt,
    this.readAt,
    this.acknowledgedAt,
    this.referenceCode,
    this.triggerType,
    this.locationStatus,
    this.latitude,
    this.longitude,
    this.accuracyMeters,
    this.locationCapturedAt,
    this.locationStale = false,
  });

  final String id;
  final String type;
  final String title;
  final String body;
  final DateTime? createdAt;
  final DateTime? readAt;
  final DateTime? acknowledgedAt;
  final String? referenceCode;
  final String? triggerType;
  final String? locationStatus;
  final double? latitude;
  final double? longitude;
  final double? accuracyMeters;
  final DateTime? locationCapturedAt;
  final bool locationStale;

  bool get isRead => readAt != null;
  bool get isAcknowledged => acknowledgedAt != null;

  String? get mapsUrl =>
      locationStatus == 'available' ? googleMapsUrl(latitude, longitude) : null;

  NotificationRecord copyWith({
    String? type,
    String? title,
    String? body,
    DateTime? createdAt,
    DateTime? readAt,
    DateTime? acknowledgedAt,
    String? referenceCode,
    bool clearReadAt = false,
    bool clearAcknowledgedAt = false,
  }) {
    return NotificationRecord(
      id: id,
      type: type ?? this.type,
      title: title ?? this.title,
      body: body ?? this.body,
      createdAt: createdAt ?? this.createdAt,
      readAt: clearReadAt ? null : (readAt ?? this.readAt),
      acknowledgedAt:
          clearAcknowledgedAt ? null : (acknowledgedAt ?? this.acknowledgedAt),
      referenceCode: referenceCode ?? this.referenceCode,
      triggerType: triggerType,
      locationStatus: locationStatus,
      latitude: latitude,
      longitude: longitude,
      accuracyMeters: accuracyMeters,
      locationCapturedAt: locationCapturedAt,
      locationStale: locationStale,
    );
  }

  factory NotificationRecord.fromJson(JsonMap json) => NotificationRecord(
        id: stringValue(json['id']),
        type: stringValue(json['type'], 'notification'),
        title: stringValue(json['title'], 'CaseSaathi'),
        body: stringValue(json['body'], 'You have a new notification.'),
        createdAt: dateValue(json['createdAt'] ?? json['created_at']),
        readAt: dateValue(json['readAt'] ?? json['read_at']),
        acknowledgedAt:
            dateValue(json['acknowledgedAt'] ?? json['acknowledged_at']),
        referenceCode:
            nullableString(json['referenceCode'] ?? json['reference_code']),
        triggerType:
            nullableString(json['triggerType'] ?? json['trigger_type']),
        locationStatus:
            nullableString(json['locationStatus'] ?? json['location_status']),
        latitude: _doubleValue(json['latitude']),
        longitude: _doubleValue(json['longitude']),
        accuracyMeters:
            _doubleValue(json['accuracyMeters'] ?? json['accuracy_meters']),
        locationCapturedAt: dateValue(
            json['locationCapturedAt'] ?? json['location_captured_at']),
        locationStale:
            (json['locationStale'] ?? json['location_stale']) == true,
      );
}

double? _doubleValue(dynamic value) => value is num ? value.toDouble() : null;

class NotificationCursor {
  const NotificationCursor({required this.createdAt, required this.id});

  final DateTime? createdAt;
  final String id;

  JsonMap toJson() => <String, dynamic>{
        if (createdAt != null)
          'createdAt': createdAt!.toUtc().toIso8601String(),
        'id': id,
      };

  factory NotificationCursor.fromJson(JsonMap json) => NotificationCursor(
        createdAt: dateValue(json['createdAt'] ?? json['created_at']),
        id: stringValue(json['id']),
      );
}

class NotificationPage {
  const NotificationPage({
    required this.notifications,
    required this.unreadCount,
    this.nextCursor,
  });

  final List<NotificationRecord> notifications;
  final int unreadCount;
  final NotificationCursor? nextCursor;

  factory NotificationPage.fromJson(JsonMap json) => NotificationPage(
        notifications: mapList(json['notifications'])
            .map(NotificationRecord.fromJson)
            .toList(growable: false),
        unreadCount: (json['unreadCount'] ?? json['unread_count']) is num
            ? ((json['unreadCount'] ?? json['unread_count']) as num).toInt()
            : 0,
        nextCursor: json['nextCursor'] is Map
            ? NotificationCursor.fromJson(mapValue(json['nextCursor']))
            : json['next_cursor'] is Map
                ? NotificationCursor.fromJson(mapValue(json['next_cursor']))
                : null,
      );
}

class NotificationCapability {
  const NotificationCapability({required this.available, this.reason});

  final bool available;
  final String? reason;

  factory NotificationCapability.fromJson(JsonMap json) =>
      NotificationCapability(
        available: json['available'] == true,
        reason: nullableString(json['reason']),
      );
}

class NotificationCapabilities {
  const NotificationCapabilities({
    required this.whatsapp,
    required this.push,
    required this.email,
    required this.sms,
  });

  final NotificationCapability whatsapp;
  final NotificationCapability push;
  final NotificationCapability email;
  final NotificationCapability sms;

  factory NotificationCapabilities.fromJson(JsonMap json) =>
      NotificationCapabilities(
        whatsapp: NotificationCapability.fromJson(mapValue(json['whatsapp'])),
        push: NotificationCapability.fromJson(mapValue(json['push'])),
        email: NotificationCapability.fromJson(mapValue(json['email'])),
        sms: NotificationCapability.fromJson(mapValue(json['sms'])),
      );
}

class NotificationPreferences {
  const NotificationPreferences({
    required this.whatsappEnabled,
    required this.pushEnabled,
    required this.emailFallbackEnabled,
    required this.smsEnabled,
  });

  const NotificationPreferences.defaults()
      : whatsappEnabled = false,
        pushEnabled = false,
        emailFallbackEnabled = false,
        smsEnabled = false;

  final bool whatsappEnabled;
  final bool pushEnabled;
  final bool emailFallbackEnabled;
  final bool smsEnabled;

  NotificationPreferences copyWith({
    bool? whatsappEnabled,
    bool? pushEnabled,
    bool? emailFallbackEnabled,
    bool? smsEnabled,
  }) {
    return NotificationPreferences(
      whatsappEnabled: whatsappEnabled ?? this.whatsappEnabled,
      pushEnabled: pushEnabled ?? this.pushEnabled,
      emailFallbackEnabled: emailFallbackEnabled ?? this.emailFallbackEnabled,
      smsEnabled: smsEnabled ?? this.smsEnabled,
    );
  }

  JsonMap toJson() => <String, dynamic>{
        'whatsappEnabled': whatsappEnabled,
        'pushEnabled': pushEnabled,
        'emailFallbackEnabled': emailFallbackEnabled,
        'smsEnabled': smsEnabled,
      };

  factory NotificationPreferences.fromJson(JsonMap json) =>
      NotificationPreferences(
        whatsappEnabled: _boolValue(
            json['whatsappEnabled'] ?? json['whatsapp_enabled'], false),
        pushEnabled:
            _boolValue(json['pushEnabled'] ?? json['push_enabled'], false),
        emailFallbackEnabled: _boolValue(
            json['emailFallbackEnabled'] ?? json['email_fallback_enabled'],
            false),
        smsEnabled:
            _boolValue(json['smsEnabled'] ?? json['sms_enabled'], false),
      );
}

class NotificationDevice {
  const NotificationDevice({
    required this.id,
    required this.platform,
    required this.createdAt,
    required this.lastSeenAt,
    this.revokedAt,
  });

  final String id;
  final String platform;
  final DateTime? createdAt;
  final DateTime? lastSeenAt;
  final DateTime? revokedAt;

  factory NotificationDevice.fromJson(JsonMap json) => NotificationDevice(
        id: stringValue(json['id']),
        platform: stringValue(json['platform']),
        createdAt: dateValue(json['createdAt'] ?? json['created_at']),
        lastSeenAt: dateValue(json['lastSeenAt'] ?? json['last_seen_at']),
        revokedAt: dateValue(json['revokedAt'] ?? json['revoked_at']),
      );
}

class NotificationPreferencesState {
  const NotificationPreferencesState({
    required this.preferences,
    required this.capabilities,
    required this.devices,
  });

  final NotificationPreferences preferences;
  final NotificationCapabilities capabilities;
  final List<NotificationDevice> devices;

  factory NotificationPreferencesState.fromJson(JsonMap json) =>
      NotificationPreferencesState(
        preferences:
            NotificationPreferences.fromJson(mapValue(json['preferences'])),
        capabilities:
            NotificationCapabilities.fromJson(mapValue(json['capabilities'])),
        devices: mapList(json['devices'])
            .map(NotificationDevice.fromJson)
            .toList(growable: false),
      );
}

class NotificationDelivery {
  const NotificationDelivery({
    required this.id,
    required this.channel,
    required this.status,
    required this.attemptCount,
    required this.updatedAt,
    this.errorCode,
    this.recipientLabel,
  });

  final String id;
  final String channel;
  final String status;
  final int attemptCount;
  final DateTime? updatedAt;
  final String? errorCode;
  final String? recipientLabel;

  factory NotificationDelivery.fromJson(JsonMap json) => NotificationDelivery(
        id: stringValue(json['id']),
        channel: stringValue(json['channel']),
        status: stringValue(json['status'], 'unconfirmed'),
        attemptCount: (json['attemptCount'] ?? json['attempt_count']) is num
            ? ((json['attemptCount'] ?? json['attempt_count']) as num).toInt()
            : 0,
        updatedAt: dateValue(json['updatedAt'] ?? json['updated_at']),
        errorCode: nullableString(json['errorCode'] ?? json['error_code']),
        recipientLabel:
            nullableString(json['recipientLabel'] ?? json['recipient_label']),
      );
}

abstract class NotificationApi {
  Future<NotificationPage> listNotifications({
    int limit = 20,
    NotificationCursor? cursor,
  });

  Future<NotificationRecord> updateNotification({
    required String notificationId,
    bool? read,
    bool? acknowledged,
  });

  Future<NotificationPreferencesState> getNotificationPreferences();

  Future<NotificationPreferencesState> updateNotificationPreferences(
      NotificationPreferences preferences);

  Future<NotificationDevice> registerNotificationDevice({
    required String token,
    required String platform,
    required String installationId,
    required String permission,
  });

  Future<void> revokeNotificationDevice(String deviceId);

  Future<List<NotificationDelivery>> listNotificationDeliveries(
      String notificationId);
}

abstract class InstallationStore {
  Future<String> getOrCreateInstallationId();

  Future<String?> getDeviceId();

  Future<void> setDeviceId(String deviceId);

  Future<void> clearDeviceId();

  Future<String?> getPendingNotificationId();

  Future<void> setPendingNotificationId(String notificationId);

  Future<void> clearPendingNotificationId();
}

bool _boolValue(dynamic value, bool fallback) {
  return value is bool ? value : fallback;
}
