import assert from "node:assert/strict";
import { test } from "node:test";
import {
  answerableResearchChunks,
  auditGeneratedClaims,
  canonicalizeUrl,
  classifyAndRedactQuery,
  classifySafetyTriage,
  GENERAL_SAFETY_GUIDANCE,
  IMMEDIATE_DANGER_NOTICE,
  inspectResearchHtml,
  runQuestionSpecificResearch,
  stripCitationTokens,
  type CitationContext,
  type ResearchCandidate,
} from "../supabase/functions/_shared/legal-research.ts";

const candidate = (url: string): ResearchCandidate => ({
  title: "Synthetic legal source",
  url,
  canonical_url: canonicalizeUrl(url),
  snippet: null,
  publisher: null,
  publication_date: null,
  search_rank: 1,
});

const sufficientHtml = (title = "Official legal guidance") => `<html><head><title>${title}</title><link rel="canonical" href="https://mha.gov.in/guidance" /></head><body>${Array.from({ length: 45 }, (_, index) => `The authority guidance explains how to preserve original records and messages for reporting purposes under the applicable procedure, paragraph ${index + 1}.`).join(" ")}</body></html>`;

test("classifies the question and redacts direct identifiers before search", () => {
  const result = classifyAndRedactQuery({
    query: "How do I report repeated messages? Email alice@example.com, phone +91 98765 43210, PAN ABCDE1234F, case ID 9a4a8d6d-4b8d-4c58-82e0-9e4b0bfe2d5b",
    jurisdiction: "India",
    topic: "Reporting options",
  });
  assert.equal(result.jurisdiction, "India");
  assert.equal(result.query_kind, "reporting");
  assert.equal(result.sensitivity, "contains_identifiers");
  assert.doesNotMatch(result.search_query, /alice@example\.com|98765|ABCDE1234F|9a4a8d6d-4b8d-4c58-82e0-9e4b0bfe2d5b/i);
  assert.match(result.search_query, /\[REDACTED_EMAIL\]|\[REDACTED_PHONE\]|\[REDACTED_PAN\]|\[REDACTED_ID\]/);
  assert.ok(result.redactions.length >= 4);
});

test("canonicalizes public HTTPS URLs and rejects unsafe schemes or hosts", () => {
  assert.equal(
    canonicalizeUrl("HTTPS://WWW.Example.gov.in/path///?utm_source=search&b=2&a=1#fragment"),
    "https://www.example.gov.in/path?a=1&b=2",
  );
  assert.equal(canonicalizeUrl("http://example.gov.in/page"), null);
  assert.equal(canonicalizeUrl("https://localhost/private"), null);
  assert.equal(canonicalizeUrl("https://user:password@example.gov.in/page"), null);
});

test("verifies sufficient HTML into exact source and chunk records, while rejecting weak content", async () => {
  const verified = await inspectResearchHtml(candidate("https://mha.gov.in/guidance?utm_campaign=fixture"), sufficientHtml(), {
    status: 200,
    contentType: "text/html; charset=utf-8",
    retrievedAt: "2026-10-19T00:00:00.000Z",
  });
  assert.equal(verified.verification_status, "verified");
  assert.equal(verified.approval_status, "pending");
  assert.equal(verified.source_quality, "official_primary");
  assert.equal(verified.canonical_url, "https://mha.gov.in/guidance");
  assert.ok(verified.content_hash);
  assert.ok(verified.chunks.length >= 1);
  assert.ok(verified.chunks.every((chunk) => chunk.source_id === verified.source_id && chunk.content_hash.length === 64));

  const insufficient = await inspectResearchHtml(candidate("https://mha.gov.in/tiny"), "<html><body>Too short.</body></html>", { status: 200, contentType: "text/html" });
  assert.equal(insufficient.verification_status, "rejected");
  assert.deepEqual(insufficient.chunks, []);

  const unsupported = await inspectResearchHtml(candidate("https://mha.gov.in/file.pdf"), sufficientHtml(), { status: 200, contentType: "application/pdf" });
  assert.equal(unsupported.verification_status, "rejected");
  assert.match(unsupported.verification_reasons[0], /unsupported_content_type/);
});

