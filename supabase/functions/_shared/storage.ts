/**
 * Storage provider contracts and consistency-first orchestration.
 *
 * This module has no Supabase or Google SDK imports so it can be tested with
 * deterministic mocks. Edge Functions provide the concrete API clients and
 * server-side OAuth token providers.
 */

export const STORAGE_PROVIDER_IDS = [
  "supabase_storage",
  "google_drive_pro",
  "google_drive_plus",
] as const;

export type StorageProviderId = (typeof STORAGE_PROVIDER_IDS)[number];
export type StorageStatus =
  | "pending_upload"
  | "uploaded"
  | "already_exists"
  | "upload_failed"
  | "reconciliation_required"
  | "deletion_pending"
  | "deleted"
  | "deletion_failed";

export type StorageCapabilities = {
  providerId: StorageProviderId;
  accountId: string;
  status: "ready" | "authorization_required" | "disabled" | "error";
  privateAccess: boolean;
  quotaModel: "independent_account_quota" | "supabase_project_quota";
  reason?: string;
};

export type EvidenceUploadInput = {
  evidenceId: string;
  userId: string;
  caseId: string;
  incidentId?: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  content: Uint8Array;
  providerId: StorageProviderId;
};

export type ProviderObject = {
  providerId: StorageProviderId;
  accountId: string;
  objectRef: string;
  /** Provider-side marker used to prove that a remote object is this evidence record. */
  evidenceId?: string;
  sizeBytes: number;
  mimeType: string;
  sha256: string;
  version?: string | null;
};

export type ProviderDownload = {
  body: Uint8Array;
  mimeType: string;
};

export type StorageOperationResult = {
  status: "uploaded" | "already_exists" | "reconciliation_required";
  evidenceId: string;
  providerId: StorageProviderId;
  accountId: string;
  objectRef: string;
  message: string;
};

export type ReconciliationResult = "consistent" | "missing" | "mismatch" | "repaired" | "unavailable";

export class StorageError extends Error {
  code: string;
  retryable: boolean;
  details?: Record<string, unknown>;

  constructor(
    message: string,
    code: string,
    retryable = false,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "StorageError";
    this.code = code;
    this.retryable = retryable;
    this.details = details;
  }
}

export interface StorageProvider {
  readonly id: StorageProviderId;
  readonly accountId: string;
  capabilities(): Promise<StorageCapabilities> | StorageCapabilities;
  objectRefFor(input: EvidenceUploadInput): string;
  upload(input: EvidenceUploadInput): Promise<ProviderObject>;
  stat(objectRef: string): Promise<ProviderObject | null>;
  download(objectRef: string): Promise<ProviderDownload>;
  delete(objectRef: string): Promise<void>;
  authorizedAccess?(objectRef: string, expiresInSeconds: number): Promise<string>;
}

export type StorageRoute = {
  providerId: StorageProviderId;
  accountId: string;
  enabled: boolean;
  authorized: boolean;
  requiresExternalConsent: boolean;
  privacyPolicyId: string;
};

export type StorageRouteRequest = {
  providerId: StorageProviderId;
  externalProcessingConsent?: boolean;
};

export type StorageRoutingPolicy = {
  defaultProviderId: "supabase_storage";
  externalProviderId: "google_drive_pro" | "google_drive_plus" | null;
  externalEnabled: boolean;
  externalConsentRequired: boolean;
  privacyPolicyId: string;
};

export class StorageRouter {
  private readonly providers: Map<StorageProviderId, StorageProvider>;
  private readonly routes: Map<StorageProviderId, StorageRoute>;

  constructor(providers: StorageProvider[], routes: StorageRoute[]) {
    this.providers = new Map(providers.map((provider) => [provider.id, provider]));
    this.routes = new Map(routes.map((route) => [route.providerId, route]));
  }

