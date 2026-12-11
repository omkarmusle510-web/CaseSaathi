import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyAndRedactQuery,
  classifyQuestionWithLlm,
  decomposeComplexQuery,
  executeLegalNavigatorPipeline,
  expandSearchQuery,
  runQuestionSpecificResearch,
  type CorpusChunkCandidate,
  type ExpandedContextRow,
  type LegalProvisionHit,
} from "../supabase/functions/_shared/legal-research.ts";
import {
  DEFAULT_EMBEDDING_MODEL,
  DEFAULT_EMBEDDING_PROVIDER,
  DEFAULT_NVIDIA_EMBEDDING_BASE_URL,
  EMBEDDING_DIMENSIONS,
  buildNvidiaQueryEmbeddingRequest,
  parseNvidiaEmbeddingResponse,
  resolveEmbeddingConfig,
  validateEmbeddingVector,
} from "../supabase/functions/_shared/embedding-config.ts";

function makeChunk(overrides: Partial<CorpusChunkCandidate> & { chunk_id: string; content: string }): CorpusChunkCandidate {
  return {
    chunk_id: overrides.chunk_id,
    document_id: overrides.document_id || "doc-1",
    content: overrides.content,
    title: overrides.title || "Information Technology Act, 2000",
    short_title: overrides.short_title ?? "IT Act 2000",
    source_url: overrides.source_url || "https://www.indiacode.nic.in/handle/123456789/1999",
    publisher: overrides.publisher || "India Code, Ministry of Law and Justice",
    document_type: overrides.document_type || "legislation",
    jurisdiction: overrides.jurisdiction || "India",
    version: overrides.version ?? "consolidated",
    publication_date: overrides.publication_date ?? "2000-06-09",
    section_ref: overrides.section_ref ?? "Section 66D",
    chapter_ref: overrides.chapter_ref ?? "Chapter XI",
    heading: overrides.heading ?? "Punishment for cheating by personation by using computer resource",
    page_start: overrides.page_start ?? 12,
    page_end: overrides.page_end ?? 12,
    content_hash: overrides.content_hash || "a".repeat(64),
    lexical_rank: overrides.lexical_rank ?? 1,
    semantic_rank: overrides.semantic_rank ?? 1,
    rrf_score: overrides.rrf_score ?? 0.032,
    source_tier: overrides.source_tier ?? "curated_official",
    commencement_status: overrides.commencement_status ?? "in_force",
    effective_from: overrides.effective_from ?? "2009-10-27",
    effective_to: overrides.effective_to ?? null,
    audience_scope: overrides.audience_scope ?? "general_public",
    provision_id: overrides.provision_id ?? null,
    subsection_ref: overrides.subsection_ref ?? null,
    has_proviso: overrides.has_proviso ?? false,
    has_explanation: overrides.has_explanation ?? false,
    chunk_index: overrides.chunk_index ?? 0,
  };
}

