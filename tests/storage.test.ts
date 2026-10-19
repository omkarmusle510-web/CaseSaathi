import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GoogleDriveAdapter,
  StorageError,
  StorageOrchestrator,
  StorageRouter,
  SupabaseStorageAdapter,
  UnavailableDriveAuth,
  type BeginUploadResult,
  type EvidenceStorageMetadata,
  type EvidenceUploadInput,
  type ProviderObject,
  type StorageCapabilities,
  type StorageMetadataRepository,
  type StorageProvider,
} from "../supabase/functions/_shared/storage.ts";

const baseInput = (providerId: EvidenceUploadInput["providerId"] = "supabase_storage"): EvidenceUploadInput => ({
  evidenceId: "9a4a8d6d-4b8d-4c58-82e0-9e4b0bfe2d5b",
  userId: "11111111-1111-4111-8111-111111111111",
  caseId: "22222222-2222-4222-8222-222222222222",
  incidentId: null,
  filename: "synthetic-note.txt",
  mimeType: "text/plain",
  sizeBytes: 14,
  sha256: "13fc162e2eb9ef54ddafdab5ce3d4de38a714b536860180741cbdb0b2e6a5b6b",
  content: new TextEncoder().encode("synthetic data"),
  providerId,
});

class FakeProvider implements StorageProvider {
  readonly id: StorageProvider["id"];
  readonly accountId: string;
  objects = new Map<string, ProviderObject>();
  bodies = new Map<string, Uint8Array>();
  failUpload = false;
  failDelete = false;
  constructor(id: StorageProvider["id"], accountId = `${id}-account`) { this.id = id; this.accountId = accountId; }
  capabilities(): StorageCapabilities { return { providerId: this.id, accountId: this.accountId, status: "ready", privateAccess: true, quotaModel: this.id === "supabase_storage" ? "supabase_project_quota" : "independent_account_quota" }; }
  objectRefFor(input: EvidenceUploadInput): string { return `${this.id}/${input.userId}/${input.caseId}/${input.evidenceId}/${input.filename}`; }
  async upload(input: EvidenceUploadInput): Promise<ProviderObject> {
    if (this.failUpload) throw new StorageError("synthetic provider failure", "SYNTHETIC_UPLOAD_FAILED", true);
    const object = { providerId: this.id, accountId: this.accountId, objectRef: this.objectRefFor(input), sizeBytes: input.sizeBytes, mimeType: input.mimeType, sha256: input.sha256, version: "1" };
    this.objects.set(object.objectRef, object);
    this.bodies.set(object.objectRef, new Uint8Array(input.content));
    return object;
  }
  async stat(objectRef: string): Promise<ProviderObject | null> { return this.objects.get(objectRef) || null; }
  async download(objectRef: string) {
    const body = this.bodies.get(objectRef);
    if (!body) throw new StorageError("synthetic object missing", "SYNTHETIC_OBJECT_NOT_FOUND");
    return { body: new Uint8Array(body), mimeType: "text/plain" };
  }
  async delete(objectRef: string): Promise<void> { if (this.failDelete) throw new StorageError("synthetic delete failure", "SYNTHETIC_DELETE_FAILED", true); this.objects.delete(objectRef); this.bodies.delete(objectRef); }
}

