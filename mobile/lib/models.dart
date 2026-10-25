typedef JsonMap = Map<String, dynamic>;

String stringValue(dynamic value, [String fallback = '']) {
  return value is String ? value : fallback;
}

String? nullableString(dynamic value) {
  final result = stringValue(value).trim();
  return result.isEmpty ? null : result;
}

DateTime? dateValue(dynamic value) {
  final text = nullableString(value);
  return text == null ? null : DateTime.tryParse(text);
}

JsonMap mapValue(dynamic value) {
  return value is Map ? Map<String, dynamic>.from(value) : <String, dynamic>{};
}

List<JsonMap> mapList(dynamic value) {
  if (value is! List) return const <JsonMap>[];
  return value
      .whereType<Map>()
      .map((item) => Map<String, dynamic>.from(item))
      .toList();
}

class CaseRecord {
  const CaseRecord({
    required this.id,
    required this.ownerId,
    required this.title,
    required this.description,
    this.createdAt,
    this.updatedAt,
  });

  final String id;
  final String ownerId;
  final String title;
  final String description;
  final DateTime? createdAt;
  final DateTime? updatedAt;

  factory CaseRecord.fromJson(JsonMap json) => CaseRecord(
        id: stringValue(json['id']),
        ownerId: stringValue(json['owner_id']),
        title: stringValue(json['title'], 'Untitled case'),
        description: stringValue(json['description']),
        createdAt: dateValue(json['created_at']),
        updatedAt: dateValue(json['updated_at']),
      );
}

class IncidentRecord {
  const IncidentRecord({
    required this.id,
    required this.caseId,
    required this.title,
    required this.description,
    required this.occurrenceCertainty,
    this.occurredAt,
    this.createdAt,
  });

  final String id;
  final String caseId;
  final String title;
  final String description;
  final String occurrenceCertainty;
  final DateTime? occurredAt;
  final DateTime? createdAt;

  factory IncidentRecord.fromJson(JsonMap json) => IncidentRecord(
        id: stringValue(json['id']),
        caseId: stringValue(json['case_id']),
        title: stringValue(json['title'], 'Untitled incident'),
        description: stringValue(json['description']),
        occurrenceCertainty:
            stringValue(json['occurrence_certainty'], 'uncertain'),
        occurredAt: dateValue(json['occurred_at']),
        createdAt: dateValue(json['created_at']),
      );
}

class TimelineEventRecord {
  const TimelineEventRecord({
    required this.id,
    required this.caseId,
    required this.label,
    required this.certainty,
    required this.provenance,
    this.incidentId,
    this.happenedAt,
    this.createdAt,
  });

  final String id;
  final String caseId;
  final String? incidentId;
  final String label;
  final DateTime? happenedAt;
  final String certainty;
  final JsonMap provenance;
  final DateTime? createdAt;

  factory TimelineEventRecord.fromJson(JsonMap json) => TimelineEventRecord(
        id: stringValue(json['id']),
        caseId: stringValue(json['case_id']),
        incidentId: nullableString(json['incident_id']),
        label: stringValue(json['label'], 'Untitled event'),
        happenedAt: dateValue(json['happened_at']),
        certainty: stringValue(json['certainty'], 'uncertain'),
        provenance: mapValue(json['provenance']),
        createdAt: dateValue(json['created_at']),
      );
}

class EvidenceStorageObject {
  const EvidenceStorageObject({
    required this.storageProviderId,
    required this.storageAccountId,
    required this.providerObjectRef,
    this.providerObjectVersion,
    this.objectMimeType,
    this.objectSizeBytes,
    this.objectSha256,
  });

  final String storageProviderId;
  final String storageAccountId;
  final String providerObjectRef;
  final String? providerObjectVersion;
  final String? objectMimeType;
  final int? objectSizeBytes;
  final String? objectSha256;

  factory EvidenceStorageObject.fromJson(JsonMap json) => EvidenceStorageObject(
        storageProviderId: stringValue(json['storage_provider_id']),
        storageAccountId: stringValue(json['storage_account_id']),
        providerObjectRef: stringValue(json['provider_object_ref']),
        providerObjectVersion: nullableString(json['provider_object_version']),
        objectMimeType: nullableString(json['object_mime_type']),
        objectSizeBytes: (json['object_size_bytes'] as num?)?.toInt(),
        objectSha256: nullableString(json['object_sha256']),
      );
}

