/** Canonical Supabase PostgreSQL metadata repository.
 *
 * All mutations use database RPCs defined in the migration so each state
 * transition is transactional on the canonical metadata side. No OAuth token
 * or provider secret is persisted by this repository.
 */

import {
  EvidenceStorageMetadata,
  EvidenceUploadInput,
  ProviderObject,
  StorageError,
  StorageMetadataRepository,
  StorageProvider,
} from "./storage.ts";

type SupabaseDb = {
  rpc(name: string, args: Record<string, unknown>): Promise<{ data: unknown; error: { message: string } | null }>;
  from(table: string): { select(columns: string): { eq(column: string, value: string): { maybeSingle(): Promise<{ data: unknown; error: { message: string } | null }> } } };
};

export class SupabaseMetadataRepository implements StorageMetadataRepository {
  constructor(private readonly db: SupabaseDb) {}

  async beginUpload(input: EvidenceUploadInput, provider: StorageProvider) {
    const objectRef = provider.objectRefFor(input);
    const data = await this.rpc("zenom_begin_evidence_upload", {
      p_evidence_id: input.evidenceId,
      p_user_id: input.userId,
      p_case_id: input.caseId,
      p_incident_id: input.incidentId || null,
      p_filename: input.filename,
      p_mime_type: input.mimeType,
      p_size_bytes: input.sizeBytes,
      p_sha256: input.sha256,
      p_provider_id: provider.id,
      p_storage_account_id: provider.accountId,
      p_object_ref: objectRef,
    });
    const result = (Array.isArray(data) ? data[0] : data) as Record<string, unknown>;
    if (!result || typeof result.kind !== "string") throw new StorageError("Metadata begin response was invalid.", "METADATA_RESPONSE_INVALID");
    return { kind: result.kind, record: toRecord(result) } as any;
  }

  async markUploaded(evidenceId: string, object: ProviderObject): Promise<void> {
    await this.rpc("zenom_mark_evidence_uploaded", {
      p_evidence_id: evidenceId,
      p_provider_id: object.providerId,
      p_storage_account_id: object.accountId,
      p_object_ref: object.objectRef,
      p_size_bytes: object.sizeBytes,
      p_mime_type: object.mimeType,
      p_sha256: object.sha256,
      p_version: object.version || null,
    });
  }

  async markUploadFailed(evidenceId: string, errorCode: string): Promise<void> {
    await this.rpc("zenom_mark_evidence_upload_failed", { p_evidence_id: evidenceId, p_error_code: errorCode });
  }

  async markReconciliationRequired(evidenceId: string, errorCode: string): Promise<void> {
    await this.rpc("zenom_mark_evidence_reconciliation_required", { p_evidence_id: evidenceId, p_error_code: errorCode });
  }

  async beginDelete(evidenceId: string): Promise<EvidenceStorageMetadata> {
    const data = await this.rpc("zenom_begin_evidence_delete", { p_evidence_id: evidenceId });
    return toRecord((Array.isArray(data) ? data[0] : data) as Record<string, unknown>);
  }

  async markDeleted(evidenceId: string): Promise<void> {
    await this.rpc("zenom_mark_evidence_deleted", { p_evidence_id: evidenceId });
  }

  async markDeleteFailed(evidenceId: string, errorCode: string): Promise<void> {
    await this.rpc("zenom_mark_evidence_delete_failed", { p_evidence_id: evidenceId, p_error_code: errorCode });
  }

  async get(evidenceId: string): Promise<EvidenceStorageMetadata | null> {
    const { data, error } = await this.db.from("evidence").select("evidence_id,owner_id,case_id,incident_id,original_filename,mime_type,size_bytes,sha256,storage_status,evidence_storage_objects(storage_provider_id,storage_account_id,provider_object_ref,provider_object_version)").eq("evidence_id", evidenceId).maybeSingle();
    if (error) throw new StorageError("Canonical evidence metadata lookup failed.", "METADATA_LOOKUP_FAILED", true);
    return data ? toRecord(data as Record<string, unknown>) : null;
  }

  private async rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
    const { data, error } = await this.db.rpc(name, args);
    if (error) throw new StorageError("Canonical storage metadata operation failed.", "METADATA_OPERATION_FAILED", true, { operation: name });
    return data;
  }
}

function toRecord(row: Record<string, unknown>): EvidenceStorageMetadata {
  const nested = Array.isArray(row.evidence_storage_objects)
    ? row.evidence_storage_objects[0]
    : row.evidence_storage_objects;
  const object = nested && typeof nested === "object" ? nested as Record<string, unknown> : row;
  return {
    evidenceId: String(row.evidence_id),
    userId: String(row.owner_id),
    caseId: String(row.case_id),
    incidentId: row.incident_id ? String(row.incident_id) : null,
    filename: String(row.original_filename),
    mimeType: String(row.mime_type),
    sizeBytes: Number(row.size_bytes),
    sha256: String(row.sha256),
    providerId: String(object.storage_provider_id) as EvidenceStorageMetadata["providerId"],
    accountId: String(object.storage_account_id),
    objectRef: String(object.provider_object_ref),
    status: String(row.storage_status) as EvidenceStorageMetadata["status"],
  };
}