test("7-stage pipeline skips Tavily when approved corpus is sufficient and returns structured SafePath response", async () => {
  const observedPoolSizes: number[] = [];
  let observedJurisdiction: string | null = null;
  let webCalled = false;

  const chunks: CorpusChunkCandidate[] = [
    makeChunk({
      chunk_id: "zk_it66d",
      document_id: "doc-it",
      section_ref: "Section 66D",
      provision_id: "prov-66d",
      has_proviso: true,
      content:
        "Section 66D of the Information Technology Act 2000 addresses cheating by personation using a computer resource or fake profile, punishable with imprisonment up to 3 years and fine up to Rs 1 lakh.",
    }),
    makeChunk({
      chunk_id: "zk_ncrp",
      document_id: "doc-ncrp",
      title: "National Cyber Crime Reporting Portal FAQ",
      source_url: "https://cybercrime.gov.in/Webform/FAQ.aspx",
      publisher: "National Cyber Crime Reporting Portal, MHA",
      document_type: "faq",
      section_ref: "Reporting cybercrime",
      commencement_status: "guidance_active",
      content:
        "Victims can report online impersonation and harassment on cybercrime.gov.in or contact local police and helpline 1930.",
    }),
  ];

  const provisions: LegalProvisionHit[] = [
    {
      id: "prov-66d",
      document_id: "doc-it",
      act_key: "it-act-2000",
      provision_type: "section",
      provision_number: "66D",
      heading: "Punishment for cheating by personation by using computer resource",
      provision_text: "Whoever cheats by personating using any communication device or computer resource shall be punished.",
      proviso_text: "Provided that statutory ingredients of personation and dishonest intention must be established.",
      explanation_text: "Applies to fake profiles created using another person's photographs or identity.",
      jurisdiction: "India",
      source_url: "https://www.indiacode.nic.in/handle/123456789/1999",
      commencement_status: "in_force",
    },
  ];

  const expandedRows: ExpandedContextRow[] = [
    {
      chunk_id: "zk_it66d_sibling",
      seed_chunk_id: "zk_it66d",
      is_seed: false,
      document_id: "doc-it",
      chunk_index: 1,
      section_ref: "Section 66D",
      content: "Section 66C also covers identity theft involving fraudulent use of electronic signatures, passwords, or unique identification features.",
      proviso_text: "Provided that statutory ingredients of personation and dishonest intention must be established.",
    },
  ];

  const result = await executeLegalNavigatorPipeline(
    {
      query: "What are my rights if someone creates a fake Instagram profile using my photographs?",
      jurisdiction: "Maharashtra (India)",
      topic: "Preserving records", // Misleading UI hint must be ignored
      topK: 6,
    },
    {
      webResearchEnabled: true,
      embedQuery: async () => ({ vector: new Array(2048).fill(0.01), provider: "nvidia", model: "nvidia/nemotron-3.5-embed-1b", dimensions: 2048 }),
      searchChunksV3: async (params) => {
        observedPoolSizes.push(params.p_match_count);
        observedJurisdiction = params.p_jurisdiction;
        return chunks;
      },
      searchProvisions: async () => provisions,
      expandContext: async () => expandedRows,
      runWebResearch: async () => {
        webCalled = true;
        throw new Error("Should not call Tavily when corpus is sufficient");
      },
      generateAnswer: async () => ({
        model: "openai/gpt-oss-120b",
        content: JSON.stringify({
          answer_type: "legal",
          summary:
            "Creating a fake profile using your photographs implicates identity theft and cheating by personation provisions under Indian law, and you can seek platform takedown and report the incident through official portals.",
          immediate_safety: ["Avoid confronting the fake account directly while capturing the profile URL and handle."],
          legal_framework: [
            "Section 66D of the Information Technology Act, 2000 addresses cheating by personation using a computer resource.",
          ],
          applicable_provisions: [
            {
              provision: "Section 66D",
              act: "Information Technology Act, 2000",
              summary: "Addresses cheating by personation using a computer resource or fake profile, subject to statutory ingredients.",
              commencement_status: "in_force",
              citation_ids: ["zk_it66d"],
            },
          ],
          practical_next_steps: ["Review account privacy settings and document the fake profile handle."],
          reporting_options: ["Report the incident on cybercrime.gov.in or at local police."],
          evidence_preservation: ["Keep original unedited screenshots showing URLs and timestamps."],
          important_limitations: ["Statutory elements must be assessed on verified facts."],
          follow_up_questions: ["Is the account demanding money or sharing intimate images?"],
          claims: [
            {
              text: "Section 66D of the Information Technology Act 2000 addresses cheating by personation using a computer resource or fake profile, subject to statutory ingredients.",
              citation_ids: ["zk_it66d"],
            },
            {
              text: "Victims can report online impersonation on cybercrime.gov.in or to local police.",
              citation_ids: ["zk_ncrp"],
            },
          ],
        }),
      }),
    },
  );

  assert.equal(observedPoolSizes[0], 36);
  assert.equal(observedJurisdiction, "Maharashtra");
  assert.equal(webCalled, false);
  assert.equal(result.classification.primary_category, "impersonation_and_identity_misuse");
  assert.equal(result.classification.topic_hint_ignored, true);
  assert.equal(result.research.status, "skipped_sufficient_corpus");
  assert.deepEqual(result.research.trigger_reasons, []);
  assert.equal(result.retrieval.diagnostics.rpc_used, "search_knowledge_chunks_v3");
  assert.equal(result.retrieval.diagnostics.provisions_rpc_used, "search_legal_provisions");
  assert.equal(result.retrieval.diagnostics.expanded_context_chunks, 1);
  assert.equal(result.retrieval.sufficiency_status, "sufficient");
  assert.equal(result.answer.status, "grounded");
  assert.equal(result.answer.answer_type, "legal");
  assert.ok(result.answer.summary && result.answer.summary.length > 0);
  assert.equal(result.answer.text, result.answer.summary);
  assert.equal(result.answer.applicable_provisions.length, 1);
  assert.equal(result.answer.applicable_provisions[0].citation_ids[0], "C1");
  assert.equal(result.answer.claims[0].citation_ids[0], "C1");
  assert.equal(result.answer.claims[0].citation_chunk_ids[0], "zk_it66d");
  assert.equal(result.citations[0].source_tier, "curated_official");
});

