import { authenticatedContext } from "../_shared/supabase.ts";
import { corsHeaders, errorResponse, json } from "../_shared/http.ts";

type Body = { action?: string; title?: string; description?: string; caseId?: string; incidentId?: string | null; occurredAt?: string | null; happenedAt?: string | null; label?: string; certainty?: string };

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
    if (!body.caseId) throw new Error("caseId is required.");
    if (body.action === "create_incident") {
      if (!body.title?.trim() || !body.description?.trim()) throw new Error("Incident title and description are required.");
      const { data, error } = await client.from("incidents").insert({ owner_id: userId, case_id: body.caseId, title: body.title.trim(), description: body.description.trim(), occurred_at: body.occurredAt || null, occurrence_certainty: body.occurredAt ? "user_reported" : "uncertain" }).select("id,case_id,title,description,occurred_at,occurrence_certainty,created_at").single();
      if (error) throw new Error("Incident could not be created; check case ownership.");
      return json({ incident: data }, 201);
    }
    if (body.action === "create_timeline_event") {
      if (!body.label?.trim()) throw new Error("Timeline label is required.");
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