class EvidenceRecord {
  const EvidenceRecord({
    required this.evidenceId,
    required this.ownerId,
    required this.caseId,
    required this.originalFilename,
    required this.mimeType,
    required this.sizeBytes,
    required this.sha256,
    required this.processingStatus,
    required this.reviewStatus,
    required this.storageStatus,
    this.incidentId,
    this.eventTime,
    this.importedAt,
    this.deletedAt,
    this.createdAt,
    this.storageObject,
  });

  final String evidenceId;
  final String ownerId;
  final String caseId;
  final String? incidentId;
  final String originalFilename;
  final String mimeType;
  final int sizeBytes;
  final String sha256;
  final String processingStatus;
  final String reviewStatus;
  final String storageStatus;
  final DateTime? eventTime;
  final DateTime? importedAt;
  final DateTime? deletedAt;
  final DateTime? createdAt;
  final EvidenceStorageObject? storageObject;

  factory EvidenceRecord.fromJson(JsonMap json) {
    final rawObject = json['evidence_storage_objects'];
    final objectMap = rawObject is List
        ? (rawObject.whereType<Map>().isEmpty
            ? null
            : Map<String, dynamic>.from(rawObject.whereType<Map>().first))
        : rawObject is Map
            ? Map<String, dynamic>.from(rawObject)
            : null;
    return EvidenceRecord(
      evidenceId: stringValue(json['evidence_id']),
      ownerId: stringValue(json['owner_id']),
      caseId: stringValue(json['case_id']),
      incidentId: nullableString(json['incident_id']),
      originalFilename: stringValue(json['original_filename'], 'evidence'),
      mimeType: stringValue(json['mime_type'], 'application/octet-stream'),
      sizeBytes: (json['size_bytes'] as num?)?.toInt() ?? 0,
      sha256: stringValue(json['sha256']),
      processingStatus:
          stringValue(json['processing_status'], 'user_review_required'),
      reviewStatus: stringValue(json['review_status'], 'user_review_required'),
      storageStatus: stringValue(json['storage_status'], 'pending_upload'),
      eventTime: dateValue(json['event_time']),
      importedAt: dateValue(json['imported_at']),
      deletedAt: dateValue(json['deleted_at']),
      createdAt: dateValue(json['created_at']),
      storageObject:
          objectMap == null ? null : EvidenceStorageObject.fromJson(objectMap),
    );
  }
}

class WorkspaceData {
  const WorkspaceData({
    required this.cases,
    required this.incidents,
    required this.timeline,
    required this.evidence,
  });

  const WorkspaceData.empty()
      : cases = const <CaseRecord>[],
        incidents = const <IncidentRecord>[],
        timeline = const <TimelineEventRecord>[],
        evidence = const <EvidenceRecord>[];

  final List<CaseRecord> cases;
  final List<IncidentRecord> incidents;
  final List<TimelineEventRecord> timeline;
  final List<EvidenceRecord> evidence;

  factory WorkspaceData.fromJson(JsonMap json) => WorkspaceData(
        cases: mapList(json['cases']).map(CaseRecord.fromJson).toList(),
        incidents:
            mapList(json['incidents']).map(IncidentRecord.fromJson).toList(),
        timeline: mapList(json['timeline'])
            .map(TimelineEventRecord.fromJson)
            .toList(),
        evidence:
            mapList(json['evidence']).map(EvidenceRecord.fromJson).toList(),
      );
}

class CaseDetail {
  const CaseDetail(
      {required this.caseRecord,
      required this.incidents,
      required this.timeline,
      required this.evidence});

  final CaseRecord caseRecord;
  final List<IncidentRecord> incidents;
  final List<TimelineEventRecord> timeline;
  final List<EvidenceRecord> evidence;

  factory CaseDetail.fromJson(JsonMap json) => CaseDetail(
        caseRecord: CaseRecord.fromJson(mapValue(json['case'])),
        incidents:
            mapList(json['incidents']).map(IncidentRecord.fromJson).toList(),
        timeline: mapList(json['timeline'])
            .map(TimelineEventRecord.fromJson)
            .toList(),
        evidence:
            mapList(json['evidence']).map(EvidenceRecord.fromJson).toList(),
      );
}

class EvidenceActionResult {
  const EvidenceActionResult(
      {required this.evidenceId, required this.status, required this.message});

  final String evidenceId;
  final String status;
  final String message;

  factory EvidenceActionResult.fromJson(JsonMap json) => EvidenceActionResult(
        evidenceId: stringValue(json['evidenceId']),
        status: stringValue(json['status']),
        message: stringValue(json['message']),
      );
}

class EvidenceUploadResult {
  const EvidenceUploadResult({
    required this.status,
    this.message,
    this.evidenceId,
    this.sha256,
    this.sizeBytes,
    this.routingPolicy,
  });