  select(request: StorageRouteRequest): StorageProvider {
    const route = this.routes.get(request.providerId);
    const provider = this.providers.get(request.providerId);
    if (!route || !provider) {
      throw new StorageError(
        `Storage provider ${request.providerId} is not configured.`,
        "PROVIDER_NOT_CONFIGURED",
      );
    }
    if (route.accountId !== provider.accountId) {
      throw new StorageError(
        `Storage provider ${request.providerId} is mapped to a different account than its configured route.`,
        "STORAGE_ROUTE_ACCOUNT_MISMATCH",
        true,
      );
    }
    if (!route.enabled) {
      throw new StorageError(
        `Storage provider ${request.providerId} is disabled.`,
        "PROVIDER_DISABLED",
      );
    }
    if (!route.authorized) {
      throw new StorageError(
        `Storage provider ${request.providerId} is not authorized.`,
        "AUTHORIZATION_REQUIRED",
      );
    }
    if (route.requiresExternalConsent && request.externalProcessingConsent !== true) {
      throw new StorageError(
        `Explicit consent is required before sending evidence to ${request.providerId}.`,
        "EXTERNAL_CONSENT_REQUIRED",
      );
    }
    return provider;
  }

  get(providerId: StorageProviderId): StorageProvider {
    const provider = this.providers.get(providerId);
    if (!provider) throw new StorageError("Provider is not configured.", "PROVIDER_NOT_CONFIGURED");
    const route = this.routes.get(providerId);
    if (!route) throw new StorageError(`Storage provider ${providerId} is not configured.`, "PROVIDER_NOT_CONFIGURED");
    if (route.accountId !== provider.accountId) {
      throw new StorageError(
        `Storage provider ${providerId} is mapped to a different account than its configured route.`,
        "STORAGE_ROUTE_ACCOUNT_MISMATCH",
        true,
      );
    }
    // Existing records use their recorded provider/account. Route enablement
    // controls new selection; provider authorization is checked by the
    // provider operation itself so a policy change does not silently rewrite
    // the historical destination of an existing record.
    return provider;
  }

  async capabilities(): Promise<StorageCapabilities[]> {
    return Promise.all(Array.from(this.providers.values()).map((provider) => provider.capabilities()));
  }
}

export type EvidenceStorageMetadata = {
  evidenceId: string;
  userId: string;
  caseId: string;
  incidentId?: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  providerId: StorageProviderId;
  accountId: string;
  objectRef: string;
  status: StorageStatus;
};

export type BeginUploadResult =
  | { kind: "new" | "retry"; record: EvidenceStorageMetadata }
  | { kind: "already_uploaded"; record: EvidenceStorageMetadata }
  | { kind: "conflict"; record: EvidenceStorageMetadata };

export interface StorageMetadataRepository {
  beginUpload(input: EvidenceUploadInput, provider: StorageProvider): Promise<BeginUploadResult>;
  markUploaded(evidenceId: string, object: ProviderObject): Promise<void>;
  markUploadFailed(evidenceId: string, errorCode: string): Promise<void>;
  markReconciliationRequired(evidenceId: string, errorCode: string): Promise<void>;
  beginDelete(evidenceId: string): Promise<EvidenceStorageMetadata>;
  markDeleted(evidenceId: string): Promise<void>;
  markDeleteFailed(evidenceId: string, errorCode: string): Promise<void>;
  get(evidenceId: string): Promise<EvidenceStorageMetadata | null>;
}

export class StorageOrchestrator {
  constructor(
    private readonly router: StorageRouter,
    private readonly metadata: StorageMetadataRepository,
  ) {}

