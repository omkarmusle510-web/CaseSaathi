import { authenticatedContext } from "../_shared/supabase.ts";
import { corsHeaders, errorResponse, json } from "../_shared/http.ts";

type Body = { action?: string; title?: string; description?: string; caseId?: string | null; incidentId?: string | null; occurredAt?: string | null; happenedAt?: string | null; label?: string; certainty?: string };

async function requireOwnedCase(client: any, userId: string, caseId: string) {
  const { data, error } = await client.from("cases").select("id").eq("id", caseId).eq("owner_id", userId).maybeSingle();
  if (error || !data) throw new Error("Case not found or not owned by this account.");
  return data;
}

async function requireOwnedIncident(client: any, userId: string, caseId: string, incidentId: string) {
  const { data, error } = await client.from("incidents").select("id").eq("id", incidentId).eq("case_id", caseId).eq("owner_id", userId).maybeSingle();
  if (error || !data) throw new Error("Incident not found or not associated with this case.");
  return data;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    if (request.method !== "POST") return json({ error: "POST required." }, 405);
    const { userId, client } = await authenticatedContext(request);
    const body = await request.json() as Body;
    if (body.action === "create_case") {
      if (!body.title?.trim()) throw new Error("A case title is required.");
      const { data, error } = await client.from("cases").insert({ owner_id: userId, title: body.title.trim(), description: body.description || "" }).select("id,owner_id,title,description,created_at,updated_at").single();
      if (error) throw new Error("Case could not be created.");
      return json({ case: data }, 201);
    }
    if (body.action === "list_cases") {
      const { data, error } = await client.from("cases").select("id,owner_id,title,description,created_at,updated_at").eq("owner_id", userId).order("updated_at", { ascending: false });
      if (error) throw new Error("Cases could not be loaded.");
      return json({ cases: data || [] });
    }
    if (body.action === "get_workspace") {
      const caseId = body.caseId || null;
      if (caseId) await requireOwnedCase(client, userId, caseId);
      const caseQuery = client.from("cases").select("id,owner_id,title,description,created_at,updated_at").eq("owner_id", userId).order("updated_at", { ascending: false });
      const incidentsQuery = client.from("incidents").select("id,case_id,title,description,occurred_at,occurrence_certainty,created_at").eq("owner_id", userId).order("created_at", { ascending: true });
      const timelineQuery = client.from("timeline_events").select("id,case_id,incident_id,label,happened_at,certainty,provenance,created_at").eq("owner_id", userId).order("happened_at", { ascending: true, nullsFirst: false });
      const evidenceQuery = client.from("evidence").select("evidence_id,owner_id,case_id,incident_id,original_filename,mime_type,size_bytes,sha256,processing_status,review_status,storage_status,event_time,imported_at,deleted_at,created_at,evidence_storage_objects(storage_provider_id,storage_account_id,provider_object_ref,provider_object_version,object_mime_type,object_size_bytes,object_sha256)").eq("owner_id", userId).order("imported_at", { ascending: false });
      if (caseId) {
        caseQuery.eq("id", caseId);
        incidentsQuery.eq("case_id", caseId);
        timelineQuery.eq("case_id", caseId);
        evidenceQuery.eq("case_id", caseId);
      }
      const [cases, incidents, timeline, evidence] = await Promise.all([caseQuery, incidentsQuery, timelineQuery, evidenceQuery]);
      if (cases.error || incidents.error || timeline.error || evidence.error) throw new Error("Workspace records could not be loaded.");
      return json({ cases: cases.data || [], incidents: incidents.data || [], timeline: timeline.data || [], evidence: evidence.data || [] });
    }
    if (!body.caseId) throw new Error("caseId is required.");
    await requireOwnedCase(client, userId, body.caseId);
    if (body.action === "create_incident") {
      if (!body.title?.trim() || !body.description?.trim()) throw new Error("Incident title and description are required.");
      const { data, error } = await client.from("incidents").insert({ owner_id: userId, case_id: body.caseId, title: body.title.trim(), description: body.description.trim(), occurred_at: body.occurredAt || null, occurrence_certainty: body.occurredAt ? "user_reported" : "uncertain" }).select("id,case_id,title,description,occurred_at,occurrence_certainty,created_at").single();
      if (error) throw new Error("Incident could not be created; check case ownership.");
      return json({ incident: data }, 201);
    }
    if (body.action === "create_timeline_event") {
      if (!body.label?.trim()) throw new Error("Timeline label is required.");
      if (body.incidentId) await requireOwnedIncident(client, userId, body.caseId, body.incidentId);
      const certainty = ["metadata", "user_reported", "uncertain"].includes(body.certainty || "") ? body.certainty : "user_reported";
      const { data, error } = await client.from("timeline_events").insert({ owner_id: userId, case_id: body.caseId, incident_id: body.incidentId || null, label: body.label.trim(), happened_at: body.happenedAt || null, certainty, provenance: { enteredBy: "user" } }).select("id,case_id,incident_id,label,happened_at,certainty,provenance,created_at").single();
      if (error) throw new Error("Timeline event could not be created; check case ownership.");
      return json({ timelineEvent: data }, 201);
    }
    if (body.action === "get_case") {
      const { data: caseData, error: caseError } = await client.from("cases").select("id,owner_id,title,description,created_at,updated_at").eq("id", body.caseId).eq("owner_id", userId).single();
      if (caseError || !caseData) throw new Error("Case not found.");
      const [incidents, timeline, evidence] = await Promise.all([
        client.from("incidents").select("id,case_id,title,description,occurred_at,occurrence_certainty,created_at").eq("case_id", body.caseId).eq("owner_id", userId).order("created_at", { ascending: true }),
        client.from("timeline_events").select("id,case_id,incident_id,label,happened_at,certainty,provenance,created_at").eq("case_id", body.caseId).eq("owner_id", userId).order("happened_at", { ascending: true, nullsFirst: false }),
        client.from("evidence").select("evidence_id,case_id,incident_id,original_filename,mime_type,size_bytes,sha256,processing_status,review_status,storage_status,evidence_storage_objects(storage_provider_id,storage_account_id,provider_object_ref,provider_object_version)").eq("case_id", body.caseId).eq("owner_id", userId).order("created_at", { ascending: true }),
      ]);
      if (incidents.error || timeline.error || evidence.error) throw new Error("Case record could not be loaded.");
      return json({ case: caseData, incidents: incidents.data || [], timeline: timeline.data || [], evidence: evidence.data || [] });
    }
    throw new Error("Unsupported case-record action.");
  } catch (error) {
    return errorResponse(error);
  }
});
