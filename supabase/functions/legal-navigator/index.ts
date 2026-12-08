import { authenticatedContext, serviceClient } from "../_shared/supabase.ts";
import { corsHeaders, errorResponse, json } from "../_shared/http.ts";
import { sha256Hex } from "../_shared/hash.ts";
import { resolveLlmConfig, type LlmConfig } from "../_shared/llm-config.ts";
import {
  DEFAULT_RESEARCH_SEARCH_URL,
  executeLegalNavigatorPipeline,
  runQuestionSpecificResearch,
  type CorpusChunkCandidate,
  type ExpandedContextRow,
  type LegalProvisionHit,
  type QueryClassification,
  type ResearchRunResult,
} from "../_shared/legal-research.ts";

type Body = {
  query?: string;
  jurisdiction?: string | null;
  topic?: string | null;
  topK?: number;
  candidatePool?: number;
  webResearch?: boolean;
  asOfDate?: string | null;
};

function trimQuery(value: unknown): string {
  if (typeof value !== "string") throw new Error("A legal question is required.");
  const query = value.trim();
  if (!query) throw new Error("A legal question is required.");
  if (query.length > 4000) throw new Error("The question is too long.");
  return query;
}

const EMBEDDING_DIMENSIONS = 2048;
const DEFAULT_EMBEDDING_PROVIDER = "nvidia";
const DEFAULT_EMBEDDING_MODEL = "nvidia/nemotron-3-embed-1b";
const DEFAULT_NVIDIA_BASE_URL = "https://integrate.api.nvidia.com/v1";
const DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

type EmbeddingConfig = {
  provider: "nvidia" | "gemini";
  model: string;
  dimensions: number;
  key: string;
  baseUrl: string;
};

function requiredSecret(name: string, description: string): string {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error(`${description} is not configured.`);
  return value;
}

function embeddingConfig(): EmbeddingConfig {
  const provider = (Deno.env.get("ZENOM_EMBEDDING_PROVIDER") || DEFAULT_EMBEDDING_PROVIDER).trim().toLowerCase();
  const model = (Deno.env.get("ZENOM_EMBEDDING_MODEL") || DEFAULT_EMBEDDING_MODEL).trim();
  const dimensions = Number(Deno.env.get("ZENOM_EMBEDDING_DIMENSIONS") || EMBEDDING_DIMENSIONS);
  if (!model) throw new Error("Embedding model is not configured.");
  if (!Number.isInteger(dimensions) || dimensions !== EMBEDDING_DIMENSIONS) {
    throw new Error(`The active embedding dimension must be ${EMBEDDING_DIMENSIONS}.`);
  }
  if (provider === "nvidia") {
    return {
      provider,
      model,
      dimensions,
      key: requiredSecret("NVIDIA_API_KEY", "NVIDIA embedding provider"),
      baseUrl: (Deno.env.get("ZENOM_NVIDIA_EMBEDDING_BASE_URL") || DEFAULT_NVIDIA_BASE_URL).replace(/\/$/, ""),
    };
  }
  if (provider === "gemini") {
    return {
      provider,
      model,
      dimensions,
      key: requiredSecret("GEMINI_API_KEY", "Gemini embedding provider"),
      baseUrl: (Deno.env.get("ZENOM_GEMINI_EMBEDDING_BASE_URL") || DEFAULT_GEMINI_BASE_URL).replace(/\/$/, ""),
    };
  }
  throw new Error(`Unsupported embedding provider '${provider}'.`);
}

function safeLlmConfig(): LlmConfig | null {
  try {
    return resolveLlmConfig((name) => Deno.env.get(name));
  } catch {
    return null;
  }
}

function safeProviderError(provider: string, status: number, payload: unknown): string {
  let code = "request_rejected";
  let message = "provider request rejected";
  if (payload && typeof payload === "object") {
    const record = payload as { error?: unknown; code?: unknown; message?: unknown; type?: unknown };
    const error = record.error && typeof record.error === "object" ? (record.error as Record<string, unknown>) : record;
    const candidate = error.code || error.type || error.status;
    if (typeof candidate === "string" || typeof candidate === "number") {
      code = String(candidate).replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 80) || code;
    }
    const rawMessage = typeof error.message === "string" ? error.message.toLowerCase() : "";
    if (status === 401 || status === 403 || /invalid.?api.?key|authentication|unauthorized|permission/.test(rawMessage)) {
      message = "authentication or permission rejected";
    } else if (status === 429 || /quota|billing|rate limit|credits/.test(rawMessage)) {
      message = "rate or quota limit";
    } else if (status >= 500) {
      message = "provider server error";
    }
  }
  return `${provider} HTTP ${status} (${code}): ${message}`;
}

