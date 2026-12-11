import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:http_parser/http_parser.dart' show MediaType;
import 'package:mime/mime.dart'
    show defaultMagicNumbersMaxLength, lookupMimeType;
import 'package:supabase_flutter/supabase_flutter.dart';

import 'models.dart';
import 'notification_models.dart';

MediaType evidenceContentType(String filename, List<int> bytes) {
  final header = bytes.length > defaultMagicNumbersMaxLength
      ? bytes.sublist(0, defaultMagicNumbersMaxLength)
      : bytes;
  final mime = lookupMimeType(filename, headerBytes: header);
  if (mime == null) return MediaType('application', 'octet-stream');
  try {
    return MediaType.parse(mime);
  } on FormatException {
    return MediaType('application', 'octet-stream');
  }
}

class ZenomRepositoryException implements Exception {
  const ZenomRepositoryException(this.message);

  final String message;

  @override
  String toString() => message;
}

bool isAppUnlockRequiredError(Object error) {
  final message =
      error is ZenomRepositoryException ? error.message : error.toString();
  return RegExp(r'app lock verification is required', caseSensitive: false)
      .hasMatch(message);
}

class ZenomRepository implements NotificationApi {
  ZenomRepository(
      {required this.client, required this.supabaseUrl, required this.anonKey});

  final SupabaseClient client;
  final String supabaseUrl;
  final String anonKey;
  String _appUnlockToken = '';

  void setAppUnlockToken(String token) {
    _appUnlockToken = token;
  }

  void clearAppUnlockToken() {
    _appUnlockToken = '';
  }

  Future<JsonMap> _invoke(String functionName, JsonMap body) async {
    try {
      final response = await client.functions
          .invoke(functionName, body: body, headers: <String, String>{
        if (_appUnlockToken.isNotEmpty) 'x-zenom-app-lock': _appUnlockToken,
      });
      final data = response.data;
      if (data is Map) return Map<String, dynamic>.from(data);
      if (data is String && data.isNotEmpty) {
        final decoded = jsonDecode(data);
        if (decoded is Map) return Map<String, dynamic>.from(decoded);
      }
      return <String, dynamic>{};
    } catch (error) {
      throw ZenomRepositoryException(
          _safeError(error, 'The $functionName operation failed.'));
    }
  }

  String _safeError(Object error, String fallback) {
    final text =
        error.toString().replaceFirst(RegExp(r'^Exception:\s*'), '').trim();
    if (text.isEmpty || text == 'null') return fallback;
    return text;
  }

  Future<WorkspaceData> loadWorkspace({String? caseId}) async {
    final data = await _invoke('case-record', <String, dynamic>{
      'action': 'get_workspace',
      'caseId': caseId,
    });
    return WorkspaceData.fromJson(data);
  }

  Future<List<CaseRecord>> listCases() async {
    final data =
        await _invoke('case-record', <String, dynamic>{'action': 'list_cases'});
    return mapList(data['cases']).map(CaseRecord.fromJson).toList();
  }

  Future<CaseDetail> loadCaseRecord(String caseId) async {
    final data = await _invoke('case-record',
        <String, dynamic>{'action': 'get_case', 'caseId': caseId});
    return CaseDetail.fromJson(data);
  }

  Future<CaseRecord> createCase(
      {required String title, String description = ''}) async {
    final data = await _invoke('case-record', <String, dynamic>{
      'action': 'create_case',
      'title': title,
      'description': description,
    });
    final raw = data['case'];
    if (raw is! Map) {
      throw const ZenomRepositoryException('Case could not be created.');
    }
    return CaseRecord.fromJson(mapValue(raw));
  }

  Future<IncidentRecord> createIncident({
    required String caseId,
    required String title,
    required String description,
    DateTime? occurredAt,
  }) async {
    final data = await _invoke('case-record', <String, dynamic>{
      'action': 'create_incident',
      'caseId': caseId,
      'title': title,
      'occurredAt': occurredAt?.toUtc().toIso8601String(),
      'description': description,
    });
    final raw = data['incident'];
    if (raw is! Map) {
      throw const ZenomRepositoryException('Incident could not be created.');
    }
    return IncidentRecord.fromJson(mapValue(raw));
  }

  Future<TimelineEventRecord> createTimelineEvent({
    required String caseId,
    String? incidentId,
    required String label,
    DateTime? happenedAt,
    required String certainty,
  }) async {
    final data = await _invoke('case-record', <String, dynamic>{
      'action': 'create_timeline_event',
      'caseId': caseId,
      'incidentId': incidentId,
      'label': label,
      'happenedAt': happenedAt?.toUtc().toIso8601String(),
      'certainty': certainty,
    });
    final raw = data['timelineEvent'];
    if (raw is! Map) {
      throw const ZenomRepositoryException(
          'Timeline event could not be created.');
    }
    return TimelineEventRecord.fromJson(mapValue(raw));
  }