  final String status;
  final String? message;
  final String? evidenceId;
  final String? sha256;
  final int? sizeBytes;
  final String? routingPolicy;

  factory EvidenceUploadResult.fromJson(JsonMap json) => EvidenceUploadResult(
        status: stringValue(json['status']),
        message: nullableString(json['message']),
        evidenceId: nullableString(json['evidenceId']),
        sha256: nullableString(json['sha256']),
        sizeBytes: (json['sizeBytes'] as num?)?.toInt(),
        routingPolicy: nullableString(json['routingPolicy']),
      );
}

class AdminCapability {
  const AdminCapability({required this.id, required this.allowed, this.reason});

  final String id;
  final bool allowed;
  final String? reason;

  factory AdminCapability.fromJson(JsonMap json) => AdminCapability(
        id: stringValue(json['id'], 'storage_admin'),
        allowed: json['allowed'] == true,
        reason: nullableString(json['reason']),
      );
}

class StorageProviderCapability {
  const StorageProviderCapability({
    required this.id,
    required this.status,
    this.accountId,
    this.privateAccess,
    this.quotaModel,
    this.reason,
  });

  final String id;
  final String status;
  final String? accountId;
  final bool? privateAccess;
  final String? quotaModel;
  final String? reason;

  factory StorageProviderCapability.fromJson(JsonMap json) =>
      StorageProviderCapability(
        id: stringValue(json['id']),
        status: stringValue(json['status']),
        accountId: nullableString(json['accountId']),
        privateAccess: json['privateAccess'] is bool
            ? json['privateAccess'] as bool
            : null,
        quotaModel: nullableString(json['quotaModel']),
        reason: nullableString(json['reason']),
      );
}

class ExternalRoutingStatus {
  const ExternalRoutingStatus({
    required this.enabledByPolicy,
    required this.consentRequired,
    required this.status,
    this.providerId,
    this.reason,
    this.privacyPolicyId,
  });

  final bool enabledByPolicy;
  final bool consentRequired;
  final String status;
  final String? providerId;
  final String? reason;
  final String? privacyPolicyId;

  factory ExternalRoutingStatus.fromJson(JsonMap json) => ExternalRoutingStatus(
        enabledByPolicy: json['enabledByPolicy'] == true,
        consentRequired: json['consentRequired'] != false,
        status: stringValue(json['status'], 'not_configured'),
        providerId: nullableString(json['providerId']),
        reason: nullableString(json['reason']),
        privacyPolicyId: nullableString(json['privacyPolicyId']),
      );
}

class StorageStatus {
  const StorageStatus({
    this.adminCapability,
    this.defaultStorage,
    required this.externalRouting,
    required this.providers,
  });

  final AdminCapability? adminCapability;
  final StorageProviderCapability? defaultStorage;
  final ExternalRoutingStatus externalRouting;
  final List<StorageProviderCapability> providers;

  factory StorageStatus.fromJson(JsonMap json) {
    final defaultStorage = json['defaultStorage'];
    return StorageStatus(
      adminCapability: json['adminCapability'] is Map
          ? AdminCapability.fromJson(mapValue(json['adminCapability']))
          : null,
      defaultStorage: defaultStorage is Map
          ? StorageProviderCapability.fromJson(mapValue(defaultStorage))
          : null,
      externalRouting:
          ExternalRoutingStatus.fromJson(mapValue(json['externalRouting'])),
      providers: mapList(json['providers'])
          .map(StorageProviderCapability.fromJson)
          .toList(),
    );
  }
}

class LegalTriage {
  const LegalTriage(
      {required this.blocked, required this.decision, this.message});

  final bool blocked;
  final String decision;
  final String? message;

  factory LegalTriage.fromJson(JsonMap json) => LegalTriage(
        blocked: json['blocked'] == true,
        decision: stringValue(json['decision']),
        message: nullableString(json['message']),
      );
}

class LegalClaim {
  const LegalClaim({required this.text, required this.citationChunkIds});

  final String text;
  final List<String> citationChunkIds;

  factory LegalClaim.fromJson(JsonMap json) => LegalClaim(
        text: stringValue(json['text']),
        citationChunkIds: (json['citation_chunk_ids'] is List)
            ? (json['citation_chunk_ids'] as List).whereType<String>().toList()
            : const <String>[],
      );
}

class LegalAnswer {
  const LegalAnswer({required this.status, this.text, required this.claims});

  final String status;
  final String? text;
  final List<LegalClaim> claims;

