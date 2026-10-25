/**
 * Bounded, question-specific web research primitives.
 *
 * This module deliberately has no Supabase, Deno, or provider SDK imports. The
 * Edge Function supplies secrets and a fetch implementation, while the pure
 * classification, URL, HTML, and citation checks remain directly testable.
 */

import { sha256Hex } from "./hash.ts";

export const DEFAULT_RESEARCH_SEARCH_URL = "https://api.tavily.com/search";
export const MAX_RESEARCH_QUERY_LENGTH = 700;
export const MAX_SEARCH_RESULTS = 8;
export const MAX_FETCH_SOURCES = 4;
export const MAX_HTML_BYTES = 1_000_000;
export const MAX_SOURCE_TEXT_CHARS = 12_000;
export const MAX_RESEARCH_CHUNKS_PER_SOURCE = 8;
export const MIN_SOURCE_TEXT_CHARS = 240;
export const MIN_SOURCE_WORDS = 30;
export const RESEARCH_TIMEOUT_MS = 6_000;
export const MAX_REDIRECT_HOPS = 3;

export type RedactionType =
  | "url"
  | "email"
  | "ip_address"
  | "uuid"
  | "pan"
  | "aadhaar"
  | "passport"
  | "phone"
  | "labelled_identifier"
  | "named_identifier";

export type IdentifierRedaction = {
  type: RedactionType;
  count: number;
};

export type QueryClassification = {
  jurisdiction: string;
  topic: string;
  query_kind: "general_information" | "procedure" | "reporting" | "preservation" | "privacy" | "case_specific";
  sensitivity: "general" | "contains_identifiers";
  redacted_query: string;
  search_query: string;
  redactions: IdentifierRedaction[];
};

export type ResearchCandidate = {
  title: string;
  url: string;
  canonical_url: string | null;
  snippet: string | null;
  publisher: string | null;
  publication_date: string | null;
  search_rank: number;
};

export type ResearchVerificationStatus = "candidate" | "verified" | "rejected" | "unresolved";
export type ResearchApprovalStatus = "pending" | "approved" | "rejected";

export type ResearchChunk = {
  chunk_id: string;
  source_id: string;
  content: string;
  content_hash: string;
  chunk_index: number;
  title: string;
  source_url: string;
  publisher: string;
  document_type: "web_research";
  jurisdiction: string;
  section_ref: string | null;
  source_quality: "official_primary" | "other";
  source_status: "verified";
  approval_status: ResearchApprovalStatus;
};

export type ResearchSource = {
  source_id: string;
  verification_status: ResearchVerificationStatus;
  approval_status: ResearchApprovalStatus;
  discovered_url: string;
  canonical_url: string | null;
  title: string;
  publisher: string;
  publication_date: string | null;
  host: string | null;
  source_quality: "official_primary" | "other";
  http_status: number | null;
  content_type: string | null;
  content_hash: string | null;
  retrieved_at: string | null;
  declared_canonical_url: string | null;
  verification_reasons: string[];
  chunks: ResearchChunk[];
};

export type ResearchRunStatus =
  | "disabled"
  | "not_configured"
  | "search_failed"
  | "no_candidates"
  | "completed"
  | "no_verified_sources";

export type ResearchRunResult = {
  status: ResearchRunStatus;
  provider: "tavily" | null;
  classification: QueryClassification;
  candidates_count: number;
  verified_source_count: number;
  chunks: ResearchChunk[];
  sources: ResearchSource[];
  warnings: string[];
};

export type CitationContext = {
  chunk_id: string;
  source_id: string;
  content: string;
};

export type AuditedClaim = {
  text: string;
  citation_chunk_ids: string[];
  citation_source_ids: string[];
};

export type CitationAuditResult = {
  valid: boolean;
  answer: string | null;
  claims: AuditedClaim[];
  failures: string[];
};

export type ResearchFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export type ResearchRuntimeConfig = {
  apiKey?: string;
  searchUrl?: string;
  enabled?: boolean;
  fetchImpl?: ResearchFetch;
  maxResults?: number;
  maxSources?: number;
  timeoutMs?: number;
};

type HtmlInspectionMetadata = {
  status?: number;
  contentType?: string | null;
  finalUrl?: string | null;
  retrievedAt?: string | null;
  publicationDate?: string | null;
  jurisdiction?: string;
};

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "can", "could", "for", "from", "has", "have", "how", "i",
  "if", "in", "is", "it", "may", "me", "my", "of", "on", "or", "should", "that", "the", "their", "this", "to",
  "was", "what", "when", "where", "which", "who", "with", "would", "you", "your",
]);

const TRACKING_PARAMETERS = /^(utm_[^=]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|ref|source|campaign)$/i;

function replaceIdentifiers(value: string, pattern: RegExp, marker: string, type: RedactionType): { value: string; count: number } {
  let count = 0;
  const replaced = value.replace(pattern, (...args) => {
    const match = String(args[0]);
    if (type === "phone" && match.replace(/\D/g, "").length < 10) return match;
    count += 1;
    return marker;
  });
  return { value: replaced, count };
}