  async upload(
    input: EvidenceUploadInput,
    options: { externalProcessingConsent?: boolean } = {},
  ): Promise<StorageOperationResult> {
    if (input.content.byteLength !== input.sizeBytes) {
      throw new StorageError("File size does not match the upload bytes.", "SIZE_MISMATCH");
    }
    const localDigest = await sha256Hex(input.content);
    if (localDigest !== input.sha256) {
      throw new StorageError("The upload hash does not match the supplied file bytes.", "HASH_MISMATCH");
    }
    const provider = this.router.select({
      providerId: input.providerId,
      externalProcessingConsent: options.externalProcessingConsent,
    });
    const existing = await this.metadata.beginUpload(input, provider);
    if (existing.kind === "conflict") {
      if (existing.record.status === "deleted") {
        throw new StorageError("Deleted evidence cannot be uploaded again under the same evidence record.", "EVIDENCE_DELETED");
      }
      if (["deletion_pending", "deletion_failed"].includes(existing.record.status)) {
        throw new StorageError("Evidence deletion must be reconciled before another upload is attempted.", "EVIDENCE_DELETION_IN_PROGRESS", true);
      }
      throw new StorageError(
        "Evidence ID is already associated with different content or a different account.",
        "EVIDENCE_CONFLICT",
      );
    }
    if (["deleted", "deletion_pending"].includes(existing.record.status)) {
      throw new StorageError(
        existing.record.status === "deleted"
          ? "Deleted evidence cannot be uploaded again under the same evidence record."
          : "Evidence deletion is already in progress; wait for its verified outcome before retrying.",
        existing.record.status === "deleted" ? "EVIDENCE_DELETED" : "EVIDENCE_DELETION_IN_PROGRESS",
      );
    }
    if (existing.kind === "already_uploaded") {
      let remote: ProviderObject;
      try {
        remote = await this.verifyProviderObject(provider, existing.record.objectRef, {
          sha256: existing.record.sha256,
          sizeBytes: existing.record.sizeBytes,
          mimeType: existing.record.mimeType,
        }, "DUPLICATE_PROVIDER_VERIFICATION_FAILED", "duplicate");
      } catch (error) {
        const reason = verificationReason(error);
        await this.safeMarkReconciliation(
          existing.record.evidenceId,
          reason === "missing" ? "PROVIDER_OBJECT_MISSING" : reason === "mismatch" ? "PROVIDER_OBJECT_MISMATCH" : "DUPLICATE_PROVIDER_LOOKUP_FAILED",
        );
        return {
          status: "reconciliation_required",
          evidenceId: existing.record.evidenceId,
          providerId: provider.id,
          accountId: provider.accountId,
          objectRef: existing.record.objectRef,
          message: "Canonical metadata reported a duplicate, but provider lookup failed; reconciliation is required.",
        };
      }
      return {
        status: "already_exists",
        evidenceId: existing.record.evidenceId,
        providerId: provider.id,
        accountId: provider.accountId,
        objectRef: existing.record.objectRef,
        message: "The same evidence has already been verified in the selected provider account.",
      };
    }

    const canonicalInput: EvidenceUploadInput = existing.kind === "retry"
      ? {
          ...input,
          evidenceId: existing.record.evidenceId,
          caseId: existing.record.caseId,
          incidentId: existing.record.incidentId,
          filename: existing.record.filename,
          mimeType: existing.record.mimeType,
          sizeBytes: existing.record.sizeBytes,
          sha256: existing.record.sha256,
          providerId: existing.record.providerId,
        }
      : input;
    const canonicalEvidenceId = canonicalInput.evidenceId;
    let object: ProviderObject;
    try {
      object = await provider.upload(canonicalInput);
      const verified = await this.verifyProviderObject(provider, object.objectRef, canonicalInput, "UPLOAD_VERIFICATION_FAILED", "upload");
      try {
        await this.metadata.markUploaded(canonicalEvidenceId, verified);
      } catch (error) {
        await this.safeMarkReconciliation(canonicalEvidenceId, "METADATA_COMMIT_FAILED");
        return {
          status: "reconciliation_required",
          evidenceId: canonicalEvidenceId,
          providerId: provider.id,
          accountId: provider.accountId,
          objectRef: verified.objectRef,
          message: "The file was verified, but canonical metadata could not be committed; reconciliation is required.",
        };
      }
      return {
        status: "uploaded",
        evidenceId: canonicalEvidenceId,
        providerId: provider.id,
        accountId: provider.accountId,
        objectRef: verified.objectRef,
        message: "Evidence was uploaded and canonical metadata was verified.",
      };
    } catch (error) {
      const storageError = asStorageError(error, "UPLOAD_FAILED");
      try {
        if (["UPLOAD_VERIFICATION_FAILED", "SUPABASE_OBJECT_NOT_VISIBLE"].includes(storageError.code)) {
          await this.metadata.markReconciliationRequired(canonicalEvidenceId, storageError.code);
        } else {
          await this.metadata.markUploadFailed(canonicalEvidenceId, storageError.code);
        }
      } catch (metadataError) {
        await this.safeMarkReconciliation(canonicalEvidenceId, "UPLOAD_AND_METADATA_FAILURE");
        throw new StorageError(
          "Upload and canonical failure state could not both be committed; reconciliation is required.",
          "CONSISTENCY_FAILURE",
          true,
        );
      }
      throw storageError;
    }
  }