  Future<StorageStatus> getStorageStatus() async {
    final data =
        await _invoke('storage-status', <String, dynamic>{'action': 'status'});
    return StorageStatus.fromJson(data);
  }

  Future<SecurityStatus> getSecurityStatus() async {
    final data =
        await _invoke('security', <String, dynamic>{'action': 'status'});
    return SecurityStatus.fromJson(data);
  }

  Future<SecurityStatus> setupAppPin(
      {required String pin,
      required String confirmation,
      required bool locationConsent}) async {
    final data = await _invoke('security', <String, dynamic>{
      'action': 'setup_pin',
      'pin': pin,
      'confirmation': confirmation,
      'locationConsent': locationConsent,
    });
    return SecurityStatus.fromJson(data);
  }

  Future<SecurityStatus> setLocationConsent(bool enabled) async {
    final data = await _invoke('security', <String, dynamic>{
      'action': 'set_location_consent',
      'enabled': enabled
    });
    return SecurityStatus.fromJson(data);
  }

  Future<PinVerificationResult> verifyAppPin(String pin) async {
    final data = await _invoke(
        'security', <String, dynamic>{'action': 'verify_pin', 'pin': pin});
    return PinVerificationResult.fromJson(data);
  }

  Future<void> lockApp() async {
    try {
      await _invoke('security', <String, dynamic>{'action': 'lock'});
    } on ZenomRepositoryException {
      // Local lock already happened; the server token also expires on its own.
    } finally {
      clearAppUnlockToken();
    }
  }

  Future<EmergencyTriggerResult> triggerEmergency(String idempotencyKey) async {
    final data = await _invoke('security', <String, dynamic>{
      'action': 'trigger_emergency',
      'idempotencyKey': idempotencyKey,
    });
    return EmergencyTriggerResult.fromJson(data);
  }

  Future<RecoveryStatus?> requestEmergencyRecovery() async {
    final data = await _invoke(
        'security', <String, dynamic>{'action': 'request_recovery'});
    return RecoveryStatus.maybeFromJson(data);
  }

  Future<JsonMap> respondToTrustedRequest(String contactId,
      {required bool accept}) {
    return _invoke('security', <String, dynamic>{
      'action': accept ? 'accept_request' : 'decline_request',
      'contactId': contactId,
    });
  }

  Future<PinVerificationResult> redeemEmergencyRecoveryCode(String code) async {
    final data = await _invoke('security',
        <String, dynamic>{'action': 'redeem_recovery', 'code': code});
    return PinVerificationResult.fromJson(data);
  }

  Future<JsonMap> inviteTrustedContact({
    required String name,
    String email = '',
    required String relationship,
    String phone = '',
  }) {
    return _invoke('security', <String, dynamic>{
      'action': 'invite_contact',
      'name': name,
      'email': email,
      'relationship': relationship,
      'phone': phone,
    });
  }

  Future<SecurityStatus> revokeTrustedContact(String contactId) async {
    final data = await _invoke('security',
        <String, dynamic>{'action': 'revoke_contact', 'contactId': contactId});
    return SecurityStatus.fromJson(data);
  }

  Future<JsonMap> askTrustedCircleSupport(
      {required String message,
      required List<String> contactIds,
      required bool confirmed}) {
    return _invoke('security', <String, dynamic>{
      'action': 'ask_support',
      'message': message,
      'contactIds': contactIds,
      'confirmed': confirmed,
    });
  }

  Future<JsonMap> updateEmergencyLocation(
      {required String eventId,
      required String status,
      double? latitude,
      double? longitude,
      double? accuracyMeters,
      DateTime? capturedAt,
      bool stale = false}) {
    return _invoke('security', <String, dynamic>{
      'action': 'update_emergency_location',
      'eventId': eventId,
      'status': status,
      'latitude': latitude,
      'longitude': longitude,
      'accuracyMeters': accuracyMeters,
      'capturedAt': capturedAt?.toUtc().toIso8601String(),
      'stale': stale,
    });
  }

  static String? normalizeNavigatorTopic(String? topic) {
    final trimmed = topic?.trim();
    if (trimmed == null || trimmed.isEmpty) return null;
    final lower = trimmed.toLowerCase();
    if (lower == 'auto-detect' || lower == 'auto') return null;
    return trimmed;
  }

