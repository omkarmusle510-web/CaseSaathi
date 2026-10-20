import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:supabase_flutter/supabase_flutter.dart';

import 'models.dart';

class ZenomRepositoryException implements Exception {
  const ZenomRepositoryException(this.message);

  final String message;

  @override
  String toString() => message;
}

class ZenomRepository {
  ZenomRepository({required this.client, required this.supabaseUrl, required this.anonKey});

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
      final response = await client.functions.invoke(functionName, body: body, headers: <String, String>{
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
      throw ZenomRepositoryException(_safeError(error, 'The $functionName operation failed.'));
    }
  }

  String _safeError(Object error, String fallback) {
    final text = error.toString().replaceFirst(RegExp(r'^Exception:\s*'), '').trim();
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
    final data = await _invoke('case-record', <String, dynamic>{'action': 'list_cases'});
    return mapList(data['cases']).map(CaseRecord.fromJson).toList();
  }

  Future<CaseDetail> loadCaseRecord(String caseId) async {
    final data = await _invoke('case-record', <String, dynamic>{'action': 'get_case', 'caseId': caseId});
    return CaseDetail.fromJson(data);
  }

  Future<CaseRecord> createCase({required String title, String description = ''}) async {
    final data = await _invoke('case-record', <String, dynamic>{
      'action': 'create_case',
      'title': title,
      'description': description,
    });
    final raw = data['case'];
    if (raw is! Map) throw const ZenomRepositoryException('Case could not be created.');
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
    if (raw is! Map) throw const ZenomRepositoryException('Incident could not be created.');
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
    if (raw is! Map) throw const ZenomRepositoryException('Timeline event could not be created.');
    return TimelineEventRecord.fromJson(mapValue(raw));
  }

  Future<StorageStatus> getStorageStatus() async {
    final data = await _invoke('storage-status', <String, dynamic>{'action': 'status'});
    return StorageStatus.fromJson(data);
  }

  Future<SecurityStatus> getSecurityStatus() async {
    final data = await _invoke('security', <String, dynamic>{'action': 'status'});
    return SecurityStatus.fromJson(data);
  }

  Future<SecurityStatus> setupAppPin({required String pin, required String confirmation, required bool locationConsent}) async {
    final data = await _invoke('security', <String, dynamic>{
      'action': 'setup_pin',
      'pin': pin,
      'confirmation': confirmation,
      'locationConsent': locationConsent,
    });
    return SecurityStatus.fromJson(data);
  }

  Future<SecurityStatus> setLocationConsent(bool enabled) async {
    final data = await _invoke('security', <String, dynamic>{'action': 'set_location_consent', 'enabled': enabled});
    return SecurityStatus.fromJson(data);
  }

  Future<PinVerificationResult> verifyAppPin(String pin) async {
    final data = await _invoke('security', <String, dynamic>{'action': 'verify_pin', 'pin': pin});
    return PinVerificationResult.fromJson(data);
  }

  Future<void> lockApp() async {
    try {
      await _invoke('security', <String, dynamic>{'action': 'lock'});
    } finally {
      clearAppUnlockToken();
    }
  }

  Future<JsonMap> inviteTrustedContact({required String name, required String relationship, required String phone}) {
    return _invoke('security', <String, dynamic>{
      'action': 'invite_contact',
      'name': name,
      'relationship': relationship,
      'phone': phone,
    });
  }

  Future<SecurityStatus> revokeTrustedContact(String contactId) async {
    final data = await _invoke('security', <String, dynamic>{'action': 'revoke_contact', 'contactId': contactId});
    return SecurityStatus.fromJson(data);
  }

  Future<JsonMap> askTrustedCircleSupport({required String message, required List<String> contactIds, required bool confirmed}) {
    return _invoke('security', <String, dynamic>{
      'action': 'ask_support',
      'message': message,
      'contactIds': contactIds,
      'confirmed': confirmed,
    });
  }

  Future<JsonMap> updateEmergencyLocation({required String eventId, required String status, double? latitude, double? longitude, double? accuracyMeters}) {
    return _invoke('security', <String, dynamic>{
      'action': 'update_emergency_location',
      'eventId': eventId,
      'status': status,
      'latitude': latitude,
      'longitude': longitude,
      'accuracyMeters': accuracyMeters,
    });
  }