  async delete(evidenceId: string): Promise<void> {
    const record = await this.metadata.beginDelete(evidenceId);
    if (record.status === "deleted") return;
    try {
      const provider = this.providerForRecord(record);
      await provider.delete(record.objectRef);
      const stillThere = await provider.stat(record.objectRef);
      if (stillThere) throw new StorageError("Provider object remains after deletion.", "DELETE_VERIFICATION_FAILED", true);
      await this.metadata.markDeleted(evidenceId);
    } catch (error) {
      const storageError = asStorageError(error, "DELETE_FAILED");
      try {
        await this.metadata.markDeleteFailed(evidenceId, storageError.code);
      } catch {
        await this.safeMarkReconciliation(evidenceId, "DELETE_AND_METADATA_FAILURE");
      }
      throw storageError;
    }
  }

  async download(evidenceId: string): Promise<{ body: Uint8Array; filename: string; mimeType: string; sizeBytes: number }> {
    const record = await this.metadata.get(evidenceId);
    if (!record) throw new StorageError("Evidence metadata was not found.", "EVIDENCE_NOT_FOUND");
    if (record.status === "deleted") throw new StorageError("Deleted evidence is not available for retrieval.", "EVIDENCE_DELETED");
    if (record.status === "deletion_pending") throw new StorageError("Evidence deletion is in progress; retrieval is temporarily unavailable.", "EVIDENCE_DELETION_IN_PROGRESS", true);
    const provider = this.providerForRecord(record);
    const downloaded = await this.verifyProviderObject(provider, record.objectRef, {
      sha256: record.sha256,
      sizeBytes: record.sizeBytes,
      mimeType: record.mimeType,
    }, "DOWNLOAD_VERIFICATION_FAILED", "retrieval");
    return {
      body: downloaded.body,
      filename: record.filename,
      mimeType: downloaded.mimeType || record.mimeType,
      sizeBytes: downloaded.sizeBytes,
    };
  }

