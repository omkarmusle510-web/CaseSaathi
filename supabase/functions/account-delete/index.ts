import { corsHeaders, errorResponse, json } from "../_shared/http.ts";
import { authenticatedContext, serviceClient, storageContext } from "../_shared/supabase.ts";
import { STORAGE_PROVIDER_IDS, type ProviderObject, type StorageProvider, type StorageProviderId, type StorageRouter } from "../_shared/storage.ts";

const PAGE_SIZE = 500;
const EVIDENCE_OBJECT_COLUMNS = "evidence_id,owner_id,storage_provider_id,storage_account_id,provider_object_ref";

type EvidenceStorageObject = {
  evidenceId: string;
  ownerId: string;
  providerId: StorageProviderId;
  accountId: string;
  objectRef: string;
};

class AccountDeletionError extends Error {
  readonly status: number;

  constructor(message: string, status = 503) {
    super(message);
    this.name = "AccountDeletionError";
    this.status = status;
  }
}

function isStorageProviderId(value: unknown): value is StorageProviderId {
  return typeof value === "string" && (STORAGE_PROVIDER_IDS as readonly string[]).includes(value);
}

function parseStorageObject(row: unknown, userId: string): EvidenceStorageObject {
  if (!row || typeof row !== "object") throw new AccountDeletionError("Private evidence metadata could not be verified.");
  const value = row as Record<string, unknown>;
  const relatedEvidence = value.evidence;
  if (relatedEvidence !== undefined) {
    const relatedRows = Array.isArray(relatedEvidence)
      ? relatedEvidence
      : relatedEvidence && typeof relatedEvidence === "object"
        ? [relatedEvidence]
        : [];
    const related = relatedRows[0];
    if (!related || typeof related !== "object" || relatedRows.length !== 1 || (related as Record<string, unknown>).owner_id !== userId) {
      throw new AccountDeletionError("Private evidence ownership could not be verified.");
    }
  }
  if (
    typeof value.evidence_id !== "string"
    || value.owner_id !== userId
    || !isStorageProviderId(value.storage_provider_id)
    || typeof value.storage_account_id !== "string"
    || !value.storage_account_id.trim()
    || typeof value.provider_object_ref !== "string"
    || !value.provider_object_ref.trim()
  ) {
    throw new AccountDeletionError("Private evidence metadata could not be verified.");
  }
  return {
    evidenceId: value.evidence_id,
    ownerId: value.owner_id,
    providerId: value.storage_provider_id,
    accountId: value.storage_account_id,
    objectRef: value.provider_object_ref,
  };
}

function addEvidenceObject(objects: Map<string, EvidenceStorageObject>, record: EvidenceStorageObject): void {
  const existing = objects.get(record.evidenceId);
  if (
    existing
    && (existing.ownerId !== record.ownerId
      || existing.providerId !== record.providerId
      || existing.accountId !== record.accountId
      || existing.objectRef !== record.objectRef)
  ) {
    throw new AccountDeletionError("Private evidence metadata could not be verified.");
  }
  objects.set(record.evidenceId, record);
}