/** Redact common direct identifiers without attempting to infer a person's identity. */
export function redactIdentifiers(input: string): { text: string; redactions: IdentifierRedaction[] } {
  let text = input;
  const redactions: IdentifierRedaction[] = [];
  const steps: Array<[RegExp, string, RedactionType]> = [
    [/\bhttps?:\/\/[^\s<>"']+/gi, "[REDACTED_URL]", "url"],
    [/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[REDACTED_EMAIL]", "email"],
    [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[REDACTED_IP]", "ip_address"],
    [/\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi, "[REDACTED_ID]", "uuid"],
    [/\b[A-Z]{5}\d{4}[A-Z]\b/gi, "[REDACTED_PAN]", "pan"],
    [/(?<!\d)(?:\d{4}[\s-]?){2}\d{4}(?!\d)/g, "[REDACTED_AADHAAR]", "aadhaar"],
    [/\b[A-Z][0-9]{7}\b/gi, "[REDACTED_PASSPORT]", "passport"],
    [/(?<!\w)\+?\d[\d\s().-]{7,}\d(?!\w)/g, "[REDACTED_PHONE]", "phone"],
    /*
    [/(?:email|e-mail|phone|mobile|aadhaar|passport|pan|account|case|reference|ref(?:erence)?|ticket)\s*(?:number|no\.?|id)?\s*[:#=]\s*[A-Z0-9][A-Z0-9._\/@+-]{2,}/gi, "[REDACTED_IDENTIFIER]", "labelled_identifier"],
    [/(?:my|his|her|their)\s+(?:full\s+)?name\s+is\s+[A-Za-z][A-Za-z.'-]*(?:\s+[A-Za-z][A-Za-z.'-]*){0,3}/gi, "[REDACTED_NAME]", "named_identifier"],
  */
  ];
  for (const [pattern, marker, type] of steps) {
    const result = replaceIdentifiers(text, pattern, marker, type);
    text = result.value;
    if (result.count) redactions.push({ type, count: result.count });
  }
  // Apply the labelled and named forms again using explicit string patterns.
  const labelled = new RegExp("(?:email|e-mail|phone|mobile|aadhaar|passport|pan|account|case|reference|ref(?:erence)?|ticket)\\s*(?:number|no\\.?|id)?\\s*[:#=]\\s*[A-Z0-9][A-Z0-9._\\/@+-]{2,}", "gi");
  const named = new RegExp("(?:my|his|her|their)\\s+(?:full\\s+)?name\\s+is\\s+[A-Za-z][A-Za-z.'-]*(?:\\s+[A-Za-z][A-Za-z.'-]*){0,3}", "gi");
  for (const [pattern, marker, type] of [[labelled, "[REDACTED_IDENTIFIER]", "labelled_identifier" as RedactionType], [named, "[REDACTED_NAME]", "named_identifier" as RedactionType]] as const) {
    const result = replaceIdentifiers(text, pattern, marker, type);
    text = result.value;
    if (result.count) redactions.push({ type, count: result.count });
  }
  return { text, redactions };
}

function classifyJurisdiction(query: string, requested: unknown): string {
  const value = typeof requested === "string" ? requested.trim().toLowerCase() : "";
  if (value && /india|indian|bharat/.test(value)) return "India";
  if (value && /outside|other|not sure|unknown/.test(value)) return "Unspecified jurisdiction";
  if (/\b(india|indian|bharatiya|bns|bnss|bsa|meity|mha|cybercrime\.gov\.in|indiacode)\b/i.test(query)) return "India";
  return "Unspecified jurisdiction";
}

function classifyTopic(query: string, requested: unknown): { topic: string; queryKind: QueryClassification["query_kind"] } {
  const value = typeof requested === "string" ? redactIdentifiers(requested.trim()).text.toLowerCase() : "";
  const subject = `${value} ${query}`;
  if (/report|complaint|police|portal|fir|helpline|emergency/.test(subject)) return { topic: "Reporting and procedure", queryKind: "reporting" };
  if (/preserv|screenshot|record|evidence|message|log|document/.test(subject)) return { topic: "Evidence preservation", queryKind: "preservation" };
  if (/privacy|account|password|security|data protection|access/.test(subject)) return { topic: "Privacy and account security", queryKind: "privacy" };
  if (/how|procedure|process|deadline|notice|appeal|file|apply|what should/.test(subject)) return { topic: "Legal procedure", queryKind: "procedure" };
  if (/my case|my situation|will i|will they|am i|can i be|did i|specific person/.test(subject)) return { topic: "Case-specific question", queryKind: "case_specific" };
  return { topic: value ? value.replace(/[^a-z0-9 ]/gi, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "General legal information" : "General legal information", queryKind: "general_information" };
}

/** Classify the question and build the only query permitted to leave the service. */
export function classifyAndRedactQuery(input: { query: string; jurisdiction?: unknown; topic?: unknown }): QueryClassification {
  const query = input.query.trim();
  const redacted = redactIdentifiers(query);
  const redactedTopic = typeof input.topic === "string" ? redactIdentifiers(input.topic) : { text: "", redactions: [] as IdentifierRedaction[] };
  const jurisdiction = classifyJurisdiction(query, input.jurisdiction);
  const topicResult = classifyTopic(redacted.text, redactedTopic.text);
  const redactionCounts = new Map<RedactionType, number>();
  for (const item of [...redacted.redactions, ...redactedTopic.redactions]) redactionCounts.set(item.type, (redactionCounts.get(item.type) || 0) + item.count);
  const searchQuery = [
    jurisdiction === "Unspecified jurisdiction" ? "" : jurisdiction,
    topicResult.topic,
    redacted.text,
  ].filter(Boolean).join(" ").replace(/\s+/g, " ").trim().slice(0, MAX_RESEARCH_QUERY_LENGTH);
  return {
    jurisdiction,
    topic: topicResult.topic,
    query_kind: topicResult.queryKind,
    sensitivity: redactionCounts.size ? "contains_identifiers" : "general",
    redacted_query: redacted.text,
    search_query: searchQuery,
    redactions: [...redactionCounts.entries()].map(([type, count]) => ({ type, count })),
  };
}

export type SafetyCategory =
  | "immediate_danger"
  | "ongoing_stalking_or_threats"
  | "online_harassment"
  | "non_urgent";

/*
 * Deterministic first-pass safety triage over the user's own words. Signals
 * are deliberately conservative: an urgent classification is reserved for
 * present-tense physical danger, and hypothetical ("what if", "if someone"),
 * negated ("not in danger", "not being followed"), and past-tense phrasing
 * never escalate on their own. This is a guidance router, not a risk score.
 */
const HYPOTHETICAL_PATTERN = /\b(what if|suppose|hypothetical(?:ly)?|imagine|for (?:a|my) (?:friend|story|novel|assignment|school)|in theory|theoretically)\b/i;
const CONDITIONAL_PATTERN = /\bif (?:someone|a stranger|a person|he|she|they|my (?:ex|neighbou?r)) (?:follows|follow|comes|tries|breaks|threatens|attacks|starts|keeps|shows up)\b/i;
const NEGATION_PATTERN = /\b(?:not|never|no) (?:in |at )?(?:immediate )?(?:danger|unsafe|risk)|\bnot (?:being )?(?:followed|stalked|threatened|attacked|chased)\b/i;
const ONLINE_CONTEXT_PATTERN = /\b(?:online|instagram|whatsapp|facebook|telegram|snapchat|dm|dms|inbox|chat|social media|in the app)\b/i;
const IMMEDIATE_DANGER_PATTERNS: RegExp[] = [
  /\bimmediate danger\b/i,
  /\bdanger right now\b/i,
  /\bemergency right now\b/i,
  /\bbeing attacked\b/i,
  /\battacking me\b/i,
  /\b(?:breaking|trying|attempting) to (?:break|get|come) (?:in|inside|into)\b/i,
  /\b(?:breaking|trying|attempting) to enter (?:my|the) (?:house|home|flat|apartment|room)\b/i,
  /\b(?:outside|inside|in|at) my (?:house|home|flat|apartment|door|window|gate)\b/i,
  /\b(?:following|chasing) (?:me |my door )?(?:right now|now)\b/i,
  /\b(?:standing|waiting) outside\b/i,
  /\b(?:don'?t|do not) (?:feel )?safe\b/i,
  /\bfeel(?:ing)? unsafe\b/i,
  /\bnot safe right now\b/i,
  /\bthreatening me (?:right now|now|tonight)\b/i,
  /\b(?:holding|has|with) a (?:knife|gun|weapon)\b/i,
  /\bi(?:'m| am) trapped\b/i,
  /\bcall(?:ing)? (?:the )?police now\b/i,
];
const STALKING_PATTERN = /\b(?:stalked|stalking|stalks|stalker|keeps? following|kept following|keeps? (?:coming|showing) (?:up|back)|follows me|followed me|following me|unwanted (?:contact|visits|approaches)|threaten(?:s|ed|ing)?|threats|blackmail(?:ed|ing)?|extort(?:s|ion|ed|ing)?)\b/i;
const ONLINE_HARASSMENT_PATTERN = /\b(?:harass(?:ing|ment|ed)?|abus(?:ing|ive|ed)|cyberbully(?:ing)?|bully(?:ing)?|impersonat(?:ing|ion|ed)|fake (?:account|profile)|obscene|indecent|keeps? (?:messaging|texting|calling|emailing|sending)|repeated (?:messages|calls|texts|emails)|unwanted (?:messages|calls|texts|emails|chats|dms)|threatening (?:messages|texts|calls|emails|dms)|abusive (?:messages|texts|calls|emails|dms|comments))\b/i;

/** Conservative situation-based triage category for the user's question. */
export function classifySafetyTriage(query: string): SafetyCategory {
  const guarded = HYPOTHETICAL_PATTERN.test(query) || CONDITIONAL_PATTERN.test(query) || NEGATION_PATTERN.test(query);
  const onlineContext = ONLINE_CONTEXT_PATTERN.test(query);
  // A current-unsafety feeling stated in an online context ("I don't feel
  // safe on Instagram") is harassment guidance, not a physical emergency,
  // but present-tense threats stay urgent regardless of channel.
  const immediate = !guarded && IMMEDIATE_DANGER_PATTERNS.some((pattern) => pattern.test(query))
    && !(onlineContext && !/\b(?:attacked|attacking|hurt|killed|weapon|threatening me)\b/i.test(query));
  if (immediate) return "immediate_danger";
  if (STALKING_PATTERN.test(query)) return "ongoing_stalking_or_threats";
  if (ONLINE_HARASSMENT_PATTERN.test(query)) return "online_harassment";
  return "non_urgent";
}

/** Prominent notice shown above the answer whenever the user describes current danger. */
export const IMMEDIATE_DANGER_NOTICE = "Your immediate safety comes first. If you feel unsafe right now, move to a well-lit public place or somewhere with trusted people, if you can do so safely. In India, call 112 for emergency assistance if you are in immediate danger.";

/*
 * Approved fallback guidance for common safety situations. These are fixed,
 * short, conservative texts: general safety guidance only, no legal claims,
 * no citations, and no statement that any emergency response was activated.
 */
export const GENERAL_SAFETY_GUIDANCE: Partial<Record<SafetyCategory, string>> = {
  immediate_danger: "Your safety comes first. If you can do so safely, move to a well-lit public place or stay near people you trust, keep your phone with you, and call for help if things feel worse. Telling someone you trust what is happening is a strong first step.",
  ongoing_stalking_or_threats: "Put your safety first and trust your instincts. Try to stay around trusted people, keep your phone charged and with you, and avoid engaging with the person if you can. Keeping a simple record of dates, times, and what happened helps you stay organized and supports reporting later if you choose to.",
  online_harassment: "You do not have to respond to the messages. Save them with their dates and times, block or report the account if you feel safe doing so, tighten your privacy settings, and tell someone you trust. If the contact escalates or you feel unsafe, treat it as urgent.",
};

/** Remove internal citation tokens from display prose without touching structured citations. */
export function stripCitationTokens(text: string): string {
  return text
    .replace(/\s*\[(?:zk_[0-9a-z._-]+|research-source-[0-9a-z._-]+|C\d+)\]/gi, "")
    .replace(/\s*zk_[0-9a-z._-]{6,}/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function isPrivateHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".lan")) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    const parts = host.split(".").map(Number);
    if (parts.some((part) => part < 0 || part > 255)) return true;
    const [a, b] = parts;
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  return host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:") || host.startsWith("::ffff:127.");
}

/** Canonicalize only public HTTPS URLs and remove common tracking parameters. */
export function canonicalizeUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.username || url.password || isPrivateHostname(url.hostname)) return null;
    url.hostname = url.hostname.toLowerCase().replace(/\.$/, "");
    url.port = "";
    url.hash = "";
    url.pathname = url.pathname.replace(/\/+/g, "/");
    if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
    const params = [...url.searchParams.entries()]
      .filter(([key]) => !TRACKING_PARAMETERS.test(key))
      .sort(([leftKey, leftValue], [rightKey, rightValue]) => leftKey.localeCompare(rightKey) || leftValue.localeCompare(rightValue));
    url.search = "";
    for (const [key, paramValue] of params) url.searchParams.append(key, paramValue);
    return url.toString();
  } catch {
    return null;
  }
}

function hostForUrl(value: string | null): string | null {
  if (!value) return null;
  try { return new URL(value).hostname.toLowerCase().replace(/^\[|\]$/g, ""); } catch { return null; }
}

/** Host allowlisting is a source-quality signal, not a legal verification score. */
function isOfficialPrimaryHost(value: string | null): boolean {
  const host = hostForUrl(value);
  if (!host) return false;
  const primary = new Set([
    "indiacode.nic.in", "egazette.nic.in", "mha.gov.in", "meity.gov.in", "cybercrime.gov.in",
    "sci.gov.in", "supremecourtofindia.nic.in", "rbi.org.in", "uidai.gov.in", "cert-in.org.in",
  ]);
  return primary.has(host)
    || host.endsWith(".gov.in")
    || host === "gov.in"
    || host.endsWith(".nic.in")
    || host === "nic.in"
    || host.endsWith(".gov")
    || host.endsWith(".gov.uk")
    || host.endsWith(".gov.au");
}

function sourceQuality(value: string | null): ResearchSource["source_quality"] {
  return isOfficialPrimaryHost(value) ? "official_primary" : "other";
}

function stableShortHash(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function candidateSourceId(candidate: ResearchCandidate): string {
  return `research-source-${stableShortHash(candidate.canonical_url || candidate.url)}`;
}

function baseSource(candidate: ResearchCandidate, status: ResearchVerificationStatus, reason: string, metadata: HtmlInspectionMetadata = {}): ResearchSource {
  const canonical = candidate.canonical_url;
  const host = hostForUrl(canonical);
  return {
    source_id: candidateSourceId(candidate),
    verification_status: status,
    approval_status: "pending",
    discovered_url: candidate.url,
    canonical_url: canonical,
    title: candidate.title || "Untitled source",
    publisher: candidate.publisher || host || "Unknown publisher",
    publication_date: candidate.publication_date || metadata.publicationDate || null,
    host,
    source_quality: sourceQuality(canonical),
    http_status: metadata.status ?? null,
    content_type: metadata.contentType ?? null,
    content_hash: null,
    retrieved_at: metadata.retrievedAt ?? null,
    declared_canonical_url: null,
    verification_reasons: [reason],
    chunks: [],
  };
}

function decodeHtmlEntities(value: string): string {
  const named: Record<string, string> = { amp: "&", apos: "'", gt: ">", nbsp: " ", lt: "<", quot: '"' };
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
    const lower = String(entity).toLowerCase();
    if (lower.startsWith("#x")) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(Math.min(code, 0x10ffff)) : match;
    }
    if (lower.startsWith("#")) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(Math.min(code, 0x10ffff)) : match;
    }
    return named[lower] || match;
  });
}

