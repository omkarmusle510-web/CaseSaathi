/**
 * Official-source host/publisher registry, 4-level trust hierarchy, and
 * technical vs. legal verification metadata helpers.
 *
 * Pure TypeScript with zero Deno/Supabase/provider SDK imports so it runs
 * identically in Supabase Edge Functions and Node tests.
 */

export type SourceTier =
  | "curated_official"
  | "live_official"
  | "secondary_context"
  | "internal_guidance";

export type SourceCategory =
  | "primary_legislation"
  | "subordinate_legislation"
  | "official_gazette"
  | "official_portal_guidance"
  | "official_regulatory_direction"
  | "official_court_record"
  | "official_legal_aid"
  | "live_official_web"
  | "contextual_reference"
  | "internal_guidance";

export type TrustLevel = 1 | 2 | 3 | 4;

export type AuthorityTier =
  | "statutory_repository"
  | "official_gazette"
  | "apex_or_high_court"
  | "union_ministry"
  | "national_portal"
  | "regulator"
  | "statutory_commission"
  | "legal_aid"
  | "state_authority";

export type OfficialSourceEntry = {
  host: string;
  aliases?: readonly string[];
  allowSubdomains?: boolean;
  publisher: string;
  jurisdiction: string;
  authority_tier: AuthorityTier;
  authority_weight: number;
  default_category: SourceCategory;
  audience_note?: string;
};

export const TRUST_LEVEL_DESCRIPTIONS: Record<
  SourceTier,
  { level: TrustLevel; label: string; provisional: boolean; can_support_legal_claims: boolean; description: string }
> = {
  curated_official: {
    level: 1,
    label: "Curated official source",
    provisional: false,
    can_support_legal_claims: true,
    description: "Curated, verified official primary legislation, rules, notifications, court records, or authority guidance.",
  },
  live_official: {
    level: 2,
    label: "Live official source (provisional)",
    provisional: true,
    can_support_legal_claims: true,
    description: "Live-fetched from a registered official host and technically verified; pending human legal review.",
  },
  secondary_context: {
    level: 3,
    label: "Secondary contextual reference",
    provisional: true,
    can_support_legal_claims: false,
    description: "Contextual reference only; not a primary legal authority and cannot independently support legal claims.",
  },
  internal_guidance: {
    level: 4,
    label: "CaseSaathi internal guidance",
    provisional: false,
    can_support_legal_claims: false,
    description: "Platform workflow and safety guidance authored by CaseSaathi; never government legislation.",
  },
};

/**
 * Maintained registry of authoritative Indian legal, government, judicial,
 * cybercrime reporting, emergency, and legal-aid hosts. Replaces naive
 * `.gov.in` / `.nic.in` / `.gov` suffix matching.
 */