  Future<LegalNavigatorResult> askLegalNavigator({
    required String query,
    String? jurisdiction,
    String? topic,
    int topK = 6,
    bool? webResearch,
    String? asOfDate,
  }) async {
    final trimmedJurisdiction = jurisdiction?.trim();
    final effectiveTopic = normalizeNavigatorTopic(topic);
    final trimmedAsOfDate = asOfDate?.trim();
    final data = await _invoke('legal-navigator', <String, dynamic>{
      'query': query,
      'topK': topK,
      if (trimmedJurisdiction != null && trimmedJurisdiction.isNotEmpty)
        'jurisdiction': trimmedJurisdiction,
      if (effectiveTopic != null) 'topic': effectiveTopic,
      if (webResearch != null) 'webResearch': webResearch,
      if (trimmedAsOfDate != null && trimmedAsOfDate.isNotEmpty)
        'asOfDate': trimmedAsOfDate,
    });
    return LegalNavigatorResult.fromJson(data);
  }

  Future<EvidenceActionResult> deleteEvidence(String evidenceId) async {
    final data = await _invoke('evidence-action',
        <String, dynamic>{'action': 'delete', 'evidenceId': evidenceId});
    return EvidenceActionResult.fromJson(data);
  }

  Future<EvidenceActionResult> reconcileEvidence(String evidenceId) async {
    final data = await _invoke('evidence-action',
        <String, dynamic>{'action': 'reconcile', 'evidenceId': evidenceId});
    return EvidenceActionResult.fromJson(data);
  }

  Future<DriveAuthorization> startDriveAuthorization(String provider) async {
    final data = await _invoke(
        'google-drive-oauth-start', <String, dynamic>{'provider': provider});
    final authorization = DriveAuthorization.fromJson(data);
    if (authorization.authorizationUrl.isEmpty) {
      throw const ZenomRepositoryException(
          'The authorization link was not returned by the backend.');
    }
    return authorization;
  }

  Future<JsonMap> disconnectDrive(String provider) {
    return _invoke('google-drive-admin',
        <String, dynamic>{'action': 'disconnect', 'provider': provider});
  }

  @override
  Future<NotificationPage> listNotifications({
    int limit = 20,
    NotificationCursor? cursor,
  }) async {
    final data = await _invoke('notifications', <String, dynamic>{
      'action': 'inbox_list',
      'limit': limit,
      if (cursor != null) 'cursor': cursor.toJson(),
    });
    return NotificationPage.fromJson(data);
  }

  @override
  Future<NotificationRecord> updateNotification({
    required String notificationId,
    bool? read,
    bool? acknowledged,
  }) async {
    final data = await _invoke('notifications', <String, dynamic>{
      'action': 'inbox_update',
      'notificationId': notificationId,
      if (read != null) 'read': read,
      if (acknowledged != null) 'acknowledged': acknowledged,
    });
    final notification = data['notification'];
    if (notification is! Map) {
      throw const ZenomRepositoryException(
          'Notification state was not returned by the backend.');
    }
    return NotificationRecord.fromJson(mapValue(notification));
  }

  @override
  Future<NotificationPreferencesState> getNotificationPreferences() async {
    final data = await _invoke('notifications', <String, dynamic>{
      'action': 'preferences_get',
    });
    return NotificationPreferencesState.fromJson(data);
  }

  @override
  Future<NotificationPreferencesState> updateNotificationPreferences(
      NotificationPreferences preferences) async {
    final data = await _invoke('notifications', <String, dynamic>{
      'action': 'preferences_update',
      ...preferences.toJson(),
    });
    return NotificationPreferencesState.fromJson(data);
  }

  @override
  Future<NotificationDevice> registerNotificationDevice({
    required String token,
    required String platform,
    required String installationId,
    required String permission,
  }) async {
    final data = await _invoke('notifications', <String, dynamic>{
      'action': 'device_register',
      'token': token,
      'platform': platform,
      'installationId': installationId,
      'permission': permission,
    });
    final device = data['device'];
    if (device is! Map) {
      throw const ZenomRepositoryException(
          'Notification device was not returned by the backend.');
    }
    return NotificationDevice.fromJson(mapValue(device));
  }

  @override
  Future<void> revokeNotificationDevice(String deviceId) async {
    await _invoke('notifications', <String, dynamic>{
      'action': 'device_revoke',
      'deviceId': deviceId,
    });
  }

  @override
  Future<List<NotificationDelivery>> listNotificationDeliveries(
      String notificationId) async {
    final data = await _invoke('notifications', <String, dynamic>{
      'action': 'delivery_list',
      'notificationId': notificationId,
    });
    return mapList(data['deliveries'])
        .map(NotificationDelivery.fromJson)
        .toList(growable: false);
  }