function htmlTitle(html: string): string | null {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = match ? decodeHtmlEntities(match[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim() : "";
  return title ? title.slice(0, 240) : null;
}

function htmlCanonical(html: string, baseUrl: string): string | null {
  const match = html.match(/<link\b[^>]*\brel\s*=\s*["']?canonical["']?[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>/i)
    || html.match(/<link\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*\brel\s*=\s*["']?canonical["']?[^>]*>/i);
  if (!match) return null;
  try { return canonicalizeUrl(new URL(decodeHtmlEntities(match[1]), baseUrl).toString()); } catch { return null; }
}

function htmlText(html: string): string {
  const withoutNonContent = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg|canvas)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  return decodeHtmlEntities(withoutNonContent).replace(/\s+/g, " ").trim().slice(0, MAX_SOURCE_TEXT_CHARS);
}

function chunkText(text: string, maxChars = 1_500): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + maxChars, text.length);
    if (end < text.length) {
      const boundary = text.lastIndexOf(" ", end);
      if (boundary > start + 300) end = boundary;
    }
    const chunk = text.slice(start, end).trim();
    if (chunk) chunks.push(chunk);
    start = end;
    while (start < text.length && /\s/.test(text[start])) start += 1;
  }
  return chunks;
}

/** Inspect supplied HTML without performing I/O; used by the Edge Function and tests. */
export async function inspectResearchHtml(candidate: ResearchCandidate, html: string, metadata: HtmlInspectionMetadata = {}): Promise<ResearchSource> {
  const canonical = candidate.canonical_url || canonicalizeUrl(metadata.finalUrl || candidate.url);
  const normalizedCandidate = { ...candidate, canonical_url: canonical };
  if (!canonical) return baseSource(normalizedCandidate, "rejected", "non_https_or_invalid_url", metadata);
  const contentType = (metadata.contentType || "text/html").split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "text/html" && contentType !== "application/xhtml+xml") return baseSource(normalizedCandidate, "rejected", "unsupported_content_type", { ...metadata, contentType });
  if (typeof html !== "string" || new TextEncoder().encode(html).byteLength > MAX_HTML_BYTES) return baseSource(normalizedCandidate, "rejected", "content_too_large", { ...metadata, contentType });
  const text = htmlText(html);
  const wordCount = text ? text.split(/\s+/).filter(Boolean).length : 0;
  if (text.length < MIN_SOURCE_TEXT_CHARS || wordCount < MIN_SOURCE_WORDS) return baseSource(normalizedCandidate, "rejected", "content_insufficient", { ...metadata, contentType });
  const [sourceHash, sourceUrlHash] = await Promise.all([
    sha256Hex(new TextEncoder().encode(text)),
    sha256Hex(new TextEncoder().encode(canonical)),
  ]);
  const sourceId = `research-source-${sourceUrlHash.slice(0, 32)}`;
  const title = htmlTitle(html) || candidate.title || "Untitled source";
  const declaredCanonical = htmlCanonical(html, canonical);
  const publisher = candidate.publisher || hostForUrl(canonical) || "Unknown publisher";
  const chunks = await Promise.all(chunkText(text).slice(0, MAX_RESEARCH_CHUNKS_PER_SOURCE).map(async (content, chunkIndex): Promise<ResearchChunk> => ({
    chunk_id: `${sourceId}-chunk-${chunkIndex}`,
    source_id: sourceId,
    content,
    content_hash: await sha256Hex(new TextEncoder().encode(content)),
    chunk_index: chunkIndex,
    title,
    source_url: canonical,
    publisher,
    document_type: "web_research",
    jurisdiction: metadata.jurisdiction || "Unspecified jurisdiction",
    section_ref: null,
    source_quality: sourceQuality(canonical),
    source_status: "verified",
    approval_status: "pending",
  })));
  const reasons = ["https", "html_content", "content_sufficient"];
  if (declaredCanonical && declaredCanonical !== canonical) reasons.push("declared_canonical_recorded");
  if (sourceQuality(canonical) === "official_primary") reasons.push("official_or_primary_host");
  else reasons.push("secondary_host_context_only");
  return {
    source_id: sourceId,
    verification_status: "verified",
    approval_status: "pending",
    discovered_url: candidate.url,
    canonical_url: canonical,
    title,
    publisher,
    publication_date: candidate.publication_date || metadata.publicationDate || null,
    host: hostForUrl(canonical),
    source_quality: sourceQuality(canonical),
    http_status: metadata.status ?? null,
    content_type: contentType,
    content_hash: sourceHash,
    retrieved_at: metadata.retrievedAt ?? new Date().toISOString(),
    declared_canonical_url: declaredCanonical,
    verification_reasons: reasons,
    chunks,
  };
}

function responseContentType(response: Response): string | null {
  return response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() || null;
}

async function readBoundedText(response: Response, maxBytes: number): Promise<{ text: string | null; tooLarge: boolean }> {
  const contentLength = Number(response.headers.get("content-length") || "");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) return { text: null, tooLarge: true };
  if (!response.body) {
    const text = await response.text();
    return new TextEncoder().encode(text).byteLength > maxBytes ? { text: null, tooLarge: true } : { text, tooLarge: false };
  }
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    total += next.value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* best effort */ }
      return { text: null, tooLarge: true };
    }
    parts.push(next.value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
  return { text: new TextDecoder().decode(bytes), tooLarge: false };
}