export const OFFICIAL_SOURCE_REGISTRY: readonly OfficialSourceEntry[] = [
  {
    host: "indiacode.nic.in",
    aliases: ["www.indiacode.nic.in"],
    publisher: "India Code, Legislative Department, Ministry of Law and Justice, Government of India",
    jurisdiction: "India",
    authority_tier: "statutory_repository",
    authority_weight: 1.0,
    default_category: "primary_legislation",
  },
  {
    host: "egazette.gov.in",
    aliases: ["www.egazette.gov.in", "egazette.nic.in", "www.egazette.nic.in"],
    publisher: "The Gazette of India, Department of Publication, Government of India",
    jurisdiction: "India",
    authority_tier: "official_gazette",
    authority_weight: 1.0,
    default_category: "official_gazette",
  },
  {
    host: "legislative.gov.in",
    aliases: ["www.legislative.gov.in"],
    publisher: "Legislative Department, Ministry of Law and Justice, Government of India",
    jurisdiction: "India",
    authority_tier: "statutory_repository",
    authority_weight: 0.98,
    default_category: "primary_legislation",
  },
  {
    host: "lawmin.gov.in",
    aliases: ["www.lawmin.gov.in", "doj.gov.in"],
    publisher: "Ministry of Law and Justice, Government of India",
    jurisdiction: "India",
    authority_tier: "union_ministry",
    authority_weight: 0.96,
    default_category: "primary_legislation",
  },
  {
    host: "sansad.in",
    aliases: ["www.sansad.in", "loksabha.nic.in", "rajyasabha.nic.in"],
    publisher: "Parliament of India",
    jurisdiction: "India",
    authority_tier: "statutory_repository",
    authority_weight: 0.94,
    default_category: "primary_legislation",
  },
  {
    host: "sci.gov.in",
    aliases: ["www.sci.gov.in", "main.sci.gov.in", "digiscr.sci.gov.in", "supremecourtofindia.nic.in"],
    publisher: "Supreme Court of India",
    jurisdiction: "India",
    authority_tier: "apex_or_high_court",
    authority_weight: 0.98,
    default_category: "official_court_record",
  },
  {
    host: "ecourts.gov.in",
    aliases: ["www.ecourts.gov.in", "services.ecourts.gov.in", "judgments.ecourts.gov.in"],
    publisher: "e-Courts Services, Supreme Court e-Committee / Department of Justice, India",
    jurisdiction: "India",
    authority_tier: "apex_or_high_court",
    authority_weight: 0.93,
    default_category: "official_court_record",
  },
  {
    host: "bombayhighcourt.nic.in",
    aliases: ["www.bombayhighcourt.nic.in", "bombayhighcourt.gov.in", "www.bombayhighcourt.gov.in"],
    publisher: "High Court of Judicature at Bombay",
    jurisdiction: "Maharashtra",
    authority_tier: "apex_or_high_court",
    authority_weight: 0.94,
    default_category: "official_court_record",
  },
  {
    host: "mha.gov.in",
    aliases: ["www.mha.gov.in"],
    publisher: "Ministry of Home Affairs, Government of India",
    jurisdiction: "India",
    authority_tier: "union_ministry",
    authority_weight: 0.96,
    default_category: "official_portal_guidance",
  },
  {
    host: "meity.gov.in",
    aliases: ["www.meity.gov.in"],
    publisher: "Ministry of Electronics and Information Technology, Government of India",
    jurisdiction: "India",
    authority_tier: "union_ministry",
    authority_weight: 0.96,
    default_category: "subordinate_legislation",
  },
  {
    host: "dpbi.gov.in",
    aliases: ["www.dpbi.gov.in"],
    publisher: "Data Protection Board of India",
    jurisdiction: "India",
    authority_tier: "regulator",
    authority_weight: 0.95,
    default_category: "official_regulatory_direction",
  },
  {
    host: "wcd.gov.in",
    aliases: ["www.wcd.gov.in", "wcd.nic.in", "www.wcd.nic.in", "missionvatsalya.wcd.gov.in"],
    publisher: "Ministry of Women and Child Development, Government of India",
    jurisdiction: "India",
    authority_tier: "union_ministry",
    authority_weight: 0.94,
    default_category: "official_portal_guidance",
  },
  {
    host: "cybercrime.gov.in",
    aliases: ["www.cybercrime.gov.in"],
    publisher: "National Cyber Crime Reporting Portal (NCRP), I4C, Ministry of Home Affairs, Government of India",
    jurisdiction: "India",
    authority_tier: "national_portal",
    authority_weight: 0.96,
    default_category: "official_portal_guidance",
  },
  {
    host: "i4c.mha.gov.in",
    aliases: ["www.i4c.mha.gov.in"],
    publisher: "Indian Cybercrime Coordination Centre (I4C), Ministry of Home Affairs, Government of India",
    jurisdiction: "India",
    authority_tier: "national_portal",
    authority_weight: 0.95,
    default_category: "official_portal_guidance",
  },
  {
    host: "112.gov.in",
    aliases: ["www.112.gov.in"],
    publisher: "Emergency Response Support System (ERSS 112), Ministry of Home Affairs, Government of India",
    jurisdiction: "India",
    authority_tier: "national_portal",
    authority_weight: 0.95,
    default_category: "official_portal_guidance",
  },
  {
    host: "cert-in.org.in",
    aliases: ["www.cert-in.org.in"],
    publisher: "Indian Computer Emergency Response Team (CERT-In), MeitY, Government of India",
    jurisdiction: "India",
    authority_tier: "regulator",
    authority_weight: 0.93,
    default_category: "official_regulatory_direction",
    audience_note: "CERT-In 2022 Directions impose mandatory incident-reporting duties primarily on service providers, intermediaries, data centres, and bodies corporate; citizen victims generally report via 1930 / cybercrime.gov.in / local police.",
  },
  {
    host: "rbi.org.in",
    aliases: ["www.rbi.org.in", "cms.rbi.org.in", "sachet.rbi.org.in"],
    publisher: "Reserve Bank of India",
    jurisdiction: "India",
    authority_tier: "regulator",
    authority_weight: 0.92,
    default_category: "official_regulatory_direction",
  },
  {
    host: "uidai.gov.in",
    aliases: ["www.uidai.gov.in"],
    publisher: "Unique Identification Authority of India (UIDAI)",
    jurisdiction: "India",
    authority_tier: "regulator",
    authority_weight: 0.90,
    default_category: "official_regulatory_direction",
  },
  {
    host: "nalsa.gov.in",
    aliases: ["www.nalsa.gov.in"],
    publisher: "National Legal Services Authority (NALSA), India",
    jurisdiction: "India",
    authority_tier: "legal_aid",
    authority_weight: 0.91,
    default_category: "official_legal_aid",
  },
  {
    host: "ncw.gov.in",
    aliases: ["www.ncw.gov.in", "ncw.nic.in", "ncwapps.nic.in"],
    publisher: "National Commission for Women (NCW), Government of India",
    jurisdiction: "India",
    authority_tier: "statutory_commission",
    authority_weight: 0.90,
    default_category: "official_portal_guidance",
  },
  {
    host: "ncpcr.gov.in",
    aliases: ["www.ncpcr.gov.in"],
    publisher: "National Commission for Protection of Child Rights (NCPCR), Government of India",
    jurisdiction: "India",
    authority_tier: "statutory_commission",
    authority_weight: 0.90,
    default_category: "official_portal_guidance",
  },
  {
    host: "mahapolice.gov.in",
    aliases: ["www.mahapolice.gov.in", "cyber.mahapolice.gov.in", "citizen.mahapolice.gov.in"],
    publisher: "Maharashtra Police, Government of Maharashtra",
    jurisdiction: "Maharashtra",
    authority_tier: "state_authority",
    authority_weight: 0.92,
    default_category: "official_portal_guidance",
  },
  {
    host: "mhcyber.gov.in",
    aliases: ["www.mhcyber.gov.in", "mahacyber.gov.in", "www.mahacyber.gov.in"],
    publisher: "Maharashtra Cyber (Office of ADGP-Cyber), Government of Maharashtra",
    jurisdiction: "Maharashtra",
    authority_tier: "state_authority",
    authority_weight: 0.93,
    default_category: "official_portal_guidance",
  },
  {
    host: "maharashtra.gov.in",
    aliases: ["www.maharashtra.gov.in", "womenchild.maharashtra.gov.in"],
    publisher: "Government of Maharashtra",
    jurisdiction: "Maharashtra",
    authority_tier: "state_authority",
    authority_weight: 0.90,
    default_category: "official_portal_guidance",
  },
  {
    host: "it.maharashtra.gov.in",
    aliases: ["dit.maharashtra.gov.in", "www.it.maharashtra.gov.in"],
    publisher: "Directorate of Information Technology, Government of Maharashtra",
    jurisdiction: "Maharashtra",
    authority_tier: "state_authority",
    authority_weight: 0.89,
    default_category: "official_portal_guidance",
    audience_note: "Maharashtra IT Department Adjudicating Officer (IT Act s.46) handles civil compensation adjudication up to Rs 5 crore rather than criminal police/NCRP FIR complaints.",
  },
  {
    host: "legalservices.maharashtra.gov.in",
    aliases: ["www.legalservices.maharashtra.gov.in", "mahaslsa.gov.in", "www.mahaslsa.gov.in"],
    publisher: "Maharashtra State Legal Services Authority (MSLSA)",
    jurisdiction: "Maharashtra",
    authority_tier: "legal_aid",
    authority_weight: 0.90,
    default_category: "official_legal_aid",
  },
  {
    host: "mscw.org.in",
    aliases: ["www.mscw.org.in"],
    publisher: "Maharashtra State Commission for Women (MSCW)",
    jurisdiction: "Maharashtra",
    authority_tier: "statutory_commission",
    authority_weight: 0.89,
    default_category: "official_portal_guidance",
  },
];