test("runs bounded Tavily research with the redacted query and session-scoped sources", async () => {
  const classification = classifyAndRedactQuery({ query: "How do I report email alice@example.com?", jurisdiction: "India", topic: "Reporting options" });
  let observedSearch = "";
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/search")) {
      const body = JSON.parse(String(init?.body || "{}")) as { query?: string; api_key?: string };
      observedSearch = body.query || "";
      assert.equal(body.api_key, "synthetic-server-only-key");
      return new Response(JSON.stringify({ results: [{ title: "Guidance", url: "https://mha.gov.in/guidance", content: "Official guidance", published_date: "2026-10-18" }, { title: "Unsafe", url: "http://example.invalid/unsafe", content: "Unsafe" }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(sufficientHtml(), { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  };
  const result = await runQuestionSpecificResearch(classification, { apiKey: "synthetic-server-only-key", searchUrl: "https://search.example.invalid/search", fetchImpl, maxSources: 1 });
  assert.doesNotMatch(observedSearch, /alice@example\.com/i);
  assert.equal(result.provider, "tavily");
  assert.equal(result.verified_source_count, 1);
  assert.equal(result.sources[0].approval_status, "pending");
  assert.equal(result.sources[0].verification_status, "verified");
  assert.equal(result.sources[0].publication_date, "2026-10-18");
});

test("secondary web pages remain traceable but cannot support generated legal claims", async () => {
  const secondary = await inspectResearchHtml(candidate("https://example.com/guidance"), sufficientHtml(), { status: 200, contentType: "text/html" });
  assert.equal(secondary.verification_status, "verified");
  assert.equal(secondary.source_quality, "other");
  assert.deepEqual(answerableResearchChunks(secondary.chunks), []);
});

test("follows validated redirects to verifiable sources but rejects unsafe redirect targets", async () => {
  const classification = classifyAndRedactQuery({ query: "How do I preserve evidence of stalking?", jurisdiction: "India" });
  const requested: string[] = [];
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/search")) {
      return new Response(JSON.stringify({ results: [
        { title: "Redirecting official source", url: "https://mha.gov.in/guidance", content: "Official guidance" },
        { title: "Unsafe redirect target", url: "https://example.com/redirect-private", content: "Unsafe" },
      ] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    requested.push(url.toString());
    if (url.hostname === "mha.gov.in" && !url.pathname.endsWith("/")) return new Response(null, { status: 301, headers: { location: `${url.pathname}/` } });
    if (url.hostname === "example.com") return new Response(null, { status: 302, headers: { location: "https://localhost/private" } });
    return new Response(sufficientHtml(), { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  };
  const result = await runQuestionSpecificResearch(classification, { apiKey: "synthetic-server-only-key", searchUrl: "https://search.example.invalid/search", fetchImpl, maxSources: 2 });
  assert.equal(result.verified_source_count, 1);
  const verified = result.sources.find((source) => source.verification_status === "verified");
  assert.ok(verified);
  assert.equal(verified.host, "mha.gov.in");
  assert.deepEqual(
    requested.filter((value) => value.startsWith("https://mha.gov.in")),
    ["https://mha.gov.in/guidance", "https://mha.gov.in/guidance/"],
  );
  const unsafe = result.sources.find((source) => source.verification_reasons.includes("redirected_to_non_https_or_private_url"));
  assert.ok(unsafe);
  assert.deepEqual(unsafe.chunks, []);
});

test("Tavily search failure is explicit and produces no fabricated sources", async () => {
  const classification = classifyAndRedactQuery({ query: "What official reporting options exist?", jurisdiction: "India" });
  const result = await runQuestionSpecificResearch(classification, {
    apiKey: "synthetic-server-only-key",
    searchUrl: "https://search.example.invalid/search",
    fetchImpl: async () => { throw new Error("synthetic network failure"); },
  });
  assert.equal(result.status, "search_failed");
  assert.equal(result.provider, "tavily");
  assert.deepEqual(result.chunks, []);
  assert.match(result.warnings[0], /could not be reached/);
});

test("safety triage stays calm for hypothetical, negated, and online questions but flags present danger", () => {
  assert.equal(classifySafetyTriage("someone is following me right now and I am alone at the bus stop"), "immediate_danger");
  assert.equal(classifySafetyTriage("there is someone outside my house trying to open the gate"), "immediate_danger");
  assert.equal(classifySafetyTriage("someone is threatening me right now on whatsapp"), "immediate_danger");
  assert.equal(classifySafetyTriage("someone is stalking me what should i do"), "ongoing_stalking_or_threats");
  assert.equal(classifySafetyTriage("he was following me yesterday, what should I do"), "ongoing_stalking_or_threats");
  assert.equal(classifySafetyTriage("what if a stranger follows me home someday"), "ongoing_stalking_or_threats");
  assert.equal(classifySafetyTriage("what should I do if someone keeps messaging and abusing me"), "online_harassment");
  assert.equal(classifySafetyTriage("I don't feel safe on Instagram, someone keeps messaging me"), "online_harassment");
  assert.equal(classifySafetyTriage("I am not in immediate danger, but someone keeps sending me abusive messages"), "online_harassment");
  assert.equal(classifySafetyTriage("what is the official emergency number in India"), "non_urgent");
});

test("approved fallback guidance and citation stripping keep answers short and clean", () => {
  for (const category of ["immediate_danger", "ongoing_stalking_or_threats", "online_harassment"] as const) {
    const text = GENERAL_SAFETY_GUIDANCE[category]!;
    assert.ok(text.split(/\s+/).length <= 70, `${category} fallback must stay short`);
    assert.doesNotMatch(text, /http|zk_|\[\w/);
  }
  assert.match(IMMEDIATE_DANGER_NOTICE, /\b112\b/);
  assert.equal(
    stripCitationTokens("Move to safety [zk_abc123def456ghi789] first [C1], and keep records [research-source-ab12cd34ef56ab12cd34ef56ab12cd34-chunk-0]zk_deadbeefdeadbeef safe."),
    "Move to safety first, and keep records safe.",
  );
});

test("withholds claims with missing IDs or missing source-text support", () => {
  const context: CitationContext[] = [{
    chunk_id: "research-source-1-chunk-0",
    source_id: "research-source-1",
    content: "The authority requires preserving original records and messages for reporting.",
  }];
  const valid = auditGeneratedClaims({
    answer: "Preserve the original records before reporting.",
    claims: [{ text: "The authority requires preserving original records.", citation_ids: ["research-source-1-chunk-0"] }],
  }, context);
  assert.equal(valid.valid, true);
  assert.deepEqual(valid.claims[0].citation_source_ids, ["research-source-1"]);
  const sourceCitation = auditGeneratedClaims({
    answer: "Preserve original records.",
    claims: [{ text: "The authority requires preserving original records.", citation_ids: ["research-source-1"] }],
  }, context);
  assert.equal(sourceCitation.valid, true);
  assert.deepEqual(sourceCitation.claims[0].citation_chunk_ids, ["research-source-1-chunk-0"]);

  const wrongId = auditGeneratedClaims({ answer: "Unsupported.", claims: [{ text: "Unsupported claim.", citation_ids: ["not-retrieved"] }] }, context);
  assert.equal(wrongId.valid, false);
  assert.equal(wrongId.answer, null);

  const unsupported = auditGeneratedClaims({ answer: "A separate claim.", claims: [{ text: "The statute creates a tax exemption for vehicles.", citation_ids: ["research-source-1-chunk-0"] }] }, context);
  assert.equal(unsupported.valid, false);
  assert.ok(unsupported.failures.includes("claim_1_source_text_support_missing"));
});