class FakeMetadata implements StorageMetadataRepository {
  records = new Map<string, EvidenceStorageMetadata>();
  markUploadedFailure = false;
  markFailedFailure = false;
  reconciliation: string[] = [];
  async beginUpload(input: EvidenceUploadInput, provider: StorageProvider): Promise<BeginUploadResult> {
    const current = this.records.get(input.evidenceId);
    const fingerprint = [...this.records.values()].find((record) =>
      record.userId === input.userId
      && record.caseId === input.caseId
      && record.sha256 === input.sha256
      && record.sizeBytes === input.sizeBytes
      && record.providerId === provider.id
      && record.accountId === provider.accountId
      && ["pending_upload", "upload_failed", "reconciliation_required"].includes(record.status));
    if (fingerprint) {
      fingerprint.status = "pending_upload";
      return { kind: "retry", record: fingerprint };
    }
    if (!current) {
      const record: EvidenceStorageMetadata = { evidenceId: input.evidenceId, userId: input.userId, caseId: input.caseId, incidentId: input.incidentId, filename: input.filename, mimeType: input.mimeType, sizeBytes: input.sizeBytes, sha256: input.sha256, providerId: provider.id, accountId: provider.accountId, objectRef: provider.objectRefFor(input), status: "pending_upload" };
      this.records.set(input.evidenceId, record); return { kind: "new", record };
    }
    if (current.sha256 !== input.sha256 || current.providerId !== provider.id || current.accountId !== provider.accountId) return { kind: "conflict", record: current };
    if (current.status === "uploaded") return { kind: "already_uploaded", record: current };
    return { kind: "retry", record: current };
  }
  async markUploaded(id: string, object: ProviderObject) { if (this.markUploadedFailure) throw new Error("db down"); const record = this.records.get(id)!; Object.assign(record, { status: "uploaded", objectRef: object.objectRef, providerId: object.providerId, accountId: object.accountId }); }
  async markUploadFailed(id: string, code: string) { if (this.markFailedFailure) throw new Error("db down"); this.records.get(id)!.status = "upload_failed"; this.reconciliation.push(`${id}:${code}`); }
  async markReconciliationRequired(id: string, code: string) { this.records.get(id)!.status = "reconciliation_required"; this.reconciliation.push(`${id}:${code}`); }
  async beginDelete(id: string) { const record = this.records.get(id)!; if (record.status !== "deleted" && record.status !== "deletion_pending") record.status = "deletion_pending"; return record; }
  async markDeleted(id: string) { this.records.get(id)!.status = "deleted"; }
  async markDeleteFailed(id: string) { this.records.get(id)!.status = "deletion_failed"; }
  async get(id: string) { return this.records.get(id) || null; }
}

function routerFor(provider: FakeProvider, consent = false) {
  return new StorageRouter([provider], [{ providerId: provider.id, accountId: provider.accountId, enabled: true, authorized: true, requiresExternalConsent: provider.id !== "supabase_storage", privacyPolicyId: "synthetic" }]);
}

test("routes only to the explicitly selected provider and never silently fails over", async () => {
  const supabase = new FakeProvider("supabase_storage");
  const pro = new FakeProvider("google_drive_pro");
  const router = new StorageRouter([supabase, pro], [
    { providerId: "supabase_storage", accountId: supabase.accountId, enabled: true, authorized: true, requiresExternalConsent: false, privacyPolicyId: "private" },
    { providerId: "google_drive_pro", accountId: pro.accountId, enabled: true, authorized: false, requiresExternalConsent: true, privacyPolicyId: "external" },
  ]);
  assert.throws(() => router.select({ providerId: "google_drive_pro", externalProcessingConsent: true }), /not authorized/);
  assert.equal(router.select({ providerId: "supabase_storage" }), supabase);
  assert.notEqual(supabase.accountId, pro.accountId);
});

test("authorized external Drive routes still require explicit per-upload consent", () => {
  const pro = new FakeProvider("google_drive_pro");
  const router = new StorageRouter([pro], [{ providerId: "google_drive_pro", accountId: pro.accountId, enabled: true, authorized: true, requiresExternalConsent: true, privacyPolicyId: "external" }]);
  assert.throws(() => router.select({ providerId: "google_drive_pro", externalProcessingConsent: false }), /consent/);
  assert.equal(router.select({ providerId: "google_drive_pro", externalProcessingConsent: true }), pro);
});

test("uploads, verifies provider content, and commits canonical metadata before success", async () => {
  const provider = new FakeProvider("supabase_storage");
  const metadata = new FakeMetadata();
  const operation = new StorageOrchestrator(routerFor(provider), metadata);
  const result = await operation.upload(baseInput());
  assert.equal(result.status, "uploaded");
  assert.equal(metadata.records.get(baseInput().evidenceId)?.status, "uploaded");
  assert.equal(provider.objects.size, 1);
});