  Future<LegalNavigatorResult> askLegalNavigator({
    required String query,
    required String jurisdiction,
    required String topic,
    int topK = 6,
  }) async {
    final data = await _invoke('legal-navigator', <String, dynamic>{
      'query': query,
      'jurisdiction': jurisdiction,
      'topic': topic,
      'topK': topK,
    });
    return LegalNavigatorResult.fromJson(data);
  }

  Future<EvidenceActionResult> deleteEvidence(String evidenceId) async {
    final data = await _invoke('evidence-action', <String, dynamic>{'action': 'delete', 'evidenceId': evidenceId});
    return EvidenceActionResult.fromJson(data);
  }

  Future<EvidenceActionResult> reconcileEvidence(String evidenceId) async {
    final data = await _invoke('evidence-action', <String, dynamic>{'action': 'reconcile', 'evidenceId': evidenceId});
    return EvidenceActionResult.fromJson(data);
  }

  Future<DriveAuthorization> startDriveAuthorization(String provider) async {
    final data = await _invoke('google-drive-oauth-start', <String, dynamic>{'provider': provider});
    final authorization = DriveAuthorization.fromJson(data);
    if (authorization.authorizationUrl.isEmpty) {
      throw const ZenomRepositoryException('The authorization link was not returned by the backend.');
    }
    return authorization;
  }

  Future<JsonMap> disconnectDrive(String provider) {
    return _invoke('google-drive-admin', <String, dynamic>{'action': 'disconnect', 'provider': provider});
  }

  Future<EvidenceUploadResult> uploadEvidence({
    required String caseId,
    String? incidentId,
    required String filename,
    required List<int> bytes,
    required bool externalProcessingConsent,
  }) async {
    final session = client.auth.currentSession;
    final accessToken = session?.accessToken;
    if (accessToken == null || accessToken.isEmpty) {
      throw const ZenomRepositoryException('Sign in before uploading evidence.');
    }

    final request = http.MultipartRequest(
      'POST',
      Uri.parse('${supabaseUrl.replaceFirst(RegExp(r'/+$'), '')}/functions/v1/evidence'),
    )
      ..headers.addAll(<String, String>{
        'Authorization': 'Bearer $accessToken',
        'apikey': anonKey,
        'Accept': 'application/json',
        if (_appUnlockToken.isNotEmpty) 'x-zenom-app-lock': _appUnlockToken,
      })
      ..fields['case_id'] = caseId
      ..fields['external_processing_consent'] = externalProcessingConsent.toString()
      ..files.add(http.MultipartFile.fromBytes('file', bytes, filename: filename));
    if (incidentId != null && incidentId.trim().isNotEmpty) request.fields['incident_id'] = incidentId.trim();

    try {
      final streamed = await request.send();
      final response = await http.Response.fromStream(streamed);
      final payload = _decodeResponse(response.body);
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw ZenomRepositoryException(stringValue(payload['error'], 'Evidence upload failed.'));
      }
      return EvidenceUploadResult.fromJson(payload);
    } on ZenomRepositoryException {
      rethrow;
    } catch (error) {
      throw ZenomRepositoryException(_safeError(error, 'Evidence upload failed.'));
    }
  }

  Future<DownloadedEvidence> downloadEvidence(String evidenceId) async {
    final session = client.auth.currentSession;
    final accessToken = session?.accessToken;
    if (accessToken == null || accessToken.isEmpty) {
      throw const ZenomRepositoryException('Sign in again before retrieving evidence.');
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
        throw ZenomRepositoryException(stringValue(payload['error'], 'Evidence retrieval failed.'));
      }
      final contentDisposition = response.headers['content-disposition'] ?? '';
      final filename = RegExp(r'filename="([^"]+)"').firstMatch(contentDisposition)?.group(1) ?? 'evidence';
      return DownloadedEvidence(bytes: response.bodyBytes, filename: filename);
    } on ZenomRepositoryException {
      rethrow;
    } catch (error) {
      throw ZenomRepositoryException(_safeError(error, 'Evidence retrieval failed.'));
    }
  }

  JsonMap _decodeResponse(String body) {
    if (body.trim().isEmpty) return <String, dynamic>{};
    try {
      final decoded = jsonDecode(body);
      return decoded is Map ? Map<String, dynamic>.from(decoded) : <String, dynamic>{};
    } catch (_) {
      return <String, dynamic>{};
    }
  }
}