async function providerJson(
  url: string,
  key: string,
  provider: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const maxAttempts = 2;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    // NVIDIA and Groq use OpenAI-compatible bearer auth. Gemini's REST
    // endpoint is authenticated by its `?key=` query parameter.
    if (provider !== "gemini") headers.Authorization = `Bearer ${key}`;
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (response.ok && payload && typeof payload === "object") return payload as Record<string, unknown>;
    const retryable = response.status === 429 || response.status >= 500;
    if (retryable && attempt + 1 < maxAttempts) {
      const retryAfter = Number(response.headers.get("Retry-After") || "");
      const delay = Number.isFinite(retryAfter) ? Math.min(Math.max(retryAfter, 0), 10) : 1 << attempt;
      await new Promise((resolve) => setTimeout(resolve, delay * 1000));
      continue;
    }
    throw new Error(safeProviderError(provider, response.status, payload));
  }
  throw new Error(`${provider} request failed after bounded retries.`);
}

function validateEmbeddingVector(value: unknown, dimensions: number): number[] {
  if (!Array.isArray(value) || value.length !== dimensions || value.some((item) => typeof item !== "number" || !Number.isFinite(item))) {
    throw new Error(`Embedding provider returned a vector that is not finite vector(${dimensions}).`);
  }
  return value as number[];
}

async function createEmbedding(input: string): Promise<{ vector: number[]; model: string; provider: string; dimensions: number }> {
  const config = embeddingConfig();
  if (config.provider === "nvidia") {
    const payload = await providerJson(`${config.baseUrl}/embeddings`, config.key, config.provider, {
      input: [input],
      model: config.model,
      input_type: "query",
      encoding_format: "float",
      truncate: "NONE",
    });
    const data = payload.data;
    if (!Array.isArray(data) || data.length !== 1 || !data[0] || typeof data[0] !== "object") {
      throw new Error("NVIDIA embedding response did not contain one result.");
    }
    const item = data[0] as { index?: unknown; embedding?: unknown };
    if (item.index !== undefined && item.index !== 0) {
      throw new Error("NVIDIA embedding response index did not match the query.");
    }
    return {
      vector: validateEmbeddingVector(item.embedding, config.dimensions),
      model: config.model,
      provider: config.provider,
      dimensions: config.dimensions,
    };
  }
  const payload = await providerJson(
    `${config.baseUrl}/models/${config.model}:embedContent?key=${encodeURIComponent(config.key)}`,
    config.key,
    config.provider,
    {
      model: `models/${config.model}`,
      content: { parts: [{ text: input }] },
      taskType: "RETRIEVAL_QUERY",
      outputDimensionality: config.dimensions,
    },
  );
  const embedding = payload.embedding && typeof payload.embedding === "object" ? (payload.embedding as { values?: unknown }).values : null;
  return {
    vector: validateEmbeddingVector(embedding, config.dimensions),
    model: config.model,
    provider: config.provider,
    dimensions: config.dimensions,
  };
}

type ResearchPersistence = { status: "persisted" | "not_attempted" | "unavailable"; run_id?: string; warning?: string };