  async reconcile(evidenceId: string): Promise<ReconciliationResult> {
    const record = await this.metadata.get(evidenceId);
    if (!record) throw new StorageError("Evidence metadata was not found.", "EVIDENCE_NOT_FOUND");
    if (record.status === "deleted") throw new StorageError("Deleted evidence cannot be reconciled.", "EVIDENCE_DELETED");
    if (record.status === "deletion_pending") throw new StorageError("Evidence deletion is in progress; reconcile its deletion outcome first.", "EVIDENCE_DELETION_IN_PROGRESS", true);
    let provider: StorageProvider;
    try {
      provider = this.providerForRecord(record);
    } catch {
      await this.metadata.markReconciliationRequired(evidenceId, "PROVIDER_ACCOUNT_UNAVAILABLE");
      return "unavailable";
    }
    let object: ProviderObject | null;
    try {
      object = await provider.stat(record.objectRef);
    } catch {
      await this.metadata.markReconciliationRequired(evidenceId, "PROVIDER_LOOKUP_FAILED");
      return "unavailable";
    }
    if (!object) {
      await this.metadata.markReconciliationRequired(evidenceId, "PROVIDER_OBJECT_MISSING");
      return "missing";
    }
    let verified: ProviderObject;
    try {
      verified = await this.verifyProviderObject(provider, record.objectRef, {
        sha256: record.sha256,
        sizeBytes: record.sizeBytes,
        mimeType: record.mimeType,
      }, "RECONCILIATION_VERIFICATION_FAILED", "reconciliation");
    } catch (error) {
      const reason = verificationReason(error);
      await this.metadata.markReconciliationRequired(
        evidenceId,
        reason === "missing" ? "PROVIDER_OBJECT_MISSING" : reason === "mismatch" ? "PROVIDER_OBJECT_MISMATCH" : "PROVIDER_VERIFICATION_FAILED",
      );
      return reason === "missing" ? "missing" : reason === "mismatch" ? "mismatch" : "unavailable";
    }
    if (record.status === "uploaded") return "consistent";
    try {
      await this.metadata.markUploaded(evidenceId, verified);
    } catch (error) {
      await this.safeMarkReconciliation(evidenceId, "METADATA_COMMIT_FAILED");
      throw error;
    }
    return "repaired";
  }

  private async verifyProviderObject(
    provider: StorageProvider,
    objectRef: string,
    expected: { sha256: string; sizeBytes: number; mimeType: string },
    failureCode = "UPLOAD_VERIFICATION_FAILED",
    context = "upload",
  ): Promise<ProviderObject & { body: Uint8Array }> {
    let downloaded: ProviderDownload;
    try {
      downloaded = await provider.download(objectRef);
    } catch (error) {
      const providerCode = error instanceof StorageError ? error.code : "provider_download_failed";
      throw new StorageError(`The provider object could not be retrieved for ${context} verification.`, failureCode, true, {
        reason: providerCode.toLowerCase().includes("not_found") ? "missing" : "provider_error",
        providerCode,
      });
    }
    const digest = await sha256Hex(downloaded.body);
    if (downloaded.body.byteLength !== expected.sizeBytes || digest !== expected.sha256) {
      throw new StorageError(`The provider object failed byte-level SHA-256 and size verification during ${context}.`, failureCode, true, { reason: "mismatch" });
    }
    return {
      providerId: provider.id,
      accountId: provider.accountId,
      objectRef,
      sizeBytes: downloaded.body.byteLength,
      mimeType: downloaded.mimeType || expected.mimeType,
      sha256: digest,
      body: downloaded.body,
    };
  }

  private providerForRecord(record: EvidenceStorageMetadata): StorageProvider {
    const provider = this.router.get(record.providerId);
    if (provider.accountId !== record.accountId) {
      throw new StorageError(
        "The recorded storage account is no longer the active account for this provider.",
        "STORAGE_ACCOUNT_CHANGED",
        true,
        { recordedAccountId: record.accountId, activeAccountId: provider.accountId },
      );
    }
    return provider;
  }

  private async safeMarkReconciliation(evidenceId: string, errorCode: string): Promise<void> {
    try { await this.metadata.markReconciliationRequired(evidenceId, errorCode); } catch { /* keep the original failure visible */ }
  }
}

function verificationReason(error: unknown): "missing" | "mismatch" | "provider_error" {
  if (!(error instanceof StorageError)) return "provider_error";
  const reason = error.details?.reason;
  if (reason === "missing" || reason === "mismatch") return reason;
  return "provider_error";
}

function asStorageError(error: unknown, fallbackCode: string): StorageError {
  if (error instanceof StorageError) return error;
  return new StorageError("The storage provider operation failed.", fallbackCode, true);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
}