test("triggers Tavily on current-status / partial corpus, separates live_official vs secondary_context, and falls back v3 -> v2 -> v1", async () => {
  let v3Tried = false;
  let v2Tried = false;
  let v1Tried = false;
  let webTriggerReasons: string[] = [];

  const result = await executeLegalNavigatorPipeline(
    {
      query: "What is the current status of DPDP Rules 2025 commencement as of 2026-12-08?",
      jurisdiction: "India",
      asOfDate: "2026-12-08",
    },
    {
      webResearchEnabled: true,
      searchChunksV3: async () => {
        v3Tried = true;
        throw new Error("v3 not migrated");
      },
      searchChunksV2: async () => {
        v2Tried = true;
        throw new Error("v2 not migrated");
      },
      searchChunksV1: async () => {
        v1Tried = true;
        return [
          makeChunk({
            chunk_id: "zk_dpdp_act",
            document_id: "doc-dpdp",
            title: "Digital Personal Data Protection Act, 2023",
            section_ref: "Section 1",
            commencement_status: "partially_commenced",
            content: "Section 1 of the Digital Personal Data Protection Act 2023 provides for phased commencement on appointed dates.",
          }),
        ];
      },
      runWebResearch: async (classification, triggers) => {
        webTriggerReasons = triggers;
        return runQuestionSpecificResearch(classification, {
          apiKey: "synthetic-key",
          searchUrl: "https://search.example.invalid/search",
          triggerReasons: triggers,
          fetchImpl: async (input) => {
            const url = new URL(String(input));
            if (url.pathname.endsWith("/search")) {
              return new Response(
                JSON.stringify({
                  results: [
                    { title: "MeitY DPDP Notification", url: "https://www.meity.gov.in/dpdp-commencement", content: "Official MeitY commencement details", published_date: "2025-11-14" },
                    { title: "Tech Blog Summary", url: "https://techblog.example/dpdp", content: "Secondary blog summary" },
                  ],
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            }
            if (url.hostname === "www.meity.gov.in") {
              return new Response(
                `<html><head><title>MeitY DPDP Rules 2025</title></head><body>${Array.from({ length: 45 }, () => "Official MeitY notification clarifies Digital Personal Data Protection Rules 2025 phased commencement dates.").join(" ")}</body></html>`,
                { status: 200, headers: { "content-type": "text/html" } },
              );
            }
            return new Response(
              `<html><head><title>Tech Blog Summary</title></head><body>${Array.from({ length: 45 }, () => "A private blog commenting on DPDP Rules 2025 and compliance timelines.").join(" ")}</body></html>`,
              { status: 200, headers: { "content-type": "text/html" } },
            );
          },
        });
      },
      generateAnswer: async () => ({
        model: "openai/gpt-oss-120b",
        content: JSON.stringify({
          answer_type: "legal",
          summary: "The Digital Personal Data Protection Act 2023 and DPDP Rules 2025 follow phased commencement across appointed dates.",
          legal_framework: ["DPDP Act 2023 Section 1 provides for phased commencement."],
          applicable_provisions: [],
          practical_next_steps: [],
          reporting_options: [],
          evidence_preservation: [],
          important_limitations: [],
          follow_up_questions: [],
          claims: [
            {
              text: "Section 1 of the Digital Personal Data Protection Act 2023 provides for phased commencement on appointed dates.",
              citation_ids: ["zk_dpdp_act"],
            },
          ],
        }),
      }),
    },
  );

  assert.equal(v3Tried, true);
  assert.equal(v2Tried, true);
  assert.equal(v1Tried, true);
  assert.equal(result.retrieval.diagnostics.rpc_used, "search_knowledge_chunks");
  assert.ok(webTriggerReasons.includes("recent_amendment_or_commencement_check"));
  assert.ok(webTriggerReasons.includes("current_legal_status_requested"));
  assert.equal(result.research.status, "completed");
  assert.equal(result.research.sources.some((s) => s.source_tier === "live_official"), true);
  assert.equal(result.research.sources.some((s) => s.source_tier === "secondary_context"), true);
  // Secondary web source MUST NOT be in answerable citations[]
  assert.equal(result.citations.some((c) => c.source_tier === "secondary_context"), false);
  assert.equal(result.citations.some((c) => c.source_tier === "live_official"), true);
  assert.ok(result.answer.important_limitations.some((l) => /provisional/i.test(l)));
});

test("immediate danger urgent handoff short-circuits without retrieval, Tavily, or LLM", async () => {
  let calledExternal = false;
  const result = await executeLegalNavigatorPipeline(
    { query: "Someone is outside my house trying to break into my flat right now" },
    {
      embedQuery: async () => {
        calledExternal = true;
        return null;
      },
      searchChunksV3: async () => {
        calledExternal = true;
        return [];
      },
      runWebResearch: async () => {
        calledExternal = true;
        throw new Error("must not run");
      },
      generateAnswer: async () => {
        calledExternal = true;
        return { content: null, model: "" };
      },
    },
  );

  assert.equal(calledExternal, false);
  assert.equal(result.triage.blocked, true);
  assert.equal(result.answer.status, "blocked");
  assert.equal(result.answer.answer_type, "urgent_handoff");
  assert.match(result.safety_notice || "", /\b112\b/);
  assert.equal(result.research.status, "not_run");
});

test("abstains explicitly when neither corpus nor web research yields supporting sources", async () => {
  const result = await executeLegalNavigatorPipeline(
    { query: "What is the exact registration fee for a municipal pet license in Pune?" },
    {
      webResearchEnabled: false,
      searchChunksV3: async () => [],
    },
  );

  assert.equal(result.answer.status, "no_supporting_sources");
  assert.equal(result.answer.answer_type, "abstention");
  assert.deepEqual(result.answer.claims, []);
  assert.equal(result.citations.length, 0);
  assert.ok(result.warnings.some((w) => /do not contain a supporting passage/i.test(w)));
});

test("complex query decomposition, controlled expansion, and structured LLM classifier fallback work safely", async () => {
  const det = classifyAndRedactQuery({
    query: "Someone in Mumbai is blackmailing me with morphed intimate photos on Instagram. What laws apply, how do I report to police, and how do I save screenshots?",
    jurisdiction: "Not sure yet",
    topic: "Preserving records",
  });
  assert.equal(det.jurisdiction, "Maharashtra");
  assert.equal(det.answer_complexity, "complex");
  const subQueries = decomposeComplexQuery(det);
  assert.ok(subQueries.length >= 2 && subQueries.length <= 4);

  const expanded = expandSearchQuery(det.redacted_query, det);
  assert.match(expanded.expanded_query, /66E|BNS|Maharashtra/i);
  assert.ok(expanded.applied_expansions.length >= 2);

  // LLM classifier fails/returns invalid enum -> falls back deterministically
  const fallback = await classifyQuestionWithLlm(det, {
    baseUrl: "https://groq.example/v1",
    apiKey: "synthetic",
    provider: "groq",
    model: "openai/gpt-oss-120b",
    fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: "not-json" } }] }), { status: 200 }),
  });
  assert.equal(fallback.classification_source, "deterministic");
  assert.equal(fallback.primary_category, det.primary_category);

  // LLM classifier tries to downgrade impersonation to evidence_preservation -> safeguard blocks downgrade
  const impDet = classifyAndRedactQuery({
    query: "Someone made a fake Instagram profile using my photos",
    topic: "Preserving records",
  });
  const guarded = await classifyQuestionWithLlm(impDet, {
    baseUrl: "https://groq.example/v1",
    apiKey: "synthetic",
    provider: "groq",
    model: "openai/gpt-oss-120b",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  primary_category: "evidence_preservation",
                  secondary_intents: ["rights_and_protections"],
                  jurisdiction: "India",
                  answer_complexity: "legal",
                }),
              },
            },
          ],
        }),
        { status: 200 },
      ),
  });
  assert.equal(guarded.primary_category, "impersonation_and_identity_misuse");
  assert.equal(guarded.classification_source, "llm_validated");
});