  factory LegalAnswer.fromJson(JsonMap json) => LegalAnswer(
        status: stringValue(json['status'], 'unavailable'),
        text: nullableString(json['text']),
        claims: mapList(json['claims']).map(LegalClaim.fromJson).toList(),
      );
}

class LegalCitation {
  const LegalCitation({
    required this.citationId,
    required this.chunkId,
    required this.title,
    required this.section,
    required this.sourceUrl,
    required this.publisher,
    required this.quote,
    this.page,
    this.documentType,
  });

  final String citationId;
  final String chunkId;
  final String title;
  final String section;
  final String sourceUrl;
  final String publisher;
  final String quote;
  final String? page;
  final String? documentType;

  factory LegalCitation.fromJson(JsonMap json) => LegalCitation(
        citationId: stringValue(json['citation_id']),
        chunkId: stringValue(json['chunk_id']),
        title: stringValue(json['title'], 'Source'),
        section: stringValue(json['section'], 'Source passage'),
        sourceUrl: stringValue(json['source_url']),
        publisher: stringValue(json['publisher']),
        quote: stringValue(json['quote']),
        page: nullableString(json['page']),
        documentType: nullableString(json['document_type']),
      );
}

class LegalRetrieval {
  const LegalRetrieval(
      {required this.status,
      this.count,
      this.embeddingProvider,
      this.embeddingModel});

  final String status;
  final int? count;
  final String? embeddingProvider;
  final String? embeddingModel;

  factory LegalRetrieval.fromJson(JsonMap json) => LegalRetrieval(
        status: stringValue(json['status'], 'unknown'),
        count: (json['count'] as num?)?.toInt(),
        embeddingProvider: nullableString(json['embedding_provider']),
        embeddingModel: nullableString(json['embedding_model']),
      );
}

class LegalNavigatorResult {
  const LegalNavigatorResult({
    required this.query,
    required this.triage,
    required this.answer,
    required this.citations,
    required this.retrieval,
    required this.warnings,
  });

  final String query;
  final LegalTriage triage;
  final LegalAnswer answer;
  final List<LegalCitation> citations;
  final LegalRetrieval retrieval;
  final List<String> warnings;

  factory LegalNavigatorResult.fromJson(JsonMap json) => LegalNavigatorResult(
        query: stringValue(json['query']),
        triage: LegalTriage.fromJson(mapValue(json['triage'])),
        answer: LegalAnswer.fromJson(mapValue(json['answer'])),
        citations:
            mapList(json['citations']).map(LegalCitation.fromJson).toList(),
        retrieval: LegalRetrieval.fromJson(mapValue(json['retrieval'])),
        warnings: (json['warnings'] is List)
            ? (json['warnings'] as List).whereType<String>().toList()
            : const <String>[],
      );
}

class TrustedContact {
  const TrustedContact({
    required this.id,
    required this.name,
    required this.relationship,
    this.email,
    required this.phone,
    required this.status,
    required this.state,
    required this.phoneVerified,
    required this.phoneVerificationStatus,
    required this.recipientLinked,
    required this.recipientMatched,
    this.acceptedAt,
    this.invitation,
  });

  final String id;
  final String name;
  final String relationship;
  final String? email;
  final String phone;
  final String status;
  final String state;
  final bool phoneVerified;
  final String phoneVerificationStatus;
  final bool recipientLinked;
  final bool recipientMatched;
  final DateTime? acceptedAt;
  final JsonMap? invitation;

  factory TrustedContact.fromJson(JsonMap json) => TrustedContact(
        id: stringValue(json['id']),
        name: stringValue(json['name'], 'Trusted contact'),
        relationship: stringValue(json['relationship']),
        email: nullableString(json['email']),
        phone: stringValue(json['phone']),
        status: stringValue(json['status'], 'pending'),
        state:
            stringValue(json['state'], stringValue(json['status'], 'pending')),
        phoneVerified: json['phoneVerified'] == true,
        phoneVerificationStatus:
            stringValue(json['phoneVerificationStatus'], 'not_provided'),
        recipientLinked: json['recipientLinked'] == true,
        recipientMatched: json['recipientMatched'] == true,
        acceptedAt: dateValue(json['acceptedAt']),
        invitation:
            json['invitation'] is Map ? mapValue(json['invitation']) : null,
      );
}

class IncomingTrustedRequest {
  const IncomingTrustedRequest({
    required this.id,
    required this.name,
    required this.relationship,
    required this.recipientLinked,
  });

  final String id;
  final String name;
  final String relationship;
  final bool recipientLinked;

