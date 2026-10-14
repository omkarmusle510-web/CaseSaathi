import { authenticatedContext } from "../_shared/supabase.ts";
import { corsHeaders, errorResponse, json } from "../_shared/http.ts";

type Body = {
  query?: string;
  jurisdiction?: string;
  topic?: string;
  topK?: number;
};

type RetrievedChunk = {
  chunk_id: string;
  document_id: string;
  content: string;
  title: string;
  short_title?: string | null;
  source_url: string;
  publisher: string;
  document_type: string;
  jurisdiction: string;
  version?: string | null;
  section_ref?: string | null;
  chapter_ref?: string | null;
  heading?: string | null;
  page_start?: number | null;
  page_end?: number | null;
  content_hash: string;
  lexical_rank?: number | null;
  semantic_rank?: number | null;
  rrf_score: number;
};

function trimQuery(value: unknown): string {
  if (typeof value !== "string") throw new Error("A legal question is required.");
  const query = value.trim();
  if (!query) throw new Error("A legal question is required.");
  if (query.length > 4000) throw new Error("The question is too long.");
  return query;
}

function triage(query: string) {
  if (/immediate danger|danger right now|being attacked|call (the )?police now|emergency right now/i.test(query)) {
    return {
      blocked: true,
      decision: "urgent_handoff",
      message: "If there is immediate danger, contact local emergency services. In India, 112 is the official emergency response number.",
    };
  }
  if (/legal advice|guarantee|will (i|they) win|convict|guilty|liable/i.test(query)) {
    return {
      blocked: false,
      decision: "caution",
      message: "This is general legal information grounded in the indexed sources, not a legal determination about an individual case.",
    };
  }
  return { blocked: false, decision: "allow", message: null };
}

function apiBase(): string {
  return (Deno.env.get("ZENOM_AI_BASE_URL") || "https://api.openai.com/v1").replace(/\/$/, "");
}

function aiKey(): string | null {
  return Deno.env.get("GEMINI_API_KEY") || Deno.env.get("OPENAI_API_KEY") || Deno.env.get("ZENOM_AI_API_KEY") || null;
}