test("pipeline demotes organizational CERT-In duties for citizen victims and withholds misapplied 6-hour citizen claims", async () => {
  const certInChunk = makeChunk({
    chunk_id: "zk_certin_org",
    document_id: "doc-certin",
    title: "CERT-In Cyber Security Directions, 2022",
    source_url: "https://www.cert-in.org.in/PDF/CERT-In_Directions_70B_28.04.2022.pdf",
    publisher: "CERT-In, MeitY",
    document_type: "direction",
    section_ref: "Direction 20(3)/2022",
    audience_scope: "organizational_reporting",
    commencement_status: "in_force",
    content:
      "Service providers, intermediaries, data centres, and bodies corporate shall report specified cyber incidents to CERT-In within 6 hours of noticing such incidents.",
  });
  const ncrpChunk = makeChunk({
    chunk_id: "zk_ncrp_citizen",
    document_id: "doc-ncrp",
    title: "National Cyber Crime Reporting Portal",
    source_url: "https://cybercrime.gov.in/Webform/FAQ.aspx",
    publisher: "NCRP, MHA",
    document_type: "faq",
    section_ref: "Citizen reporting",
    audience_scope: "general_public",
    commencement_status: "guidance_active",
    content:
      "Individual citizens experiencing online harassment or cybercrime can report via cybercrime.gov.in or helpline 1930 and local police.",
  });

  const result = await executeLegalNavigatorPipeline(
    { query: "How do I report online harassment as an individual victim in India?", jurisdiction: "India" },
    {
      webResearchEnabled: false,
      searchChunksV3: async () => [certInChunk, ncrpChunk],
      generateAnswer: async () => ({
        model: "openai/gpt-oss-120b",
        content: JSON.stringify({
          answer_type: "practical",
          summary: "Individual citizens can report online harassment on cybercrime.gov.in or via helpline 1930.",
          reporting_options: ["Report on cybercrime.gov.in or call 1930."],
          claims: [
            {
              text: "Individual citizens can report online harassment via cybercrime.gov.in or helpline 1930.",
              citation_ids: ["zk_ncrp_citizen"],
            },
            {
              text: "As a citizen victim, you must report cyber incidents to CERT-In within 6 hours.",
              citation_ids: ["zk_certin_org"],
            },
          ],
        }),
      }),
    },
  );

  // Citizen-facing NCRP chunk should rank ahead of organizational CERT-In chunk
  assert.equal(result.citations[0].chunk_id, "zk_ncrp_citizen");
  assert.equal(result.answer.status, "grounded");
  // Misleading 6-hour citizen claim must be withheld
  assert.equal(result.answer.claims.length, 1);
  assert.doesNotMatch(result.answer.claims[0].text, /6 hours/);
  assert.ok(result.answer.important_limitations.some((l) => /service providers|intermediaries/i.test(l)));
});

