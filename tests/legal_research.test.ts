import assert from "node:assert/strict";
import { test } from "node:test";
import {
  answerableResearchChunks,
  auditGeneratedClaims,
  canonicalizeUrl,
  classifyAndRedactQuery,
  inspectResearchHtml,
  runQuestionSpecificResearch,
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