  factory IncomingTrustedRequest.fromJson(JsonMap json) =>
      IncomingTrustedRequest(
        id: stringValue(json['id']),
        name: stringValue(json['name'], 'Trusted Circle contact'),
        relationship: stringValue(json['relationship']),
        recipientLinked: json['recipientLinked'] == true,
      );
}

class SecurityStatus {
  const SecurityStatus({
    required this.pinConfigured,
    required this.trustedContactCount,
    required this.setupComplete,
    required this.locationConsent,
    required this.locked,
    required this.recipientOnly,
    required this.contacts,
    this.incomingRequests = const <IncomingTrustedRequest>[],
    this.recovery,
  });

  final bool pinConfigured;
  final int trustedContactCount;
  final bool setupComplete;
  final bool locationConsent;
  final bool locked;
  final bool recipientOnly;
  final List<TrustedContact> contacts;
  final List<IncomingTrustedRequest> incomingRequests;
  final RecoveryStatus? recovery;

  factory SecurityStatus.fromJson(JsonMap json) => SecurityStatus(
        pinConfigured: json['pinConfigured'] == true,
        trustedContactCount:
            (json['trustedContactCount'] as num?)?.toInt() ?? 0,
        setupComplete: json['setupComplete'] == true,
        locationConsent: json['locationConsent'] == true,
        locked: json['locked'] == true,
        recipientOnly: json['recipientOnly'] == true,
        contacts:
            mapList(json['contacts']).map(TrustedContact.fromJson).toList(),
        incomingRequests: mapList(json['incomingRequests'])
            .map(IncomingTrustedRequest.fromJson)
            .where((item) => item.id.isNotEmpty)
            .toList(),
        recovery: RecoveryStatus.maybeFromJson(json['recovery']),
      );
}

class RecoveryStatus {
  const RecoveryStatus({
    required this.status,
    required this.message,
    this.retryable = false,
    this.expiresAt,
    this.errorCode,
  });

  final String status;
  final String message;
  final bool retryable;
  final DateTime? expiresAt;
  final String? errorCode;

  bool get codeMayHaveBeenSent => status == 'code_sent';

  static RecoveryStatus? maybeFromJson(dynamic value) {
    if (value is! Map) return null;
    final json = mapValue(value);
    final status = stringValue(json['status']);
    if (status.isEmpty) return null;
    return RecoveryStatus(
      status: status,
      message: stringValue(json['message'], 'Recovery status: $status.'),
      retryable: json['retryable'] == true,
      expiresAt: dateValue(json['expiresAt']),
      errorCode: nullableString(json['errorCode']),
    );
  }
}

class EmergencyTriggerResult {
  const EmergencyTriggerResult({
    this.eventId,
    required this.alertStatus,
    required this.notifiedRecipientCount,
    this.recovery,
  });

  final String? eventId;
  final String alertStatus;
  final int notifiedRecipientCount;
  final RecoveryStatus? recovery;

  bool get recorded => eventId != null;

  factory EmergencyTriggerResult.fromJson(JsonMap json) =>
      EmergencyTriggerResult(
        eventId: nullableString(json['eventId']),
        alertStatus: stringValue(json['alertStatus']),
        notifiedRecipientCount:
            (json['notifiedRecipientCount'] as num?)?.toInt() ?? 0,
        recovery: RecoveryStatus.maybeFromJson(json['recovery']),
      );
}

class PinVerificationResult {
  const PinVerificationResult(
      {required this.status,
      this.eventId,
      this.appUnlockToken,
      this.locked = false,
      this.recovery});

  final String status;
  final String? eventId;
  final String? appUnlockToken;
  final bool locked;
  final RecoveryStatus? recovery;

  bool get succeeded => status == 'success';

  factory PinVerificationResult.fromJson(JsonMap json) => PinVerificationResult(
        status: stringValue(json['status']),
        eventId: nullableString(json['eventId']),
        appUnlockToken: nullableString(json['appUnlockToken']),
        locked: json['locked'] == true,
        recovery: RecoveryStatus.maybeFromJson(json['recovery']),
      );
}

class DriveAuthorization {
  const DriveAuthorization(
      {required this.provider, required this.authorizationUrl, this.expiresAt});

  final String provider;
  final String authorizationUrl;
  final DateTime? expiresAt;

  factory DriveAuthorization.fromJson(JsonMap json) => DriveAuthorization(
        provider: stringValue(json['provider']),
        authorizationUrl: stringValue(json['authorizationUrl']),
        expiresAt: dateValue(json['expiresAt']),
      );
}

class DownloadedEvidence {
  const DownloadedEvidence({required this.bytes, required this.filename});

  final List<int> bytes;
  final String filename;
}