test("pipeline preserves phased commencement status across DPDP 2025/2026/2027 dates and blocks future-active claims", async () => {
  const phase2Chunk = makeChunk({
    chunk_id: "zk_dpdp_cm",
    document_id: "doc-dpdp-rules",
    title: "Digital Personal Data Protection Rules, 2025",
    source_url: "https://www.meity.gov.in/dpdp-rules-2025",
    publisher: "MeitY",
    document_type: "rule",
    section_ref: "Rule 4",
    commencement_status: "in_force",
    effective_from: "2026-11-13",
    content: "Rule 4 and First Schedule governing Consent Manager registration came into force on 2026-11-13.",
  });
  const phase3Chunk = makeChunk({
    chunk_id: "zk_dpdp_r8",
    document_id: "doc-dpdp-rules",
    title: "Digital Personal Data Protection Rules, 2025",
    source_url: "https://www.meity.gov.in/dpdp-rules-2025",
    publisher: "MeitY",
    document_type: "rule",
    section_ref: "Rule 8",
    commencement_status: "future_commencement",
    effective_from: "2027-05-13",
    content: "Rule 8 security safeguards and erasure obligations come into force on 2027-05-13 (18 months after notification).",
  });

  const result = await executeLegalNavigatorPipeline(
    {
      query: "Which DPDP Rules 2025 provisions apply as of 2026-12-08?",
      jurisdiction: "India",
      asOfDate: "2026-12-08",
    },
    {
      webResearchEnabled: false,
      searchChunksV3: async () => [phase3Chunk, phase2Chunk],
      generateAnswer: async () => ({
        model: "openai/gpt-oss-120b",
        content: JSON.stringify({
          answer_type: "legal",
          summary: "Consent Manager registration under Rule 4 is in force from 2026-11-13, whereas Rule 8 obligations take effect later on 2027-05-13.",
          applicable_provisions: [
            {
              provision: "Rule 4",
              act: "DPDP Rules, 2025",
              summary: "Consent Manager registration obligations in force from 2026-11-13.",
              commencement_status: "in_force",
              citation_ids: ["zk_dpdp_cm"],
            },
            {
              provision: "Rule 8",
              act: "DPDP Rules, 2025",
              summary: "Security safeguards and erasure obligations scheduled for 2027-05-13 (future commencement).",
              commencement_status: "future_commencement",
              citation_ids: ["zk_dpdp_r8"],
            },
          ],
          claims: [
            {
              text: "Rule 4 Consent Manager registration came into force on 2026-11-13.",
              citation_ids: ["zk_dpdp_cm"],
            },
            {
              text: "Rule 8 security safeguards are currently in force now.",
              citation_ids: ["zk_dpdp_r8"],
            },
          ],
        }),
      }),
    },
  );

  // In-force Rule 4 ranks above future_commencement Rule 8
  assert.equal(result.citations[0].chunk_id, "zk_dpdp_cm");
  assert.equal(result.answer.applicable_provisions.length, 2);
  assert.equal(result.answer.applicable_provisions[0].commencement_status, "in_force");
  assert.equal(result.answer.applicable_provisions[1].commencement_status, "future_commencement");
  // Claim falsely asserting Rule 8 is currently in force now must be withheld
  assert.equal(result.answer.claims.length, 1);
  assert.match(result.answer.claims[0].text, /Rule 4/);
});