function safeFilename(filename: string): string {
  const base = filename.replace(/\\/g, "/").split("/").pop() || "evidence.bin";
  const sanitized = base.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 180);
  return sanitized || "evidence.bin";
}

export type SupabaseStorageBucket = {
  upload(path: string, body: Blob, options: { contentType: string; upsert: false; metadata: Record<string, string> }): Promise<{ data: unknown; error: { message: string } | null }>;
  list(path: string, options?: { limit?: number; search?: string }): Promise<{ data: Array<{ name: string; metadata?: Record<string, unknown> }> | null; error: { message: string } | null }>;
  download(path: string): Promise<{ data: Blob | null; error: { message: string } | null }>;
  remove(paths: string[]): Promise<{ data: unknown; error: { message: string } | null }>;
  createSignedUrl(path: string, expiresIn: number): Promise<{ data: { signedUrl: string } | null; error: { message: string } | null }>;
};

export class SupabaseStorageAdapter implements StorageProvider {
  readonly id = "supabase_storage" as const;
  readonly accountId: string;

  constructor(
    private readonly bucket: SupabaseStorageBucket,
    private readonly bucketName: string,
    accountId: string,
  ) { this.accountId = accountId; }

  capabilities(): StorageCapabilities {
    return { providerId: this.id, accountId: this.accountId, status: "ready", privateAccess: true, quotaModel: "supabase_project_quota" };
  }

  objectRefFor(input: EvidenceUploadInput): string {
    return `${input.userId}/${input.caseId}/${input.evidenceId}/${safeFilename(input.filename)}`;
  }

  async upload(input: EvidenceUploadInput): Promise<ProviderObject> {
    const objectRef = this.objectRefFor(input);
    const existing = await this.stat(objectRef);
    if (existing) {
      if (existing.sha256 && existing.sizeBytes && (existing.sha256 !== input.sha256 || existing.sizeBytes !== input.sizeBytes)) {
        throw new StorageError("A different object already occupies this evidence path.", "OBJECT_CONFLICT");
      }
      return { ...existing, sha256: existing.sha256 || input.sha256, sizeBytes: existing.sizeBytes || input.sizeBytes };
    }
    const { error } = await this.bucket.upload(objectRef, new Blob([input.content], { type: input.mimeType }), {
      contentType: input.mimeType,
      upsert: false,
      metadata: { zenomEvidenceId: input.evidenceId, zenomSha256: input.sha256, zenomSizeBytes: String(input.sizeBytes) },
    });
    if (error) throw new StorageError("Supabase Storage upload failed.", "SUPABASE_UPLOAD_FAILED", true);
    const visible = await this.stat(objectRef);
    if (!visible) throw new StorageError("Supabase object was not visible after upload.", "SUPABASE_OBJECT_NOT_VISIBLE", true);
    return { ...visible, sha256: input.sha256, sizeBytes: input.sizeBytes, mimeType: input.mimeType };
  }

  async stat(objectRef: string): Promise<ProviderObject | null> {
    const slash = objectRef.lastIndexOf("/");
    const folder = slash < 0 ? "" : objectRef.slice(0, slash);
    const name = slash < 0 ? objectRef : objectRef.slice(slash + 1);
    const { data, error } = await this.bucket.list(folder, { limit: 100, search: name });
    if (error) throw new StorageError("Supabase Storage metadata lookup failed.", "SUPABASE_STAT_FAILED", true);
    const item = data?.find((candidate) => candidate.name === name);
    if (!item) return null;
    const metadata = item.metadata || {};
    return {
      providerId: this.id,
      accountId: this.accountId,
      objectRef,
      evidenceId: typeof metadata.zenomEvidenceId === "string" ? metadata.zenomEvidenceId : undefined,
      sizeBytes: Number(metadata.size ?? metadata.sizeBytes ?? 0),
      mimeType: String(metadata.mimetype ?? metadata.mimeType ?? "application/octet-stream"),
      sha256: String(metadata.zenomSha256 ?? ""),
      version: String(metadata.etag ?? ""),
    };
  }