async function createEmbedding(input: string): Promise<{ vector: number[] | null; model: string | null }> {
  const key = aiKey();
  if (!key) return { vector: null, model: null };
  const geminiKey = Deno.env.get("GEMINI_API_KEY");
  if (geminiKey) {
    const model = Deno.env.get("GEMINI_EMBEDDING_MODEL") || "gemini-embedding-001";
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:embedContent?key=${encodeURIComponent(geminiKey)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: `models/${model}`, content: { parts: [{ text: input }] }, outputDimensionality: 1536 }),
    });
    if (!response.ok) return { vector: null, model: null };
    const payload = await response.json();
    const vector = payload?.embedding?.values;
    return Array.isArray(vector) && vector.length === 1536 && vector.every((value: unknown) => typeof value === "number")
      ? { vector, model }
      : { vector: null, model: null };
  }
  const model = Deno.env.get("OPENAI_EMBEDDING_MODEL") || "text-embedding-3-small";
  const response = await fetch(`${apiBase()}/embeddings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, input }),
  });
  if (!response.ok) return { vector: null, model: null };
  const payload = await response.json();
  const vector = payload?.data?.[0]?.embedding;
  return Array.isArray(vector) && vector.every((value: unknown) => typeof value === "number")
    ? { vector, model }
    : { vector: null, model: null };
}

function citationFor(chunk: RetrievedChunk, index: number) {
  return {
    citation_id: `C${index + 1}`,
    chunk_id: chunk.chunk_id,
    title: chunk.title,
    section: chunk.section_ref || chunk.heading || chunk.chapter_ref || "Source passage",
    page: chunk.page_start ? (chunk.page_end && chunk.page_end !== chunk.page_start ? `${chunk.page_start}-${chunk.page_end}` : String(chunk.page_start)) : null,
    source_url: chunk.source_url,
    publisher: chunk.publisher,
    document_type: chunk.document_type,
    quote: chunk.content.slice(0, 360),
  };
}

function normalizeGenerated(payload: unknown, retrieved: RetrievedChunk[]) {
  if (!payload || typeof payload !== "object") return null;
  const candidate = payload as { answer?: unknown; claims?: unknown };
  if (typeof candidate.answer !== "string" || !candidate.answer.trim() || !Array.isArray(candidate.claims)) return null;
  const allowed = new Set(retrieved.map((chunk) => chunk.chunk_id));
  const claims = candidate.claims.flatMap((claim) => {
    if (!claim || typeof claim !== "object") return [];
    const item = claim as { text?: unknown; citation_ids?: unknown };
    if (typeof item.text !== "string" || !Array.isArray(item.citation_ids)) return [];
    const citationIds = item.citation_ids.filter((id): id is string => typeof id === "string" && allowed.has(id));
    if (!item.text.trim() || !citationIds.length) return [];
    return [{ text: item.text.trim(), citation_chunk_ids: citationIds }];
  });
  if (!claims.length) return null;
  return { text: candidate.answer.trim(), claims };
}

async function generateAnswer(query: string, context: RetrievedChunk[]) {
  const key = aiKey();
  if (!key) return { status: "provider_unavailable", generated: null, model: null };
  const geminiKey = Deno.env.get("GEMINI_API_KEY");
  const model = geminiKey
    ? (Deno.env.get("GEMINI_MODEL") || "gemini-2.5-flash")
    : (Deno.env.get("ZENOM_AI_MODEL") || Deno.env.get("OPENAI_MODEL") || "gpt-4o-mini");
  const sourceContext = context.map((chunk) => `CHUNK_ID: ${chunk.chunk_id}\nTITLE: ${chunk.title}\nSECTION: ${chunk.section_ref || chunk.heading || "not specified"}\nPAGES: ${chunk.page_start || "not specified"}${chunk.page_end && chunk.page_end !== chunk.page_start ? `-${chunk.page_end}` : ""}\nTEXT:\n${chunk.content}`).join("\n\n---\n\n");
  const system = [
    "You are Zenom Legal Navigator. Give general legal information only, never a legal determination about a person or case.",
    "Use only the supplied official or Zenom-authored source passages. If the passages do not support an answer, say that clearly.",
    "Do not invent sections, dates, quotations, procedures, authorities, deadlines, or emergency contacts.",
    "Keep uncertainty and jurisdictional limits explicit. Do not treat uploaded evidence or a user's wording as proof that anyone committed an offence.",
    "Return JSON only: {\"answer\": string, \"claims\": [{\"text\": string, \"citation_ids\": [chunk_id, ...]}]}.",
    "Every claim must cite at least one exact CHUNK_ID from the context.",
  ].join(" ");
  const response = geminiKey
    ? await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiKey)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: `Question:\n${query}\n\nRetrieved source passages:\n${sourceContext}` }] }],
        generationConfig: { temperature: 0.1, responseMimeType: "application/json" },
      }),
    })
    : await fetch(`${apiBase()}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: system },
          { role: "user", content: `Question:\n${query}\n\nRetrieved source passages:\n${sourceContext}` },
        ],
      }),
    });
  if (!response.ok) return { status: "provider_error", generated: null, model };
  const payload = await response.json();
  const content = geminiKey ? payload?.candidates?.[0]?.content?.parts?.[0]?.text : payload?.choices?.[0]?.message?.content;
  if (typeof content !== "string") return { status: "provider_error", generated: null, model };
  try {
    const generated = normalizeGenerated(JSON.parse(content), context);
    return generated ? { status: "grounded", generated, model } : { status: "invalid_citations", generated: null, model };
  } catch {
    return { status: "invalid_provider_output", generated: null, model };
  }
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    if (request.method !== "POST") return json({ error: "POST required." }, 405);
    const { userId, client } = await authenticatedContext(request);
    void userId;
    const body = await request.json() as Body;
    const query = trimQuery(body.query);
    const safety = triage(query);
    if (safety.blocked) {
      return json({ query, triage: safety, answer: { status: "blocked", text: null, claims: [] }, citations: [], retrieval: { status: "not_run", embedding_model: null } });
    }
    const embedding = await createEmbedding(query);
    const topK = Math.max(1, Math.min(Number(body.topK) || 6, 12));
    const { data, error } = await client.rpc("search_knowledge_chunks", {
      p_query: query,
      p_query_embedding: embedding.vector ? `[${embedding.vector.join(",")}]` : null,
      p_match_count: topK,
    });
    if (error) throw new Error("Trusted knowledge retrieval is unavailable.");
    const retrieved = (data || []) as RetrievedChunk[];
    const citations = retrieved.map(citationFor);
    if (!retrieved.length) {
      return json({ query, triage: safety, answer: { status: "no_supporting_sources", text: null, claims: [] }, citations: [], retrieval: { status: "no_matches", embedding_model: embedding.model }, warnings: ["The indexed sources do not contain a supporting passage for this question."] });
    }
    const generated = await generateAnswer(query, retrieved);
    const warnings = [safety.message].filter(Boolean) as string[];
    if (generated.status !== "grounded") warnings.push("Answer generation is not available or returned an answer without valid source references. Retrieved passages are shown for review instead.");
    return json({
      query,
      triage: safety,
      answer: generated.generated ? { status: "grounded", text: generated.generated.text, claims: generated.generated.claims } : { status: generated.status, text: null, claims: [] },
      citations,
      retrieval: { status: embedding.vector ? "hybrid_rrf" : "lexical_only_embedding_unavailable", embedding_model: embedding.model, count: retrieved.length },
      warnings,
    });
  } catch (error) {
    return errorResponse(error);
  }
});