/**
 * Secondary contextual hosts (Level 3): useful for background reading, news,
 * press summaries, or case commentaries, but NEVER treated as official primary
 * authority for statutory claims.
 */
export const SECONDARY_CONTEXT_HOSTS: ReadonlySet<string> = new Set([
  "pib.gov.in",
  "www.pib.gov.in",
  "mygov.in",
  "www.mygov.in",
  "vikaspedia.in",
  "prsindia.org",
  "indiankanoon.org",
  "livelaw.in",
  "barandbench.com",
  "scconline.com",
  "casemine.com",
]);

const HOST_INDEX = new Map<string, OfficialSourceEntry>();
for (const entry of OFFICIAL_SOURCE_REGISTRY) {
  HOST_INDEX.set(entry.host.toLowerCase(), entry);
  for (const alias of entry.aliases || []) {
    HOST_INDEX.set(alias.toLowerCase(), entry);
  }
}

export function normalizeHost(urlOrHost: string | null | undefined): string | null {
  if (typeof urlOrHost !== "string" || !urlOrHost.trim()) return null;
  const trimmed = urlOrHost.trim();
  try {
    const parsed = trimmed.includes("://") ? new URL(trimmed) : new URL(`https://${trimmed}`);
    return parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "") || null;
  } catch {
    return null;
  }
}