async function fetchWithTimeout(fetchImpl: ResearchFetch, input: RequestInfo | URL, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try { return await fetchImpl(input, { ...init, signal: controller.signal }); } finally { clearTimeout(timer); }
}

async function fetchResearchSource(candidate: ResearchCandidate, fetchImpl: ResearchFetch, timeoutMs: number, jurisdiction: string): Promise<ResearchSource> {
  if (!candidate.canonical_url) return baseSource(candidate, "rejected", "non_https_or_invalid_url");
  const sourceRequest = (): RequestInit => ({
    method: "GET",
    headers: { Accept: "text/html,application/xhtml+xml", "User-Agent": "Zenom-Legal-Research/1.0" },
    // Redirects are followed one validated hop at a time below: a search
    // result must not turn into an SSRF request to a private or otherwise
    // unapproved host.
    redirect: "manual",
  });
  try {
    let requestUrl = candidate.canonical_url;
    let response = await fetchWithTimeout(fetchImpl, requestUrl, sourceRequest(), timeoutMs);
    let hops = 0;
    while (response.status >= 300 && response.status < 400) {
      const hopMetadata = { status: response.status, contentType: responseContentType(response), finalUrl: requestUrl, retrievedAt: new Date().toISOString(), publicationDate: candidate.publication_date, jurisdiction };
      if (hops >= MAX_REDIRECT_HOPS) return baseSource(candidate, "unresolved", "redirect_limit_exceeded", hopMetadata);
      const location = response.headers.get("location")?.trim();
      let resolved: string | null = null;
      try { resolved = location ? new URL(location, requestUrl).toString() : null; } catch { resolved = null; }
      // Request the declared target unchanged, but only after it passes the
      // same public-HTTPS canonicalization check as the original candidate
      // URL. Canonicalization itself is not applied to the request URL: it
      // strips trailing slashes that hosts commonly 301 back to, which would
      // otherwise loop until the hop limit.
      if (!resolved || !canonicalizeUrl(resolved)) return baseSource(candidate, "rejected", "redirected_to_non_https_or_private_url", hopMetadata);
      hops += 1;
      requestUrl = resolved;
      response = await fetchWithTimeout(fetchImpl, requestUrl, sourceRequest(), timeoutMs);
    }
    const contentType = responseContentType(response);
    const metadata = { status: response.status, contentType, finalUrl: requestUrl, retrievedAt: new Date().toISOString(), publicationDate: candidate.publication_date, jurisdiction };
    if (!response.ok) return baseSource(candidate, response.status === 404 || response.status === 410 ? "rejected" : "unresolved", response.status === 404 || response.status === 410 ? "not_found" : "http_error", metadata);
    const finalUrl = canonicalizeUrl(metadata.finalUrl);
    if (!finalUrl) return baseSource({ ...candidate, canonical_url: null }, "rejected", "redirected_to_non_https_or_private_url", metadata);
    if (contentType !== "text/html" && contentType !== "application/xhtml+xml") return baseSource({ ...candidate, canonical_url: finalUrl }, "rejected", "unsupported_content_type", metadata);
    const body = await readBoundedText(response, MAX_HTML_BYTES);
    if (body.tooLarge || body.text === null) return baseSource({ ...candidate, canonical_url: finalUrl }, "rejected", "content_too_large", metadata);
    return await inspectResearchHtml({ ...candidate, canonical_url: finalUrl }, body.text, metadata);
  } catch {
    return baseSource(candidate, "unresolved", "inaccessible_or_timeout");
  }
}

