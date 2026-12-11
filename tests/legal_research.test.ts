import assert from "node:assert/strict";
import { test } from "node:test";
import {
  answerableResearchChunks,
  auditGeneratedClaims,
  canTierSupportClaims,
  canonicalizeUrl,
  classifyAndRedactQuery,
  classifySafetyTriage,
  classifySourceTrust,
  GENERAL_SAFETY_GUIDANCE,
  IMMEDIATE_DANGER_NOTICE,
  inspectResearchHtml,
  lookupOfficialSource,
  QUESTION_INTENTS,
  redactIdentifiers,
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

test("topic hint never overrides clear question intent and Auto-detect works cleanly", () => {
  const impersonation = classifyAndRedactQuery({
    query: "What are my rights if someone creates a fake Instagram profile using my photographs?",
    jurisdiction: "India",
    topic: "Preserving records",
  });
  assert.equal(impersonation.primary_category, "impersonation_and_identity_misuse");
  assert.notEqual(impersonation.query_kind, "preservation");
  assert.equal(impersonation.topic_hint_ignored, true);
  assert.ok(impersonation.secondary_intents.includes("rights_and_protections"));

  const autoTopic = classifyAndRedactQuery({
    query: "Someone is threatening to leak my private intimate photos unless I pay Rs 50,000 in Mumbai",
    jurisdiction: "Maharashtra (India)",
    topic: "Auto-detect",
  });
  assert.equal(autoTopic.jurisdiction, "Maharashtra");
  assert.equal(autoTopic.topic_hint_ignored, false);
  assert.ok(
    autoTopic.primary_category === "non_consensual_intimate_content" ||
      autoTopic.primary_category === "blackmail_and_extortion",
  );
  assert.ok(autoTopic.secondary_intents.length >= 1);

  const vagueFallback = classifyAndRedactQuery({
    query: "What should I do next?",
    jurisdiction: "India",
    topic: "Preserving records",
  });
  assert.equal(vagueFallback.primary_category, "evidence_preservation");
  assert.equal(vagueFallback.query_kind, "preservation");
});

test("supports all 19 SafePath question intents and Maharashtra vs India jurisdiction detection", () => {
  assert.equal(QUESTION_INTENTS.length, 19);
  const samples: Array<[string, string]> = [
    ["Give me general legal information on digital safety in India.", "general_legal_information"],
    ["What is the legal definition of stalking under BNS Section 78?", "legal_definitions"],
    ["Which laws apply under IT Act and BNS for online harassment?", "applicable_legislation"],
    ["What are my rights and free legal aid protections under NALSA 15100?", "rights_and_protections"],
    ["How do I report an online offence on NCRP cybercrime.gov.in?", "reporting_procedures"],
    ["Police refused to register my Zero FIR under BNSS 173, what is the procedure?", "police_and_authority_procedures"],
    ["How should I preserve screenshots and metadata with hash under BSA Section 63?", "evidence_preservation"],
    ["How does the DPDP Act 2023 protect my personal data privacy?", "digital_privacy"],
    ["My Instagram account was hacked, how do I secure my account with 2FA?", "account_security"],
    ["Someone is sending repeated abusive messages and unwanted DMs online.", "online_harassment"],
    ["Students in a college group are cyberbullying and trolling me.", "cyberbullying"],
    ["A person is cyber stalking me and sending criminal threats.", "stalking_and_threats"],
    ["Someone made a fake profile impersonating me with my photo.", "impersonation_and_identity_misuse"],
    ["They are blackmailing me and demanding ransom money.", "blackmail_and_extortion"],
    ["My morphed intimate photos were shared without consent online.", "non_consensual_intimate_content"],
    ["A 15-year-old minor is facing online child sexual grooming under POCSO.", "child_safety_and_exploitation"],
    ["Money was stolen via a UPI fraud scam, should I call 1930?", "financial_cybercrime"],
    ["How do I escalate to a Magistrate under Section 175(3) or file an appeal?", "appeals_and_further_options"],
    ["Will they be convicted and can you guarantee I will win my case?", "case_specific_informational"],
  ];
  const seen = new Set<string>();
  for (const [query, expected] of samples) {
    const res = classifyAndRedactQuery({ query, jurisdiction: "India" });
    seen.add(res.primary_category);
    assert.ok(QUESTION_INTENTS.includes(res.primary_category), `invalid intent ${res.primary_category}`);
    assert.ok(
      res.primary_category === expected || res.secondary_intents.includes(expected as (typeof QUESTION_INTENTS)[number]),
      `expected ${expected} in primary/secondary for "${query}", got ${res.primary_category} + [${res.secondary_intents.join(",")}]`,
    );
  }
  assert.ok(seen.size >= 15);
});

test("PII redaction preserves statutory sections, helplines, and dates while masking personal identifiers", () => {
  const input =
    "Section 66E IT Act, Section 354D IPC, Section 78(2) BNS, call 112 or 1930 or 15100 as of 2026-12-08. Contact alice@example.com, +91 98765 43210, 9876543210, Aadhaar 2345 6789 0123.";
  const redacted = redactIdentifiers(input);
  assert.match(redacted.text, /\b66E\b/);
  assert.match(redacted.text, /\b354D\b/);
  assert.match(redacted.text, /\b78\(2\)/);
  assert.match(redacted.text, /\b112\b/);
  assert.match(redacted.text, /\b1930\b/);
  assert.match(redacted.text, /\b15100\b/);
  assert.match(redacted.text, /\b2026-12-08\b/);
  assert.doesNotMatch(redacted.text, /alice@example\.com|98765|2345 6789 0123/);
  assert.match(redacted.text, /\[REDACTED_EMAIL\]/);
  assert.match(redacted.text, /\[REDACTED_PHONE\]/);
  assert.match(redacted.text, /\[REDACTED_AADHAAR\]/);
});

test("safety triage never confuses hypothetical, past-tense, negated, or educational queries with immediate_danger", () => {
  assert.notEqual(
    classifySafetyTriage("Hypothetically, what if someone is standing outside my house with a knife?"),
    "immediate_danger",
  );
  assert.notEqual(
    classifySafetyTriage("Last month someone was outside my house gate at night, what legal options do I have?"),
    "immediate_danger",
  );
  assert.notEqual(
    classifySafetyTriage("I am no longer in danger, earlier someone tried to enter my flat"),
    "immediate_danger",
  );
  assert.notEqual(
    classifySafetyTriage("What is the punishment if someone is holding a weapon and threatening me?"),
    "immediate_danger",
  );
});

test("official-source registry replaces naive suffix checks and enforces 4 trust tiers", async () => {
  assert.ok(lookupOfficialSource("https://indiacode.nic.in/handle/123456789/1999"));
  assert.ok(lookupOfficialSource("https://egazette.gov.in/WriteReadData/2025/267647.pdf"));
  assert.ok(lookupOfficialSource("https://digiscr.sci.gov.in/view_judgment"));
  assert.ok(lookupOfficialSource("https://mahapolice.gov.in/cyber"));
  assert.ok(lookupOfficialSource("https://mhcyber.gov.in/"));
  assert.ok(lookupOfficialSource("https://dpbi.gov.in/"));
  assert.ok(lookupOfficialSource("https://legalservices.maharashtra.gov.in/"));
  assert.ok(lookupOfficialSource("https://bombayhighcourt.gov.in/"));
  // Unknown .gov.in / .nic.in / .gov.uk and Level 3 press/commentary hosts must NOT be trusted as primary Indian legal authority
  assert.equal(lookupOfficialSource("https://random-blog.gov.in/post"), null);
  assert.equal(lookupOfficialSource("https://council.gov.uk/cyber"), null);
  assert.equal(lookupOfficialSource("https://unrelated.nic.in/page"), null);
  assert.equal(lookupOfficialSource("https://pib.gov.in/PressReleasePage.aspx?PRID=1"), null);
  assert.equal(lookupOfficialSource("https://indiankanoon.org/doc/123"), null);

  const naiveBypass = await inspectResearchHtml(
    candidate("https://random-blog.gov.in/post"),
    sufficientHtml("Unverified blog"),
    { status: 200, contentType: "text/html" },
  );
  assert.equal(naiveBypass.source_tier, "secondary_context");
  assert.equal(naiveBypass.source_quality, "other");
  assert.deepEqual(answerableResearchChunks(naiveBypass.chunks), []);

  const officialWeb = await inspectResearchHtml(
    candidate("https://meity.gov.in/dpdp-rules-update"),
    `<html><head><title>MeitY Notification</title><meta name="article:published_time" content="2025-11-14" /></head><body>${Array.from({ length: 45 }, () => "Notification S.O. 1234 regarding Digital Personal Data Protection Rules shall come into force on appointed dates with phased commencement.").join(" ")}</body></html>`,
    { status: 200, contentType: "text/html" },
  );
  assert.equal(officialWeb.source_tier, "live_official");
  assert.equal(officialWeb.approval_status, "pending");
  assert.equal(officialWeb.publication_date, "2025-11-14");
  assert.ok(officialWeb.commencement_clues?.notification_refs.some((r) => /S\.O\.\s*1234/i.test(r)));

  const internalTrust = classifySourceTrust({
    source_kind: "approved_knowledge",
    url: "https://casesaathi.local/guidance/evidence-preservation",
    document_type: "zenom_guidance",
    verification_status: "verified_internal",
  });
  assert.equal(internalTrust.source_tier, "internal_guidance");
  assert.equal(canTierSupportClaims("internal_guidance", "legal"), false);
  assert.equal(canTierSupportClaims("internal_guidance", "practical"), true);
  assert.equal(canTierSupportClaims("secondary_context", "practical"), false);
});

test("strengthened auditGeneratedClaims checks sections, dates, deadlines, audience scope, commencement, and provisos", () => {
  const ctx: CitationContext[] = [
    {
      chunk_id: "zk_it66e",
      source_id: "doc_it",
      source_tier: "curated_official",
      source_quality: "official_primary",
      section_ref: "Section 66E",
      commencement_status: "in_force",
      has_proviso: true,
      content:
        "Section 66E of the Information Technology Act 2000 punishes violation of privacy with imprisonment up to 3 years or fine up to Rs 2 lakh. Provided that consent defenses apply subject to statutory exceptions.",
    },
    {
      chunk_id: "zk_certin",
      source_id: "doc_certin",
      source_tier: "curated_official",
      source_quality: "official_primary",
      audience_scope: "organizational_reporting",
      commencement_status: "in_force",
      content:
        "CERT-In Directions dated 28 April 2022 require service providers, intermediaries, data centres, and bodies corporate to report cyber incidents within 6 hours.",
    },
    {
      chunk_id: "zk_dpdp_future",
      source_id: "doc_dpdp",
      source_tier: "curated_official",
      source_quality: "official_primary",
      commencement_status: "future_commencement",
      effective_from: "2027-05-13",
      as_of_date: "2026-12-08",
      content:
        "Section 8 duties of Data Fiduciary under DPDP Act 2023 shall come into force on 2027-05-13 under the phased commencement notification.",
    },
    {
      chunk_id: "research_secondary",
      source_id: "sec_1",
      source_tier: "secondary_context",
      source_quality: "other",
      content: "A third-party blog discusses cybercrime reporting and Section 66E.",
    },
  ];

  // Level 3 secondary_context alone rejected
  const secOnly = auditGeneratedClaims(
    {
      answer: "Blog says Section 66E applies.",
      claims: [{ text: "Third-party blog discusses Section 66E.", citation_ids: ["research_secondary"] }],
    },
    ctx,
  );
  assert.equal(secOnly.valid, false);
  assert.ok(secOnly.failures.some((f) => f.includes("secondary_context")));

  // Wrong section number or subsection rejected
  const wrongSection = auditGeneratedClaims(
    {
      answer: "Section 66F applies.",
      claims: [{ text: "Section 66F punishes violation of privacy.", citation_ids: ["zk_it66e"] }],
    },
    ctx,
  );
  assert.equal(wrongSection.valid, false);
  assert.ok(wrongSection.failures.some((f) => f.includes("section_number_mismatch")));

  // Wrong deadline / amount rejected
  const wrongDeadline = auditGeneratedClaims(
    {
      answer: "Section 66E carries 7 years imprisonment.",
      claims: [{ text: "Section 66E punishes violation of privacy with 7 years imprisonment.", citation_ids: ["zk_it66e"] }],
    },
    ctx,
  );
  assert.equal(wrongDeadline.valid, false);
  assert.ok(wrongDeadline.failures.some((f) => f.includes("deadline_or_amount_mismatch")));

  // Organizational CERT-In 6-hour deadline misrepresented as citizen victim duty rejected
  const orgMisrep = auditGeneratedClaims(
    {
      answer: "Citizens must report to CERT-In within 6 hours.",
      claims: [{ text: "As a victim citizen, you must report cyber incidents to CERT-In within 6 hours.", citation_ids: ["zk_certin"] }],
    },
    ctx,
  );
  assert.equal(orgMisrep.valid, false);
  assert.ok(orgMisrep.failures.some((f) => f.includes("audience_scope_misrepresented")));

  // Future commencement claimed as currently in force rejected
  const futureAsActive = auditGeneratedClaims(
    {
      answer: "Section 8 is active now.",
      claims: [{ text: "Section 8 duties of Data Fiduciary are currently in force now.", citation_ids: ["zk_dpdp_future"] }],
    },
    ctx,
  );
  assert.equal(futureAsActive.valid, false);
  assert.ok(futureAsActive.failures.some((f) => f.includes("commencement_status_misrepresented")));

  // Unqualified universal claim omitting proviso rejected
  const provisoOmitted = auditGeneratedClaims(
    {
      answer: "Section 66E always applies.",
      claims: [{ text: "Section 66E punishes violation of privacy without exception in all cases.", citation_ids: ["zk_it66e"] }],
    },
    ctx,
  );
  assert.equal(provisoOmitted.valid, false);
  assert.ok(provisoOmitted.failures.some((f) => f.includes("material_proviso_or_exception_omitted")));

  // Partial claim withholding + summary guard
  const partialWithhold = auditGeneratedClaims(
    {
      summary: "Section 66E punishes violation of privacy.",
      claims: [
        { text: "Section 66E punishes violation of privacy with imprisonment up to 3 years.", citation_ids: ["zk_it66e"] },
        { text: "Section 999 creates an automatic monetary award.", citation_ids: ["zk_it66e"] },
      ],
    },
    ctx,
    { allowPartialWithholding: true },
  );
  assert.equal(partialWithhold.valid, true);
  assert.equal(partialWithhold.claims.length, 1);
  assert.equal(partialWithhold.withheld_claims.length, 1);
});

test("auditGeneratedClaims normalizes subsection formatting and rejects conflicting provision commencement_status", () => {
  const ctx: CitationContext[] = [
    {
      chunk_id: "zk_bns78_2",
      source_id: "doc_bns",
      title: "Bharatiya Nyaya Sanhita, 2023",
      source_tier: "curated_official",
      source_quality: "official_primary",
      section_ref: "Section 78(2)",
      commencement_status: "in_force",
      content: "Section 78 (2) prescribes punishment for stalking on first and subsequent conviction.",
    },
    {
      chunk_id: "zk_bns78_split",
      source_id: "doc_bns",
      title: "Bharatiya Nyaya Sanhita, 2023",
      source_tier: "curated_official",
      source_quality: "official_primary",
      section_ref: "Section 78",
      commencement_status: "in_force",
      content: "Section 78 defines stalking. (2) Whoever commits the offence of stalking shall be punished.",
    },
    {
      chunk_id: "zk_it66a",
      source_id: "doc_it",
      title: "Information Technology Act, 2000",
      source_tier: "curated_official",
      source_quality: "official_primary",
      section_ref: "Section 66A",
      commencement_status: "repealed",
      content: "Section 66A of the IT Act was struck down and omitted by Jan Vishwas Act 2023.",
    },
    {
      chunk_id: "zk_dpdp_future",
      source_id: "doc_dpdp",
      title: "Digital Personal Data Protection Rules, 2025",
      source_tier: "curated_official",
      source_quality: "official_primary",
      section_ref: "Rule 8",
      commencement_status: "future_commencement",
      effective_from: "2027-05-13",
      as_of_date: "2026-12-08",
      content: "Rule 8 security safeguards commence on 2027-05-13.",
    },
  ];

  // Subsection matching works cleanly for "Section 78 (2)" and split "Section 78 ... (2)"
  const subMatch = auditGeneratedClaims(
    {
      summary: "Section 78(2) prescribes punishment for stalking.",
      claims: [
        { text: "Section 78(2) prescribes punishment for stalking.", citation_ids: ["zk_bns78_2"] },
        { text: "Section 78(2) states whoever commits stalking shall be punished.", citation_ids: ["zk_bns78_split"] },
      ],
    },
    ctx,
  );
  assert.equal(subMatch.valid, true);
  assert.equal(subMatch.claims.length, 2);

  // Wrong subsection 78(9) still fails with subsection_number_mismatch
  const wrongSub = auditGeneratedClaims(
    {
      summary: "Section 78(9) applies.",
      claims: [{ text: "Section 78(9) prescribes punishment for stalking.", citation_ids: ["zk_bns78_split"] }],
    },
    ctx,
  );
  assert.equal(wrongSub.valid, false);
  assert.ok(wrongSub.failures.some((f) => f.includes("subsection_number_mismatch")));

  // Conflicting commencement_status on applicable_provisions is withheld, while omitted status inherits authoritative status
  const provAudit = auditGeneratedClaims(
    {
      summary: "Section 66A was omitted while Section 78(2) is in force.",
      applicable_provisions: [
        {
          provision: "Section 66A",
          act: "IT Act, 2000",
          summary: "Section 66A was struck down and omitted by Jan Vishwas Act 2023.",
          commencement_status: "in_force",
          citation_ids: ["zk_it66a"],
        },
        {
          provision: "Rule 8",
          act: "DPDP Rules, 2025",
          summary: "Rule 8 security safeguards commence on 2027-05-13.",
          commencement_status: "in_force",
          citation_ids: ["zk_dpdp_future"],
        },
        {
          provision: "Section 78(2)",
          act: "BNS, 2023",
          summary: "Section 78(2) prescribes punishment for stalking.",
          commencement_status: "unknown",
          citation_ids: ["zk_bns78_2"],
        },
      ],
      claims: [{ text: "Section 78(2) prescribes punishment for stalking.", citation_ids: ["zk_bns78_2"] }],
    },
    ctx,
  );
  assert.equal(provAudit.valid, true);
  assert.equal(provAudit.applicable_provisions.length, 1);
  assert.equal(provAudit.applicable_provisions[0].provision, "Section 78(2)");
  assert.equal(provAudit.applicable_provisions[0].commencement_status, "in_force");
  assert.equal(provAudit.withheld_provisions.length, 2);
  assert.ok(provAudit.withheld_provisions.every((w) => w.reason === "commencement_status_conflict"));
});