  Future<EvidenceUploadResult> uploadEvidence({
    required String caseId,
    String? incidentId,
    required String filename,
    required List<int> bytes,
    required bool externalProcessingConsent,
  }) async {
    try {
      // Use Supabase's FunctionsClient just like the website. It injects the
      // current access token through AuthHttpClient and refreshes an expired
      // session before sending the multipart request. A manually constructed
      // request using currentSession can otherwise send a stale JWT.
      final response = await client.functions.invoke(
        'evidence',
        body: <String, String>{
          'case_id': caseId,
          'external_processing_consent': externalProcessingConsent.toString(),
          if (incidentId != null && incidentId.trim().isNotEmpty)
            'incident_id': incidentId.trim(),
        },
        files: <http.MultipartFile>[
          http.MultipartFile.fromBytes(
            'file',
            bytes,
            filename: filename,
            contentType: evidenceContentType(filename, bytes),
          ),
        ],
        headers: <String, String>{
          if (_appUnlockToken.isNotEmpty) 'x-zenom-app-lock': _appUnlockToken,
        },
      );
      return EvidenceUploadResult.fromJson(_functionPayload(response.data));
    } on ZenomRepositoryException {
      rethrow;
    } catch (error) {
      throw ZenomRepositoryException(
          _functionError(error, 'Evidence upload failed.'));
    }
  }

  Future<DownloadedEvidence> downloadEvidence(String evidenceId) async {
    // getSession() performs the same refresh-aware lookup used by Supabase's
    // authenticated HTTP clients. Reading currentSession directly can leave a
    // long-lived mobile app sending an expired access token.
    final session = await client.auth.getSession();
    final accessToken = session?.accessToken;
    if (accessToken == null || accessToken.isEmpty) {
      throw const ZenomRepositoryException(
          'Sign in again before retrieving evidence.');
    }
    final uri = Uri.parse(
      '${supabaseUrl.replaceFirst(RegExp(r'/+$'), '')}/functions/v1/evidence-access',
    ).replace(queryParameters: <String, String>{'evidence_id': evidenceId});
    try {
      final response = await http.get(uri, headers: <String, String>{
        'Authorization': 'Bearer $accessToken',
        'apikey': anonKey,
        'Accept': '*/*',
        if (_appUnlockToken.isNotEmpty) 'x-zenom-app-lock': _appUnlockToken,
      });
      if (response.statusCode < 200 || response.statusCode >= 300) {
        final payload = _decodeResponse(response.body);
        throw ZenomRepositoryException(
            stringValue(payload['error'], 'Evidence retrieval failed.'));
      }
      final contentDisposition = response.headers['content-disposition'] ?? '';
      final filename = RegExp(r'filename="([^"]+)"')
              .firstMatch(contentDisposition)
              ?.group(1) ??
          'evidence';
      return DownloadedEvidence(bytes: response.bodyBytes, filename: filename);
    } on ZenomRepositoryException {
      rethrow;
    } catch (error) {
      throw ZenomRepositoryException(
          _safeError(error, 'Evidence retrieval failed.'));
    }
  }

  JsonMap _decodeResponse(String body) {
    if (body.trim().isEmpty) return <String, dynamic>{};
    try {
      final decoded = jsonDecode(body);
      return decoded is Map
          ? Map<String, dynamic>.from(decoded)
          : <String, dynamic>{};
    } catch (_) {
      return <String, dynamic>{};
    }
  }

  JsonMap _functionPayload(dynamic value) {
    if (value is Map) return Map<String, dynamic>.from(value);
    if (value is String) return _decodeResponse(value);
    return <String, dynamic>{};
  }

  int? _errorStatus(Object error) {
    try {
      final status = (error as dynamic).status;
      if (status is int) return status;
    } catch (_) {
      return null;
    }
    return null;
  }

  String _functionError(Object error, String fallback) {
    final status = _errorStatus(error);
    dynamic details;
    try {
      details = (error as dynamic).details;
    } catch (_) {
      details = null;
    }
    if (details is Map) {
      final message = stringValue(details['error']);
      if (message.isNotEmpty) return message;
      // The Edge Functions platform layer (JWT verification, relay) rejects
      // with {code, message} before the function body runs, so `message` is
      // the only readable field. Without it the app shows a raw exception
      // dump and the real reason is lost.
      final platformMessage = stringValue(details['message']);
      if (platformMessage.isNotEmpty) {
        return status == null
            ? platformMessage
            : '$platformMessage (HTTP $status)';
      }
    }
    if (details is String) {
      final payload = _decodeResponse(details);
      final message = stringValue(payload['error']);
      if (message.isNotEmpty) return message;
      if (details.trim().isNotEmpty) return details.trim();
    }
    return _safeError(error, fallback);
  }
}