  async download(objectRef: string): Promise<ProviderDownload> {
    const { data, error } = await this.bucket.download(objectRef);
    if (error || !data) throw new StorageError("Supabase evidence retrieval failed.", "SUPABASE_DOWNLOAD_FAILED", true);
    return { body: new Uint8Array(await data.arrayBuffer()), mimeType: data.type || "application/octet-stream" };
  }

  async delete(objectRef: string): Promise<void> {
    const { error } = await this.bucket.remove([objectRef]);
    if (error) throw new StorageError("Supabase Storage deletion failed.", "SUPABASE_DELETE_FAILED", true);
  }

  async authorizedAccess(objectRef: string, expiresInSeconds: number): Promise<string> {
    const { data, error } = await this.bucket.createSignedUrl(objectRef, expiresInSeconds);
    if (error || !data?.signedUrl) throw new StorageError("Could not create a temporary private URL.", "SIGNED_URL_FAILED", true);
    return data.signedUrl;
  }
}

export type DriveAuth = {
  status(): Promise<{ authorized: boolean; reason?: string }>;
  accessToken(): Promise<string>;
};

export class UnavailableDriveAuth implements DriveAuth {
  constructor(private readonly reason = "Google Drive OAuth is not configured.") {}
  async status(): Promise<{ authorized: boolean; reason: string }> { return { authorized: false, reason: this.reason }; }
  async accessToken(): Promise<string> { throw new StorageError(this.reason, "AUTHORIZATION_REQUIRED"); }
}

type DriveFile = { id: string; name?: string; size?: string; mimeType?: string; md5Checksum?: string; version?: string; appProperties?: Record<string, string> };

