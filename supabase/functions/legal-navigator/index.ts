import { authenticatedContext, serviceClient } from "../_shared/supabase.ts";
import { corsHeaders, errorResponse, json } from "../_shared/http.ts";
import { sha256Hex } from "../_shared/hash.ts";
import { resolveLlmConfig, type LlmConfig } from "../_shared/llm-config.ts";
import {
  buildNvidiaQueryEmbeddingRequest,
  parseNvidiaEmbeddingResponse,
  resolveEmbeddingConfig,
  validateEmbeddingVector,
} from "../_shared/embedding-config.ts";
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

function embeddingConfig() {
  return resolveEmbeddingConfig((name) => Deno.env.get(name));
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

async function createEmbedding(input: string): Promise<{ vector: number[]; model: string; provider: string; dimensions: number }> {
  const config = embeddingConfig();
  if (config.provider === "nvidia") {
    const payload = await providerJson(
      `${config.baseUrl}/embeddings`,
      config.key,
      config.provider,
      buildNvidiaQueryEmbeddingRequest(input, config.model),
    );
    return parseNvidiaEmbeddingResponse(payload, config);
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
    const requestId = crypto.randomUUID();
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
          const baseRequestBody: Record<string, unknown> = {
            model: resolvedLlm.model,
            temperature: 0.1,
            max_tokens: 3600,
            ...(resolvedLlm.provider === "groq" && resolvedLlm.reasoningEffort
              ? { reasoning_effort: resolvedLlm.reasoningEffort }
              : {}),
            messages: [
              { role: "system", content: system },
              { role: "user", content: user },
            ],
          };
          let payload: Record<string, unknown>;
          if (resolvedLlm.provider === "nvidia") {
            try {
              payload = await providerJson(`${resolvedLlm.baseUrl}/chat/completions`, resolvedLlm.key, resolvedLlm.provider, {
                ...baseRequestBody,
                response_format: { type: "json_object" },
              });
            } catch (err) {
              const message = err instanceof Error ? err.message : "";
              if (/HTTP 400|HTTP 422/.test(message)) {
                payload = await providerJson(`${resolvedLlm.baseUrl}/chat/completions`, resolvedLlm.key, resolvedLlm.provider, baseRequestBody);
              } else {
                throw err;
              }
            }
          } else {
            payload = await providerJson(`${resolvedLlm.baseUrl}/chat/completions`, resolvedLlm.key, resolvedLlm.provider, baseRequestBody);
          }
          const choices = Array.isArray(payload.choices) ? payload.choices : [];
          const choice = choices[0] && typeof choices[0] === "object" ? (choices[0] as { message?: unknown; finish_reason?: unknown }) : null;
          const message = choice?.message && typeof choice.message === "object" ? (choice.message as { content?: unknown }) : null;
          const content = typeof message?.content === "string" ? message.content : null;
          console.info("[legal-navigator]", JSON.stringify({
            requestId,
            stage: "llm_response",
            provider: resolvedLlm.provider,
            model: resolvedLlm.model,
            choices: choices.length,
            finishReason: typeof choice?.finish_reason === "string" ? choice.finish_reason : null,
            contentLen: content ? content.length : 0,
          }));
          return { content, model: resolvedLlm.model };
        },
      },
    );

    const { _internal, ...publicEnvelope } = result;
    console.info("[legal-navigator]", JSON.stringify({
      requestId,
      stage: "complete",
      retrievalStatus: publicEnvelope.retrieval.status,
      answerStatus: publicEnvelope.answer.status,
      generationStatus: publicEnvelope.retrieval.diagnostics.generation_status || null,
      generationAttempts: publicEnvelope.retrieval.diagnostics.generation_attempts || 0,
      generationError: publicEnvelope.retrieval.diagnostics.generation_error || null,
    }));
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