/**
 * Look up a URL or hostname in the maintained Indian official-source registry.
 * Deliberately rejects unknown `.gov.in` / `.nic.in` / `.gov` domains that are
 * not registered authorities.
 */
export function lookupOfficialSource(urlOrHost: string | null | undefined): OfficialSourceEntry | null {
  const host = normalizeHost(urlOrHost);
  if (!host) return null;
  const exact = HOST_INDEX.get(host);
  if (exact) return exact;
  for (const entry of OFFICIAL_SOURCE_REGISTRY) {
    if (entry.allowSubdomains && host.endsWith(`.${entry.host}`)) {
      return entry;
    }
  }
  return null;
}

export function trustLevelForTier(tier: SourceTier): TrustLevel {
  return TRUST_LEVEL_DESCRIPTIONS[tier].level;
}

export function canTierSupportClaims(tier: SourceTier, claimKind: "legal" | "practical" = "legal"): boolean {
  if (tier === "curated_official" || tier === "live_official") return true;
  if (tier === "internal_guidance") return claimKind === "practical";
  return false;
}

function mapDocumentTypeToCategory(documentType: string | null | undefined, fallback: SourceCategory): SourceCategory {
  switch ((documentType || "").toLowerCase()) {
    case "legislation":
      return "primary_legislation";
    case "rule":
    case "corrigendum":
    case "notification":
      return "subordinate_legislation";
    case "direction":
      return "official_regulatory_direction";
    case "judgment":
      return "official_court_record";
    case "legal_aid_guidance":
      return "official_legal_aid";
    case "reporting_guidance":
    case "emergency_guidance":
    case "faq":
    case "advisory":
      return "official_portal_guidance";
    case "zenom_guidance":
    case "internal_guidance":
      return "internal_guidance";
    default:
      return fallback;
  }
}

export function classifySourceTrust(params: {
  source_kind: "approved_knowledge" | "question_specific_web";
  url?: string | null;
  verification_status?: string | null;
  document_type?: string | null;
  source_tier?: string | null;
}): {
  source_tier: SourceTier;
  source_category: SourceCategory;
  source_quality: "official_primary" | "other";
  trust_level: TrustLevel;
  authority_weight: number;
  registry_entry: OfficialSourceEntry | null;
} {
  const registryEntry = lookupOfficialSource(params.url);
  const explicitTier = params.source_tier;
  const docType = (params.document_type || "").toLowerCase();
  const verificationStatus = (params.verification_status || "").toLowerCase();

  if (params.source_kind === "approved_knowledge") {
    const isInternal =
      explicitTier === "internal_guidance" ||
      verificationStatus === "verified_internal" ||
      docType === "zenom_guidance" ||
      docType === "internal_guidance";
    if (isInternal) {
      return {
        source_tier: "internal_guidance",
        source_category: "internal_guidance",
        source_quality: "other",
        trust_level: 4,
        authority_weight: 0.45,
        registry_entry: null,
      };
    }
    const category = mapDocumentTypeToCategory(
      params.document_type,
      registryEntry?.default_category || "primary_legislation",
    );
    return {
      source_tier: "curated_official",
      source_category: category,
      source_quality: "official_primary",
      trust_level: 1,
      authority_weight: registryEntry?.authority_weight ?? 0.94,
      registry_entry: registryEntry,
    };
  }

  if (registryEntry) {
    return {
      source_tier: "live_official",
      source_category: registryEntry.default_category === "contextual_reference" ? "live_official_web" : registryEntry.default_category,
      source_quality: "official_primary",
      trust_level: 2,
      authority_weight: Math.max(0.75, registryEntry.authority_weight - 0.12),
      registry_entry: registryEntry,
    };
  }

  return {
    source_tier: "secondary_context",
    source_category: "contextual_reference",
    source_quality: "other",
    trust_level: 3,
    authority_weight: 0.25,
    registry_entry: null,
  };
}

function decodeBasicEntities(value: string): string {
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

function extractMetaContent(html: string, names: string[]): string | null {
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const patterns = [
      new RegExp(`<meta\\b[^>]*(?:name|property|http-equiv)\\s*=\\s*["']${escaped}["'][^>]*\\bcontent\\s*=\\s*["']([^"']+)["'][^>]*>`, "i"),
      new RegExp(`<meta\\b[^>]*\\bcontent\\s*=\\s*["']([^"']+)["'][^>]*(?:name|property|http-equiv)\\s*=\\s*["']${escaped}["'][^>]*>`, "i"),
    ];
    for (const pattern of patterns) {
      const match = html.match(pattern);
      if (match && match[1]) {
        const cleaned = decodeBasicEntities(match[1]).replace(/\s+/g, " ").trim();
        if (cleaned) return cleaned;
      }
    }
  }
  return null;
}