async function persistResearchArtifacts(
  userId: string,
  result: ResearchRunResult,
  meta: { answerType: string; evidenceSufficiency: string; subQueries: string[] },
): Promise<ResearchPersistence> {
  if (["disabled", "not_configured", "skipped_sufficient_corpus"].includes(result.status)) {
    return { status: "not_attempted" };
  }
  try {
    const db = serviceClient();
    const queryHash = await sha256Hex(new TextEncoder().encode(result.classification.redacted_query));
    const baseRunPayload = {
      user_id: userId,
      query_hash: queryHash,
      redacted_query: result.classification.redacted_query,
      jurisdiction: result.classification.jurisdiction,
      topic: result.classification.topic,
      query_kind: result.classification.query_kind,
      provider: result.provider,
      status: result.status,
      approval_status: "pending",
      metadata: {
        sensitivity: result.classification.sensitivity,
        redactions: result.classification.redactions,
        candidates_count: result.candidates_count,
        verified_source_count: result.verified_source_count,
        trigger_reasons: result.trigger_reasons,
      },
    };
    let runInsert = await db
      .from("legal_research_runs")
      .insert({
        ...baseRunPayload,
        primary_category: result.classification.primary_category,
        secondary_intents: result.classification.secondary_intents,
        answer_type: meta.answerType,
        evidence_sufficiency: meta.evidenceSufficiency,
        sub_queries: meta.subQueries,
      })
      .select("id")
      .single();

    if (runInsert.error) {
      // Fallback if 202612080001 additive columns have not yet been applied
      runInsert = await db.from("legal_research_runs").insert(baseRunPayload).select("id").single();
    }
    if (runInsert.error || !runInsert.data?.id) throw new Error("research run insert failed");

    const sourceRows = result.sources.map((source) => ({
      run_id: runInsert.data.id,
      source_key: source.source_id,
      discovered_url: source.discovered_url,
      canonical_url: source.canonical_url,
      title: source.title,
      publisher: source.publisher,
      publication_date: source.publication_date,
      host: source.host,
      verification_status: source.verification_status,
      approval_status: source.approval_status,
      source_tier: source.source_tier,
      source_quality: source.source_quality,
      http_status: source.http_status,
      content_type: source.content_type,
      content_hash: source.content_hash,
      retrieved_at: source.retrieved_at,
      content_excerpt: source.excerpt || source.chunks.map((chunk) => chunk.content).join(" ").slice(0, 2_000) || null,
      metadata: {
        verification_reasons: source.verification_reasons,
        declared_canonical_url: source.declared_canonical_url,
        source_quality: source.source_quality,
        source_tier: source.source_tier,
        source_category: source.source_category,
      },
    }));

    const sourceIds = new Map<string, string>();
    if (sourceRows.length) {
      let sourceInsert = await db.from("legal_research_sources").insert(sourceRows).select("id,source_key");
      if (sourceInsert.error) {
        const legacySourceRows = sourceRows.map(({ source_tier: _t, source_quality: _q, ...rest }) => rest);
        sourceInsert = await db.from("legal_research_sources").insert(legacySourceRows).select("id,source_key");
      }
      if (sourceInsert.error || !Array.isArray(sourceInsert.data)) throw new Error("research source insert failed");
      for (const row of sourceInsert.data as Array<{ id?: unknown; source_key?: unknown }>) {
        if (typeof row.id === "string" && typeof row.source_key === "string") sourceIds.set(row.source_key, row.id);
      }
    }
    const chunkRows = result.chunks.flatMap((chunk) => {
      const sourceId = sourceIds.get(chunk.source_id);
      return sourceId
        ? [
            {
              source_id: sourceId,
              chunk_id: chunk.chunk_id,
              chunk_index: chunk.chunk_index,
              content: chunk.content,
              content_hash: chunk.content_hash,
              metadata: {
                source_url: chunk.source_url,
                title: chunk.title,
                publisher: chunk.publisher,
                source_quality: chunk.source_quality,
                source_tier: chunk.source_tier,
              },
            },
          ]
        : [];
    });
    if (chunkRows.length) {
      const chunkInsert = await db.from("legal_research_chunks").insert(chunkRows);
      if (chunkInsert.error) throw new Error("research chunk insert failed");
    }
    return { status: "persisted", run_id: String(runInsert.data.id) };
  } catch {
    return {
      status: "unavailable",
      warning: "Research verification metadata could not be persisted by the server; the sources remain session-scoped and unapproved.",
    };
  }
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    if (request.method !== "POST") return json({ error: "POST required." }, 405);
    const { userId, client } = await authenticatedContext(request);
    const body = (await request.json()) as Body;
    const query = trimQuery(body.query);
    const resolvedLlm = safeLlmConfig();
    const webResearchEnabled = body.webResearch !== false && Deno.env.get("ZENOM_ENABLE_WEB_RESEARCH") !== "false";

    const result = await executeLegalNavigatorPipeline(
      {
        query,
        jurisdiction: body.jurisdiction,
        topic: body.topic,
        topK: body.topK,
        candidatePool: body.candidatePool,
        webResearch: body.webResearch,
        asOfDate: body.asOfDate,
      },
      {
        webResearchEnabled,
        llmOptions: resolvedLlm
          ? {
              baseUrl: resolvedLlm.baseUrl,
              apiKey: resolvedLlm.key,
              provider: resolvedLlm.provider,
              model: resolvedLlm.model,
              reasoningEffort: resolvedLlm.reasoningEffort,
            }
          : null,
        embedQuery: createEmbedding,
        searchChunksV3: async ({ p_query, p_query_embedding, p_match_count, p_jurisdiction, p_as_of_date, p_include_internal }) => {
          const vector = p_query_embedding ? `[${p_query_embedding.join(",")}]` : null;
          const res = await client.rpc("search_knowledge_chunks_v3", {
            p_query,
            p_query_embedding: vector,
            p_match_count,
            p_jurisdiction,
            p_as_of_date,
            p_include_internal,
          });
          if (res.error) throw new Error(res.error.message || "v3 rpc failed");
          return Array.isArray(res.data) ? (res.data as CorpusChunkCandidate[]) : [];
        },
        searchChunksV2: async ({ p_query, p_query_embedding, p_match_count, p_jurisdiction }) => {
          const vector = p_query_embedding ? `[${p_query_embedding.join(",")}]` : null;
          const res = await client.rpc("search_knowledge_chunks_v2", {
            p_query,
            p_query_embedding: vector,
            p_match_count,
            p_jurisdiction,
          });
          if (res.error) throw new Error(res.error.message || "v2 rpc failed");
          return Array.isArray(res.data) ? (res.data as CorpusChunkCandidate[]) : [];
        },
        searchChunksV1: async ({ p_query, p_query_embedding, p_match_count }) => {
          const vector = p_query_embedding ? `[${p_query_embedding.join(",")}]` : null;
          const res = await client.rpc("search_knowledge_chunks", {
            p_query,
            p_query_embedding: vector,
            p_match_count,
          });
          if (res.error) throw new Error(res.error.message || "v1 rpc failed");
          return Array.isArray(res.data) ? (res.data as CorpusChunkCandidate[]) : [];
        },
        searchProvisions: async ({ p_query, p_act_key, p_provision_number, p_jurisdiction, p_as_of_date, p_match_count }) => {
          const res = await client.rpc("search_legal_provisions", {
            p_query,
            p_act_key,
            p_provision_number,
            p_jurisdiction,
            p_as_of_date,
            p_match_count,
          });
          if (res.error) throw new Error(res.error.message || "provisions rpc failed");
          return Array.isArray(res.data) ? (res.data as LegalProvisionHit[]) : [];
        },
        expandContext: async ({ p_chunk_ids, p_window }) => {
          const res = await client.rpc("expand_knowledge_chunk_context", { p_chunk_ids, p_window });
          if (res.error) throw new Error(res.error.message || "expand rpc failed");
          return Array.isArray(res.data) ? (res.data as ExpandedContextRow[]) : [];
        },
        runWebResearch: (classification: QueryClassification, triggerReasons: string[]) =>
          runQuestionSpecificResearch(classification, {
            apiKey: Deno.env.get("TAVILY_API_KEY"),
            searchUrl: Deno.env.get("ZENOM_RESEARCH_SEARCH_URL") || DEFAULT_RESEARCH_SEARCH_URL,
            enabled: webResearchEnabled,
            triggerReasons,
          }),
        generateAnswer: async ({ system, user }) => {
          if (!resolvedLlm) throw new Error("LLM provider not configured.");
          const payload = await providerJson(`${resolvedLlm.baseUrl}/chat/completions`, resolvedLlm.key, resolvedLlm.provider, {
            model: resolvedLlm.model,
            temperature: 0.1,
            max_tokens: 2200,
            ...(resolvedLlm.provider === "groq" && resolvedLlm.reasoningEffort
              ? { reasoning_effort: resolvedLlm.reasoningEffort }
              : {}),
            messages: [
              { role: "system", content: system },
              { role: "user", content: user },
            ],
          });
          const choices = Array.isArray(payload.choices) ? payload.choices : [];
          const message = choices[0] && typeof choices[0] === "object" ? (choices[0] as { message?: unknown }).message : null;
          const content = message && typeof message === "object" ? (message as { content?: unknown }).content : null;
          return { content: typeof content === "string" ? content : null, model: resolvedLlm.model };
        },
      },
    );

    const { _internal, ...publicEnvelope } = result;
    if (_internal.researchResult) {
      const persistence = await persistResearchArtifacts(userId, _internal.researchResult, {
        answerType: publicEnvelope.answer.answer_type,
        evidenceSufficiency: _internal.sufficiency?.status || "insufficient",
        subQueries: publicEnvelope.retrieval.diagnostics.sub_queries,
      });
      if (persistence.warning) publicEnvelope.warnings.push(persistence.warning);
      return json({
        ...publicEnvelope,
        research: {
          ...publicEnvelope.research,
          persistence: { status: persistence.status, run_id: persistence.run_id || null },
        },
      });
    }

    return json(publicEnvelope);
  } catch (error) {
    return errorResponse(error);
  }
});