export class GoogleDriveAdapter implements StorageProvider {
  readonly id: "google_drive_pro" | "google_drive_plus";
  readonly accountId: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: { providerId: "google_drive_pro" | "google_drive_plus"; accountId: string; folderId?: string; auth: DriveAuth; fetchImpl?: typeof fetch }) {
    this.id = options.providerId;
    this.accountId = options.accountId;
    this.folderId = options.folderId;
    this.auth = options.auth;
    this.fetchImpl = options.fetchImpl || fetch;
  }

  private readonly auth: DriveAuth;
  private readonly folderId?: string;

  async capabilities(): Promise<StorageCapabilities> {
    const status = await this.auth.status();
    return { providerId: this.id, accountId: this.accountId, status: status.authorized ? "ready" : "authorization_required", privateAccess: true, quotaModel: "independent_account_quota", reason: status.reason };
  }

  objectRefFor(input: EvidenceUploadInput): string { return `drive:${this.id}:${input.evidenceId}`; }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const token = await this.auth.accessToken();
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${token}`);
    if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    const endpoint = path.startsWith("/upload/drive/v3/")
      ? `https://www.googleapis.com${path}`
      : `https://www.googleapis.com/drive/v3${path}`;
    const response = await this.fetchImpl(endpoint, { ...init, headers });
    if (response.status === 401 || response.status === 403) throw new StorageError("Google Drive authorization was rejected.", "AUTHORIZATION_REQUIRED");
    return response;
  }

  private async find(evidenceId: string): Promise<DriveFile | null> {
    const query = encodeURIComponent(`appProperties has { key='zenomEvidenceId' and value='${evidenceId}' } and trashed = false`);
    const response = await this.request(`/files?q=${query}&spaces=drive&fields=files(id,name,size,mimeType,md5Checksum,version,appProperties)&pageSize=10`);
    if (!response.ok) throw new StorageError("Google Drive lookup failed.", "DRIVE_STAT_FAILED", true);
    const body = await response.json() as { files?: DriveFile[] };
    return body.files?.[0] || null;
  }

  async upload(input: EvidenceUploadInput): Promise<ProviderObject> {
    const existing = await this.find(input.evidenceId);
    if (existing) {
      const existingHash = existing.appProperties?.zenomSha256 || "";
      const existingSize = Number(existing.size || existing.appProperties?.zenomSizeBytes || 0);
      if (existingHash && existingSize && (existingHash !== input.sha256 || existingSize !== input.sizeBytes)) {
        throw new StorageError("A different Google Drive object already uses this evidence ID.", "OBJECT_CONFLICT");
      }
      return this.toObject(existing, input.sha256);
    }
    const boundary = `zenom-${crypto.randomUUID()}`;
    const metadata = { name: safeFilename(input.filename), mimeType: input.mimeType, appProperties: { zenomEvidenceId: input.evidenceId, zenomSha256: input.sha256, zenomAccountId: this.accountId, zenomSizeBytes: String(input.sizeBytes) }, ...(this.folderId ? { parents: [this.folderId] } : {}) };
    const bytes = new Uint8Array(input.content);
    const body = new Uint8Array([...new TextEncoder().encode(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${input.mimeType}\r\n\r\n`), ...bytes, ...new TextEncoder().encode(`\r\n--${boundary}--`)]);
    const response = await this.request("/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,size,mimeType,md5Checksum,version,appProperties", { method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body });
    if (!response.ok) throw new StorageError("Google Drive upload failed.", "DRIVE_UPLOAD_FAILED", true);
    const file = await response.json() as DriveFile;
    return this.toObject(file, input.sha256);
  }

  private toObject(file: DriveFile, sha256: string): ProviderObject {
    if (!file.id) throw new StorageError("Google Drive returned no object ID.", "DRIVE_RESPONSE_INVALID", true);
    return {
      providerId: this.id,
      accountId: this.accountId,
      objectRef: `drive:${this.id}:${file.id}`,
      evidenceId: file.appProperties?.zenomEvidenceId,
      sizeBytes: Number(file.size || file.appProperties?.zenomSizeBytes || 0),
      mimeType: file.mimeType || "application/octet-stream",
      sha256: file.appProperties?.zenomSha256 || sha256,
      version: file.version || null,
    };
  }

  async stat(objectRef: string): Promise<ProviderObject | null> {
    const fileId = objectRef.split(":").pop();
    if (!fileId || objectRef.split(":")[1] !== this.id) return null;
    const response = await this.request(`/files/${encodeURIComponent(fileId)}?fields=id,name,size,mimeType,md5Checksum,version,appProperties&supportsAllDrives=true`);
    if (response.status === 404) return null;
    if (!response.ok) throw new StorageError("Google Drive metadata lookup failed.", "DRIVE_STAT_FAILED", true);
    return this.toObject(await response.json() as DriveFile, "");
  }

  async download(objectRef: string): Promise<ProviderDownload> {
    const fileId = objectRef.split(":").pop();
    if (!fileId || objectRef.split(":")[1] !== this.id) throw new StorageError("Object does not belong to this Drive account.", "OBJECT_ACCOUNT_MISMATCH");
    const response = await this.request(`/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, { method: "GET" });
    if (response.status === 404) throw new StorageError("Google Drive evidence object was not found.", "DRIVE_OBJECT_NOT_FOUND");
    if (!response.ok) throw new StorageError("Google Drive evidence retrieval failed.", "DRIVE_DOWNLOAD_FAILED", true);
    return { body: new Uint8Array(await response.arrayBuffer()), mimeType: response.headers.get("content-type") || "application/octet-stream" };
  }

  async delete(objectRef: string): Promise<void> {
    const fileId = objectRef.split(":").pop();
    if (!fileId || objectRef.split(":")[1] !== this.id) throw new StorageError("Object does not belong to this Drive account.", "OBJECT_ACCOUNT_MISMATCH");
    const response = await this.request(`/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`, { method: "DELETE" });
    if (!response.ok && response.status !== 404) throw new StorageError("Google Drive deletion failed.", "DRIVE_DELETE_FAILED", true);
  }
}