export function normalizeDateString(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const isoMatch = trimmed.match(/\b(20\d{2}|19\d{2})-(\d{2})-(\d{2})\b/);
  if (isoMatch) return isoMatch[0];
  const dmySlash = trimmed.match(/\b(\d{1,2})[./-](\d{1,2})[./-]((?:19|20)\d{2})\b/);
  if (dmySlash) {
    const day = Number(dmySlash[1]);
    const month = Number(dmySlash[2]);
    const year = Number(dmySlash[3]);
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
      return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }
  const parsed = Date.parse(trimmed);
  if (Number.isFinite(parsed)) {
    return new Date(parsed).toISOString().slice(0, 10);
  }
  return trimmed.slice(0, 40) || null;
}

export type ExtractedHtmlMetadata = {
  publisher: string | null;
  publication_date: string | null;
  modified_date: string | null;
};

export function extractHtmlLegalMetadata(html: string, url: string): ExtractedHtmlMetadata {
  const registry = lookupOfficialSource(url);
  const metaPublisher = extractMetaContent(html, ["dc.publisher", "DC.Publisher", "og:site_name", "author", "publisher"]);
  const rawPubDate = extractMetaContent(html, [
    "article:published_time",
    "og:published_time",
    "dcterms.issued",
    "DC.date.issued",
    "dc.date",
    "DC.Date",
    "pubdate",
    "publish_date",
    "date",
  ]);
  const rawModDate = extractMetaContent(html, [
    "article:modified_time",
    "dcterms.modified",
    "last-modified",
  ]);
  let jsonLdDate: string | null = null;
  const jsonLdMatch = html.match(/"datePublished"\s*:\s*"([^"]+)"/i);
  if (jsonLdMatch?.[1]) jsonLdDate = jsonLdMatch[1];

  return {
    publisher: registry?.publisher || metaPublisher || null,
    publication_date: normalizeDateString(rawPubDate || jsonLdDate),
    modified_date: normalizeDateString(rawModDate),
  };
}

export type LegalStatusClues = {
  notification_refs: string[];
  commencement_clues: string[];
  amendment_clues: string[];
  audience_clues: string[];
};

/**
 * Inspect extracted text for statutory notifications, commencement clauses,
 * amendment/repeal markers, and organizational audience limits.
 */
export function extractLegalStatusClues(text: string): LegalStatusClues {
  const notificationRefs = new Set<string>();
  for (const match of text.matchAll(/\b(?:S\.O\.|G\.S\.R\.|No\.)\s*[0-9A-Za-z()/-]{2,28}/g)) {
    notificationRefs.add(match[0].replace(/\s+/g, " ").trim());
  }
  const commencementClues: string[] = [];
  const commencementPatterns = [
    /\b(?:shall come into force|come into force on|comes into force|with effect from|appointed day|effective from)\b[^.]{0,120}/gi,
    /\b(?:after (?:eighteen|18|twelve|12|six|6) months|different dates may be appointed)\b[^.]{0,100}/gi,
  ];
  for (const pattern of commencementPatterns) {
    for (const m of text.matchAll(pattern)) {
      const cleaned = m[0].replace(/\s+/g, " ").trim();
      if (cleaned && commencementClues.length < 4) commencementClues.push(cleaned);
    }
  }

  const amendmentClues: string[] = [];
  const amendmentPatterns = [
    /\b(?:amended by|substituted by|omitted by|repealed by|superseded by|corrigend(?:a|um)|inserted by)\b[^.]{0,100}/gi,
  ];
  for (const pattern of amendmentPatterns) {
    for (const m of text.matchAll(pattern)) {
      const cleaned = m[0].replace(/\s+/g, " ").trim();
      if (cleaned && amendmentClues.length < 4) amendmentClues.push(cleaned);
    }
  }

  const audienceClues: string[] = [];
  if (/\b(?:service providers?|intermediaries|data centres?|body corporate|virtual digital asset|within\s+6\s+hours)\b/i.test(text)) {
    audienceClues.push("Contains obligations addressed to service providers, intermediaries, data centres, or bodies corporate.");
  }

  return {
    notification_refs: [...notificationRefs].slice(0, 6),
    commencement_clues: commencementClues,
    amendment_clues: amendmentClues,
    audience_clues: audienceClues,
  };
}