function invalidCandidateSource(url: string, rank: number): ResearchSource {
  const candidate: ResearchCandidate = { title: "Invalid search result", url, canonical_url: null, snippet: null, publisher: null, publication_date: null, search_rank: rank };
  return baseSource(candidate, "rejected", "non_https_or_invalid_url");
}

function parseSearchResults(payload: unknown, maxResults: number): { candidates: ResearchCandidate[]; rejected: ResearchSource[] } {
  const record = payload && typeof payload === "object" ? payload as { results?: unknown; web?: unknown } : null;
  const web = record?.web && typeof record.web === "object" ? record.web as { results?: unknown } : null;
  const results = Array.isArray(record?.results) ? record.results : web?.results;
  if (!Array.isArray(results)) return { candidates: [], rejected: [] };
  const candidates: ResearchCandidate[] = [];
  const rejected: ResearchSource[] = [];
  const seen = new Set<string>();
  for (const [index, item] of results.slice(0, maxResults).entries()) {
    if (!item || typeof item !== "object") continue;
    const result = item as { title?: unknown; url?: unknown; content?: unknown; description?: unknown; published_date?: unknown };
    const url = typeof result.url === "string" ? result.url.trim() : "";
    const canonical = canonicalizeUrl(url);
    if (!url || !canonical) {
      if (url) rejected.push(invalidCandidateSource(url, index + 1));
      continue;
    }
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    candidates.push({
      title: typeof result.title === "string" ? result.title.trim().slice(0, 240) : "Untitled source",
      url,
      canonical_url: canonical,
      snippet: typeof result.content === "string"
        ? result.content.trim().slice(0, 500)
        : typeof result.description === "string" ? result.description.trim().slice(0, 500) : null,
      publisher: null,
      publication_date: typeof result.published_date === "string" ? result.published_date.trim().slice(0, 80) : null,
      search_rank: index + 1,
    });
  }
  candidates.sort((left, right) => Number(sourceQuality(right.canonical_url) === "official_primary") - Number(sourceQuality(left.canonical_url) === "official_primary") || left.search_rank - right.search_rank);
  return { candidates, rejected };
}