async function listOwnedEvidenceObjects(client: any, userId: string): Promise<EvidenceStorageObject[]> {
  const objects = new Map<string, EvidenceStorageObject>();
  let offset = 0;

  while (true) {
    const { data, error } = await client
      .from("evidence_storage_objects")
      .select(`${EVIDENCE_OBJECT_COLUMNS},evidence!inner(owner_id)`)
      .eq("owner_id", userId)
      .order("evidence_id", { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) throw new AccountDeletionError("Private evidence metadata could not be loaded.");

    // A successful Supabase table query must return an array.  Treat an
    // unexpected/null payload as a failure instead of silently deleting the
    // account while leaving provider objects behind.
    if (!Array.isArray(data)) throw new AccountDeletionError("Private evidence metadata could not be verified.");
    const page = data;
    for (const row of page) addEvidenceObject(objects, parseStorageObject(row, userId));
    if (page.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  // Also enumerate from the evidence owner side.  The schema stores owner_id
  // redundantly on both tables, so checking both directions prevents a
  // corrupt cross-account relationship from either leaking an object or
  // deleting another account's object during the service-role cleanup.
  offset = 0;
  while (true) {
    const { data, error } = await client
      .from("evidence")
      .select(`evidence_id,owner_id,evidence_storage_objects(${EVIDENCE_OBJECT_COLUMNS})`)
      .eq("owner_id", userId)
      .order("evidence_id", { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) throw new AccountDeletionError("Private evidence metadata could not be loaded.");
    if (!Array.isArray(data)) throw new AccountDeletionError("Private evidence metadata could not be verified.");

    for (const row of data) {
      if (!row || typeof row !== "object") throw new AccountDeletionError("Private evidence metadata could not be verified.");
      const evidence = row as Record<string, unknown>;
      if (typeof evidence.evidence_id !== "string" || evidence.owner_id !== userId) {
        throw new AccountDeletionError("Private evidence ownership could not be verified.");
      }
      const nested = evidence.evidence_storage_objects;
      const nestedRows = Array.isArray(nested)
        ? nested
        : nested && typeof nested === "object"
          ? [nested]
          : nested === null || nested === undefined
            ? []
            : null;
      if (!nestedRows || nestedRows.length !== 1) {
        throw new AccountDeletionError("Private evidence metadata could not be verified.");
      }
      for (const object of nestedRows) {
        if (!object || typeof object !== "object") throw new AccountDeletionError("Private evidence metadata could not be verified.");
        const objectRecord = object as Record<string, unknown>;
        if (objectRecord.evidence_id !== evidence.evidence_id) {
          throw new AccountDeletionError("Private evidence ownership could not be verified.");
        }
        addEvidenceObject(objects, parseStorageObject(object, userId));
      }
    }

    if (data.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  return [...objects.values()];
}

function validateObjectReference(record: EvidenceStorageObject, userId: string): void {
  if (record.providerId === "supabase_storage") {
    // Supabase evidence paths are private and user-prefixed.  Do not let a
    // corrupt metadata row turn service-role deletion into cross-account data
    // deletion.
    const segments = record.objectRef.split("/");
    if (
      segments.length !== 4
      || segments[0] !== userId
      || segments[1].length === 0
      || segments[2] !== record.evidenceId
      || segments[3].length === 0
    ) {
      throw new AccountDeletionError("Private evidence ownership could not be verified.");
    }
    return;
  }

  // Google Drive file IDs are opaque, but the adapter's provider prefix is
  // still an important account/provider boundary before service-role cleanup.
  const expectedPrefix = `drive:${record.providerId}:`;
  const fileId = record.objectRef.startsWith(expectedPrefix) ? record.objectRef.slice(expectedPrefix.length) : "";
  if (!fileId || fileId.includes(":")) {
    throw new AccountDeletionError("Private evidence ownership could not be verified.");
  }
}

function providerObjectMatchesRecord(object: ProviderObject, record: EvidenceStorageObject): boolean {
  const evidenceMarkerMatches = object.evidenceId !== undefined
    ? object.evidenceId === record.evidenceId
    // Supabase's private object path also carries the evidence ID.  Keep this
    // fallback for older Storage metadata that predates custom markers; Drive
    // objects must always provide their appProperties marker because their
    // opaque file ID does not identify the evidence record.
    : record.providerId === "supabase_storage" && object.objectRef.split("/")[2] === record.evidenceId;
  return object.providerId === record.providerId
    && object.accountId === record.accountId
    && object.objectRef === record.objectRef
    && evidenceMarkerMatches;
}

async function deleteProviderObject(router: StorageRouter, record: EvidenceStorageObject, userId: string): Promise<void> {
  validateObjectReference(record, userId);

  let provider: StorageProvider;
  try {
    provider = router.get(record.providerId);
  } catch {
    throw new AccountDeletionError("Private evidence could not be completely deleted.");
  }

  if (provider.accountId !== record.accountId) {
    throw new AccountDeletionError("Private evidence storage account could not be verified.");
  }

  try {
    // Verify the provider-side evidence marker before deleting.  Account-level
    // provider credentials can see more than one user's objects, so a valid
    // object ID/account pair is not enough if canonical metadata is corrupt.
    const existing = await provider.stat(record.objectRef);
    if (!existing) return;
    if (!providerObjectMatchesRecord(existing, record)) {
      throw new AccountDeletionError("Private evidence ownership could not be verified.");
    }

    // This uses the same provider adapters as normal evidence deletion.  The
    // canonical metadata RPC cannot run as the caller after auth is removed,
    // so the account cleanup RPC commits metadata only after these provider
    // objects have been deleted and verified absent.
    await provider.delete(record.objectRef);
    const remaining = await provider.stat(record.objectRef);
    if (remaining) throw new Error("provider object remains");
  } catch (error) {
    if (error instanceof AccountDeletionError) throw error;
    // Never return provider responses, access tokens, or credential details.
    // Fail closed: database/auth deletion remains available for a retry after
    // the provider becomes reachable again.
    throw new AccountDeletionError("Private evidence could not be completely deleted.");
  }
}

function retainedCredentialCount(value: unknown): number {
  if (!value || typeof value !== "object") throw new AccountDeletionError("Account records could not be removed.");
  const count = (value as Record<string, unknown>).shared_google_drive_credentials_retained;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 0) {
    throw new AccountDeletionError("Account records could not be removed.");
  }
  return count;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    if (request.method !== "POST") return json({ error: "POST required." }, 405);

    // The user ID is obtained only from the verified bearer session.  The
    // request body is intentionally ignored so callers cannot select an ID.
    const { userId } = await authenticatedContext(request);
    const admin = serviceClient();
    const evidenceObjects = await listOwnedEvidenceObjects(admin, userId);

    if (evidenceObjects.length > 0) {
      const storage = await storageContext(admin);
      for (const record of evidenceObjects) await deleteProviderObject(storage.router, record, userId);
    }

    const { data, error } = await admin.rpc("zenom_delete_account_data", { p_user_id: userId });
    if (error) throw new AccountDeletionError("Account records could not be removed.");
    const sharedGoogleDriveCredentialsRetained = retainedCredentialCount(data);

    const { error: authError } = await admin.auth.admin.deleteUser(userId, false);
    if (authError) throw new AccountDeletionError("The account could not be deleted after its data was removed.");

    return json({
      status: "deleted",
      evidenceObjectsDeleted: evidenceObjects.length,
      sharedGoogleDriveCredentialsRetained,
    });
  } catch (error) {
    return errorResponse(error);
  }
});