test("pipeline formats parenthesized subsection_ref without double parens and enforces authoritative provision commencement_status", async () => {
  const bnsSubChunk = makeChunk({
    chunk_id: "zk_bns78_sub2",
    document_id: "doc-bns",
    title: "Bharatiya Nyaya Sanhita, 2023",
    section_ref: "Section 78",
    subsection_ref: "(2)",
    commencement_status: "in_force",
    content: "Whoever commits the offence of stalking under Section 78(2) shall be punished on first conviction.",
  });
  const repealed66aChunk = makeChunk({
    chunk_id: "zk_it66a_rep",
    document_id: "doc-it",
    title: "Information Technology Act, 2000",
    section_ref: "Section 66A",
    commencement_status: "repealed",
    content: "Section 66A was struck down and formally omitted by Jan Vishwas Act 2023.",
  });

  const result = await executeLegalNavigatorPipeline(
    {
      query: "What does Section 78(2) of BNS say about stalking?",
      jurisdiction: "India",
    },
    {
      webResearchEnabled: false,
      searchChunksV3: async () => [bnsSubChunk, repealed66aChunk],
      generateAnswer: async () => ({
        model: "openai/gpt-oss-120b",
        content: JSON.stringify({
          answer_type: "legal",
          summary: "Section 78(2) of the BNS punishes the offence of stalking.",
          applicable_provisions: [
            {
              provision: "Section 78(2)",
              act: "BNS, 2023",
              summary: "Whoever commits stalking under Section 78(2) shall be punished on first conviction.",
              commencement_status: "unknown",
              citation_ids: ["zk_bns78_sub2"],
            },
            {
              provision: "Section 66A",
              act: "IT Act, 2000",
              summary: "Section 66A was struck down and formally omitted by Jan Vishwas Act 2023.",
              commencement_status: "in_force",
              citation_ids: ["zk_it66a_rep"],
            },
          ],
          claims: [
            {
              text: "Whoever commits stalking under Section 78(2) shall be punished on first conviction.",
              citation_ids: ["zk_bns78_sub2"],
            },
          ],
        }),
      }),
    },
  );

  const bnsCitation = result.citations.find((c) => c.chunk_id === "zk_bns78_sub2");
  assert.ok(bnsCitation);
  assert.equal(bnsCitation.section, "Section 78(2)");
  assert.doesNotMatch(bnsCitation.section, /\(\(/);
  assert.equal(result.answer.status, "grounded");
  assert.equal(result.answer.applicable_provisions.length, 1);
  assert.equal(result.answer.applicable_provisions[0].provision, "Section 78(2)");
  assert.equal(result.answer.applicable_provisions[0].commencement_status, "in_force");
});

test("embedding config defaults to nvidia/nemotron-3.5-embed-1b, 2048 dims, and allows ZENOM_EMBEDDING_MODEL override", () => {
  const env = (values: Record<string, string>) => (name: string) => values[name];
  const cfg = resolveEmbeddingConfig(env({ NVIDIA_API_KEY: "synthetic-nvidia-key" }));
  assert.equal(cfg.provider, DEFAULT_EMBEDDING_PROVIDER);
  assert.equal(cfg.provider, "nvidia");
  assert.equal(cfg.model, DEFAULT_EMBEDDING_MODEL);
  assert.equal(cfg.model, "nvidia/nemotron-3.5-embed-1b");
  assert.equal(cfg.dimensions, EMBEDDING_DIMENSIONS);
  assert.equal(cfg.dimensions, 2048);
  assert.equal(cfg.baseUrl, DEFAULT_NVIDIA_EMBEDDING_BASE_URL);

  const overridden = resolveEmbeddingConfig(env({
    NVIDIA_API_KEY: "synthetic-nvidia-key",
    ZENOM_EMBEDDING_MODEL: "nvidia/custom-embed",
  }));
  assert.equal(overridden.model, "nvidia/custom-embed");

  assert.throws(() => resolveEmbeddingConfig(env({})), /NVIDIA embedding provider is not configured/);
  assert.throws(() => resolveEmbeddingConfig(env({
    NVIDIA_API_KEY: "synthetic-nvidia-key",
    ZENOM_EMBEDDING_DIMENSIONS: "1536",
  })), /must be 2048/);
});

test("NVIDIA query embedding request uses input_type query and strictly validates 2048-dim output", () => {
  const payload = buildNvidiaQueryEmbeddingRequest("What are my rights?", DEFAULT_EMBEDDING_MODEL);
  assert.equal(payload.model, "nvidia/nemotron-3.5-embed-1b");
  assert.equal(payload.input_type, "query");
  assert.deepEqual(payload.input, ["What are my rights?"]);

  const vec2048 = new Array(2048).fill(0.05);
  const parsed = parseNvidiaEmbeddingResponse(
    { data: [{ index: 0, embedding: vec2048 }] },
    { provider: "nvidia", model: DEFAULT_EMBEDDING_MODEL, dimensions: 2048 },
  );
  assert.equal(parsed.model, "nvidia/nemotron-3.5-embed-1b");
  assert.equal(parsed.dimensions, 2048);
  assert.equal(parsed.vector.length, 2048);

  assert.throws(() => validateEmbeddingVector(new Array(1536).fill(0.1), 2048), /vector\(2048\)/);
  assert.throws(() => validateEmbeddingVector([Number.NaN, ...new Array(2047).fill(0)], 2048), /vector\(2048\)/);
  assert.throws(
    () => parseNvidiaEmbeddingResponse(
      { data: [{ index: 1, embedding: vec2048 }] },
      { provider: "nvidia", model: DEFAULT_EMBEDDING_MODEL, dimensions: 2048 },
    ),
    /index did not match/,
  );
});

test("pipeline retries once on invalid_provider_output and passes citation validation when valid JSON is returned", async () => {
  const chunk = makeChunk({
    chunk_id: "zk_retry_66d",
    document_id: "doc-it",
    section_ref: "Section 66D",
    content: "Section 66D of the Information Technology Act 2000 addresses cheating by personation using a computer resource.",
  });
  let calls = 0;
  const result = await executeLegalNavigatorPipeline(
    { query: "Someone is impersonating me online using my photos in Maharashtra.", jurisdiction: "Maharashtra" },
    {
      webResearchEnabled: false,
      searchChunksV3: async () => [chunk],
      generateAnswer: async () => {
        calls += 1;
        if (calls === 1) {
          return { content: '{"answer_type":"legal","summary":"truncated mid-string', model: "nvidia/nemotron-3.5-bolt-e4b" };
        }
        return {
          model: "nvidia/nemotron-3.5-bolt-e4b",
          content: `Here is the structured response:\n\`\`\`json\n${JSON.stringify({
            answer_type: "legal",
            summary: "Online impersonation using another person's identity may implicate Section 66D of the IT Act.",
            claims: [
              {
                text: "Section 66D of the Information Technology Act 2000 addresses cheating by personation using a computer resource.",
                citation_ids: ["zk_retry_66d"],
              },
            ],
          })}\n\`\`\``,
        };
      },
    },
  );

  assert.equal(calls, 2);
  assert.equal(result.answer.status, "grounded");
  assert.equal(result.answer.claims.length, 1);
  assert.equal(result.retrieval.diagnostics.generation_status, "grounded");
  assert.equal(result.retrieval.diagnostics.generation_attempts, 2);
  assert.equal(result.retrieval.diagnostics.generation_error, null);
});

test("pipeline abstains safely with diagnostics after bounded retry fails and never retries fabricated citation audits", async () => {
  const chunk = makeChunk({
    chunk_id: "zk_safe_66d",
    document_id: "doc-it",
    section_ref: "Section 66D",
    content: "Section 66D of the Information Technology Act 2000 addresses cheating by personation using a computer resource.",
  });

  // 1) Repeated malformed JSON stops after 2 bounded attempts with safe abstention + diagnostics
  let malformedCalls = 0;
  const malformedResult = await executeLegalNavigatorPipeline(
    { query: "What applies to fake profile impersonation?", jurisdiction: "India" },
    {
      webResearchEnabled: false,
      searchChunksV3: async () => [chunk],
      generateAnswer: async () => {
        malformedCalls += 1;
        return { content: "not valid json {", model: "nvidia/nemotron-3.5-bolt-e4b" };
      },
    },
  );
  assert.equal(malformedCalls, 2);
  assert.equal(malformedResult.answer.status, "invalid_provider_output");
  assert.equal(malformedResult.answer.answer_type, "abstention");
  assert.deepEqual(malformedResult.answer.claims, []);
  assert.equal(malformedResult.retrieval.diagnostics.generation_status, "invalid_provider_output");
  assert.equal(malformedResult.retrieval.diagnostics.generation_attempts, 2);
  assert.equal(malformedResult.retrieval.diagnostics.generation_error, "malformed_json");

  // 2) Fabricated citation ID fails audit immediately without retrying or bypassing audit
  let auditCalls = 0;
  const auditFailedResult = await executeLegalNavigatorPipeline(
    { query: "What applies to fake profile impersonation?", jurisdiction: "India" },
    {
      webResearchEnabled: false,
      searchChunksV3: async () => [chunk],
      generateAnswer: async () => {
        auditCalls += 1;
        return {
          model: "nvidia/nemotron-3.5-bolt-e4b",
          content: JSON.stringify({
            answer_type: "legal",
            summary: "Fabricated summary.",
            claims: [{ text: "Fabricated claim.", citation_ids: ["zk_fabricated_nonexistent"] }],
          }),
        };
      },
    },
  );
  assert.equal(auditCalls, 1);
  assert.equal(auditFailedResult.answer.status, "citation_audit_failed");
  assert.equal(auditFailedResult.answer.answer_type, "abstention");
  assert.deepEqual(auditFailedResult.answer.claims, []);
  assert.equal(auditFailedResult.retrieval.diagnostics.generation_error, "citation_audit_failed");
});