function searchEndpoint(value: string | undefined): string | null {
  const endpoint = (value || DEFAULT_RESEARCH_SEARCH_URL).trim();
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || url.username || url.password || isPrivateHostname(url.hostname)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** Search and verify a small, ephemeral set of sources. No source is inserted into the approved corpus. */
export async function runQuestionSpecificResearch(classification: QueryClassification, config: ResearchRuntimeConfig = {}): Promise<ResearchRunResult> {
  const empty = (status: ResearchRunStatus, warnings: string[], sources: ResearchSource[] = [], provider: "tavily" | null = null): ResearchRunResult => ({
    status,
    provider,
    classification,
    candidates_count: 0,
    verified_source_count: sources.filter((source) => source.verification_status === "verified").length,
    chunks: sources.flatMap((source) => source.chunks),
    sources,
    warnings,
  });
  if (config.enabled === false) return empty("disabled", ["Question-specific web research is disabled by server configuration."]);
  const apiKey = config.apiKey?.trim();
  if (!apiKey) return empty("not_configured", ["Question-specific web research is not configured; only the approved knowledge corpus was used."]);
  const endpoint = searchEndpoint(config.searchUrl);
  if (!endpoint) return empty("disabled", ["Question-specific web research is disabled because its HTTPS search endpoint is invalid."], [], "tavily");
  const fetchImpl = config.fetchImpl || fetch;
  const timeoutMs = Math.max(500, Math.min(config.timeoutMs || RESEARCH_TIMEOUT_MS, 15_000));
  const maxResults = Math.max(1, Math.min(config.maxResults || MAX_SEARCH_RESULTS, MAX_SEARCH_RESULTS));
  const maxSources = Math.max(1, Math.min(config.maxSources || MAX_FETCH_SOURCES, MAX_FETCH_SOURCES));
  const requestBody = {
    api_key: apiKey,
    query: classification.search_query,
    search_depth: "advanced",
    topic: "general",
    max_results: maxResults,
    include_answer: false,
    include_raw_content: false,
    include_images: false,
  };
  let response: Response;
  try {
    response = await fetchWithTimeout(fetchImpl, endpoint, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "Zenom-Legal-Research/1.0" },
      body: JSON.stringify(requestBody),
    }, timeoutMs);
  } catch {
    return empty("search_failed", ["The configured Tavily web research provider could not be reached; no external source was used."], [], "tavily");
  }
  if (!response.ok) return empty("search_failed", ["The configured Tavily web research provider rejected the search; only the approved knowledge corpus was used."], [], "tavily");
  let payload: unknown;
  try {
    const body = await readBoundedText(response, 300_000);
    if (body.tooLarge || body.text === null) return empty("search_failed", ["Tavily returned an oversized result; no external source was used."], [], "tavily");
    payload = JSON.parse(body.text);
  } catch {
    return empty("search_failed", ["Tavily returned an invalid result; no external source was used."], [], "tavily");
  }
  const parsed = parseSearchResults(payload, maxResults);
  if (!parsed.candidates.length) return empty("no_candidates", ["Tavily returned no usable HTTPS candidates."], parsed.rejected, "tavily");
  const selected = parsed.candidates.slice(0, maxSources);
  const verified = [] as ResearchSource[];
  for (const candidate of selected) verified.push(await fetchResearchSource(candidate, fetchImpl, timeoutMs, classification.jurisdiction));
  const remaining = parsed.candidates.slice(maxSources).map((candidate) => baseSource(candidate, "candidate", "not_fetched_within_bound"));
  const sources = [...verified, ...parsed.rejected, ...remaining];
  const verifiedSources = sources.filter((source) => source.verification_status === "verified");
  const warnings = ["Question-specific web sources are session-scoped and pending approval; they are not added to permanent knowledge_documents."];
  if (!verifiedSources.length) warnings.push("No fetched web source met the HTTPS, accessibility, HTML, and content-sufficiency checks.");
  if (verifiedSources.some((source) => source.source_quality === "other")) warnings.push("Some fetched sources are not official or primary hosts and should be treated as contextual only.");
  return {
    status: verifiedSources.length ? "completed" : "no_verified_sources",
    provider: "tavily",
    classification,
    candidates_count: parsed.candidates.length + parsed.rejected.length,
    verified_source_count: verifiedSources.length,
    chunks: verifiedSources.flatMap((source) => source.chunks),
    sources,
    warnings,
  };
}