test("same evidence upload is idempotent only after remote re-verification", async () => {
  const provider = new FakeProvider("supabase_storage");
  const metadata = new FakeMetadata();
  const operation = new StorageOrchestrator(routerFor(provider), metadata);
  const first = await operation.upload(baseInput());
  const second = await operation.upload(baseInput());
  assert.equal(first.status, "uploaded");
  assert.equal(second.status, "already_exists");
  provider.objects.clear();
  provider.bodies.clear();
  const stale = await operation.upload(baseInput());
  assert.equal(stale.status, "reconciliation_required");
  assert.equal(metadata.records.get(baseInput().evidenceId)?.status, "reconciliation_required");
});

test("provider failure becomes an explicit failed metadata state", async () => {
  const provider = new FakeProvider("supabase_storage"); provider.failUpload = true;
  const metadata = new FakeMetadata();
  const operation = new StorageOrchestrator(routerFor(provider), metadata);
  await assert.rejects(operation.upload(baseInput()), /synthetic provider failure/);
  assert.equal(metadata.records.get(baseInput().evidenceId)?.status, "upload_failed");
});

test("retries reuse the canonical evidence ID instead of creating a second pending record", async () => {
  const provider = new FakeProvider("supabase_storage");
  const metadata = new FakeMetadata();
  const operation = new StorageOrchestrator(routerFor(provider), metadata);
  provider.failUpload = true;
  await assert.rejects(operation.upload(baseInput()), /synthetic provider failure/);
  assert.equal(metadata.records.get(baseInput().evidenceId)?.status, "upload_failed");
  provider.failUpload = false;
  const retryInput = { ...baseInput(), evidenceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", filename: "renamed-note.txt" };
  const result = await operation.upload(retryInput);
  assert.equal(result.status, "uploaded");
  assert.equal(result.evidenceId, baseInput().evidenceId);
  assert.equal(metadata.records.size, 1);
  assert.equal([...provider.objects.keys()][0], provider.objectRefFor({ ...baseInput(), filename: "synthetic-note.txt" }));
});

test("metadata commit failure never reports upload success", async () => {
  const provider = new FakeProvider("supabase_storage");
  const metadata = new FakeMetadata(); metadata.markUploadedFailure = true;
  const operation = new StorageOrchestrator(routerFor(provider), metadata);
  const result = await operation.upload(baseInput());
  assert.equal(result.status, "reconciliation_required");
  assert.equal(metadata.records.get(baseInput().evidenceId)?.status, "reconciliation_required");
});

test("delete verifies provider absence before marking canonical metadata deleted", async () => {
  const provider = new FakeProvider("supabase_storage");
  const metadata = new FakeMetadata();
  const operation = new StorageOrchestrator(routerFor(provider), metadata);
  await operation.upload(baseInput());
  await operation.delete(baseInput().evidenceId);
  assert.equal(metadata.records.get(baseInput().evidenceId)?.status, "deleted");
  assert.equal(provider.objects.size, 0);
  await assert.rejects(operation.download(baseInput().evidenceId), /Deleted evidence/);
  await operation.delete(baseInput().evidenceId);
  assert.equal(metadata.records.get(baseInput().evidenceId)?.status, "deleted");
});

test("evidence retrieval rechecks provider bytes against canonical hash and size", async () => {
  const content = new TextEncoder().encode("synthetic data");
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", content)), (value) => value.toString(16).padStart(2, "0")).join("");
  const input = { ...baseInput(), sizeBytes: content.byteLength, sha256: digest, content };
  const provider = new FakeProvider("supabase_storage");
  const metadata = new FakeMetadata();
  const operation = new StorageOrchestrator(routerFor(provider), metadata);
  await operation.upload(input);
  const retrieved = await operation.download(input.evidenceId);
  assert.equal(new TextDecoder().decode(retrieved.body), "synthetic data");
  assert.equal(retrieved.filename, input.filename);
  metadata.records.get(input.evidenceId)!.sha256 = "f".repeat(64);
  await assert.rejects(operation.download(input.evidenceId), /byte-level SHA-256/);
});

test("reconciliation verifies provider content and repairs or marks canonical metadata", async () => {
  const provider = new FakeProvider("supabase_storage");
  const metadata = new FakeMetadata();
  const operation = new StorageOrchestrator(routerFor(provider), metadata);
  await operation.upload(baseInput());
  metadata.records.get(baseInput().evidenceId)!.status = "reconciliation_required";
  assert.equal(await operation.reconcile(baseInput().evidenceId), "repaired");
  assert.equal(metadata.records.get(baseInput().evidenceId)?.status, "uploaded");
  provider.bodies.set(provider.objectRefFor(baseInput()), new TextEncoder().encode("tampered data"));
  metadata.records.get(baseInput().evidenceId)!.status = "reconciliation_required";
  assert.equal(await operation.reconcile(baseInput().evidenceId), "mismatch");
  assert.equal(metadata.records.get(baseInput().evidenceId)?.status, "reconciliation_required");
  provider.objects.clear();
  provider.bodies.clear();
  assert.equal(await operation.reconcile(baseInput().evidenceId), "missing");
  assert.equal(metadata.records.get(baseInput().evidenceId)?.status, "reconciliation_required");
});

test("unauthorized Drive adapters are honest without credentials", async () => {
  const provider = new GoogleDriveAdapter({ providerId: "google_drive_plus", accountId: "plus-synthetic-account", auth: new UnavailableDriveAuth("synthetic OAuth missing") });
  const status = await provider.capabilities();
  assert.equal(status.status, "authorization_required");
  await assert.rejects(provider.upload(baseInput("google_drive_plus")), /authorization|synthetic OAuth/i);
});

test("Supabase adapter uses a private, non-overwriting, evidence-scoped object path", async () => {
  const objects = new Map<string, { name: string; metadata: Record<string, unknown> }>();
  const bucket = {
    async list(folder: string) { return { data: Array.from(objects.entries()).filter(([path]) => path.startsWith(folder ? `${folder}/` : "")).map(([path, item]) => ({ name: path.split("/").pop()!, metadata: item.metadata })), error: null }; },
    async download(path: string) { const item = objects.get(path); return { data: item ? new Blob(["synthetic data"], { type: "text/plain" }) : null, error: item ? null : { message: "missing" } }; },
    async upload(path: string, _body: Blob, options: { metadata: Record<string, string> }) { objects.set(path, { name: path.split("/").pop()!, metadata: { ...options.metadata, size: baseInput().sizeBytes, mimetype: baseInput().mimeType } }); return { data: {}, error: null }; },
    async remove(paths: string[]) { paths.forEach((path) => objects.delete(path)); return { data: {}, error: null }; },
    async createSignedUrl(path: string) { return { data: { signedUrl: `https://private.example/${encodeURIComponent(path)}` }, error: null }; },
  };
  const provider = new SupabaseStorageAdapter(bucket, "zenom-evidence", "supabase-project-ref");
  const object = await provider.upload(baseInput());
  assert.match(object.objectRef, /^11111111-1111-4111-8111-111111111111\/22222222-2222-4222-8222-222222222222\/9a4a8d6d-/);
  assert.equal(object.evidenceId, baseInput().evidenceId);
  assert.equal((await provider.authorizedAccess(object.objectRef, 60)).startsWith("https://private.example/"), true);
});

test("Google Drive adapter preserves the evidence marker used for safe cleanup", async () => {
  const input = baseInput("google_drive_pro");
  const file = {
    id: "drive-file-1",
    size: String(input.sizeBytes),
    mimeType: input.mimeType,
    version: "7",
    appProperties: {
      zenomEvidenceId: input.evidenceId,
      zenomSha256: input.sha256,
      zenomSizeBytes: String(input.sizeBytes),
    },
  };
  const provider = new GoogleDriveAdapter({
    providerId: "google_drive_pro",
    accountId: "drive-synthetic-account",
    auth: { status: async () => ({ authorized: true }), accessToken: async () => "synthetic-access-token" },
    fetchImpl: async (url) => {
      if (String(url).includes("/files?q=")) return new Response(JSON.stringify({ files: [] }), { status: 200 });
      return new Response(JSON.stringify(file), { status: 200 });
    },
  });

  const uploaded = await provider.upload(input);
  assert.equal(uploaded.evidenceId, input.evidenceId);
  assert.equal((await provider.stat(uploaded.objectRef))?.evidenceId, input.evidenceId);
});