/** Only primary-authority web pages may support generated legal/safety claims. */
export function answerableResearchChunks(chunks: readonly ResearchChunk[]): ResearchChunk[] {
  return chunks.filter((chunk) => chunk.source_quality === "official_primary");
}

function meaningfulTokens(value: string): string[] {
  return [...new Set(value.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(/\s+/).filter((token) => token && (token.length >= 3 || /\d/.test(token)) && !STOP_WORDS.has(token)))];
}

function claimHasTextSupport(claim: string, cited: CitationContext[]): boolean {
  const claimTokens = meaningfulTokens(claim);
  if (!claimTokens.length || !cited.length) return false;
  const claimNumbers = claimTokens.filter((token) => /\d/.test(token));
  return cited.some((chunk) => {
    const sourceTokens = new Set(meaningfulTokens(chunk.content));
    if (claimNumbers.some((number) => !sourceTokens.has(number))) return false;
    const overlap = claimTokens.filter((token) => sourceTokens.has(token));
    const required = claimTokens.length <= 3 ? 1 : Math.max(2, Math.ceil(claimTokens.length * 0.25));
    return overlap.length >= required;
  });
}

/** Validate exact chunk IDs and require basic lexical support from the cited source text. */
export function auditGeneratedClaims(payload: unknown, context: readonly CitationContext[]): CitationAuditResult {
  if (!payload || typeof payload !== "object") return { valid: false, answer: null, claims: [], failures: ["provider_output_not_object"] };
  const candidate = payload as { answer?: unknown; claims?: unknown };
  if (typeof candidate.answer !== "string" || !candidate.answer.trim() || !Array.isArray(candidate.claims)) return { valid: false, answer: null, claims: [], failures: ["provider_output_shape_invalid"] };
  const byChunk = new Map(context.map((chunk) => [chunk.chunk_id, chunk]));
  const bySource = new Map<string, CitationContext[]>();
  for (const chunk of context) bySource.set(chunk.source_id, [...(bySource.get(chunk.source_id) || []), chunk]);
  const claims: AuditedClaim[] = [];
  const failures: string[] = [];
  for (const [index, rawClaim] of candidate.claims.entries()) {
    if (!rawClaim || typeof rawClaim !== "object") { failures.push(`claim_${index + 1}_shape_invalid`); continue; }
    const claim = rawClaim as { text?: unknown; citation_ids?: unknown };
    if (typeof claim.text !== "string" || !claim.text.trim() || !Array.isArray(claim.citation_ids)) { failures.push(`claim_${index + 1}_shape_invalid`); continue; }
    const citationIds = [...new Set(claim.citation_ids.filter((id): id is string => typeof id === "string" && id.trim()))];
    if (!citationIds.length || citationIds.some((id) => !byChunk.has(id) && !bySource.has(id))) { failures.push(`claim_${index + 1}_citation_id_invalid`); continue; }
    const cited = [...new Map(citationIds.flatMap((id) => byChunk.has(id) ? [byChunk.get(id)!] : bySource.get(id) || []).map((chunk) => [chunk.chunk_id, chunk])).values()];
    if (!claimHasTextSupport(claim.text, cited)) { failures.push(`claim_${index + 1}_source_text_support_missing`); continue; }
    claims.push({
      text: claim.text.trim(),
      citation_chunk_ids: cited.map((chunk) => chunk.chunk_id),
      citation_source_ids: [...new Set(cited.map((chunk) => chunk.source_id))],
    });
  }
  if (failures.length || !claims.length) return { valid: false, answer: null, claims: [], failures: failures.length ? failures : ["no_valid_claims"] };
  return { valid: true, answer: candidate.answer.trim(), claims, failures: [] };
}
