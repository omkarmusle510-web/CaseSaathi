export const DEFAULT_DOCUMENT_TITLE = "Incident record and supporting information";

export const OFFICIAL_REPORTING_PORTAL_URL = "https://cybercrime.gov.in/";

export const OFFICIAL_DISCLAIMER =
  "This is a user-prepared complaint/incident statement generated using CaseSaathi. It is not an FIR, government-issued document or confirmation of complaint acceptance. Follow the current official reporting procedure and attach original supporting evidence separately.";

export const EVIDENCE_ATTACHMENT_NOTICE =
  "Original supporting evidence files (screenshots, documents, recordings, and other selected records) remain separate and must be attached separately when submitting a complaint. Recorded SHA-256 digests reflect file hashes computed at preservation and do not independently prove authenticity or a complete chain of custody.";

export const EMPTY_REPORTING_DETAILS = {
  contactPhone: "",
  contactEmail: "",
  jurisdictionState: "",
  jurisdictionDistrict: "",
  policeStation: "",
  reportingAuthority: "",
  platformName: "",
  accountHandle: "",
  platformUrl: "",
  associatedIdentifier: "",
  previousReference: "",
};

const STORAGE_STATUS_LABELS = {
  uploaded: "Available",
  already_exists: "Available",
  pending_upload: "Processing",
  upload_failed: "Needs review",
  reconciliation_required: "Needs review",
  deletion_pending: "Removing",
  deleted: "Removed",
  deletion_failed: "Needs review",
};

const REVIEW_STATUS_LABELS = {
  user_review_required: "User review required",
  approved: "Approved",
  rejected: "Rejected",
};

const CERTAINTY_LABELS = {
  user_reported: "User reported",
  metadata: "Source metadata",
  uncertain: "Uncertain",
};

export function formatDocDate(value, fallback = "Date not confirmed") {
  if (!value) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

export function formatDocBytes(value) {
  const size = Number(value);
  if (!Number.isFinite(size) || size < 0) return "Size unavailable";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatStorageStatus(status) {
  return STORAGE_STATUS_LABELS[status] || "Storage status unavailable";
}

export function formatReviewStatus(status) {
  return REVIEW_STATUS_LABELS[status] || (status ? String(status).replaceAll("_", " ") : "Review pending");
}

export function formatCertainty(certainty) {
  return CERTAINTY_LABELS[certainty] || (certainty ? String(certainty).replaceAll("_", " ") : "Uncertain");
}

export function buildComplaintFilename(extension = "pdf", now = new Date()) {
  const date = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const safeExt = String(extension || "pdf").replace(/[^a-z0-9]/gi, "").toLowerCase() || "pdf";
  return `casesaathi-complaint-draft-${year}${month}${day}.${safeExt}`;
}

export function buildChronologyDraft({ selectedCase, incidents = [], events = [] }) {
  if (!selectedCase) return "Select or create a case to begin a user-reviewed draft.";
  const lines = [
    `CASE: ${selectedCase.title}`,
    "",
    selectedCase.description ? `CONTEXT\n${selectedCase.description}` : "CONTEXT\nNot provided",
    "",
    "INCIDENTS",
  ];
  if (incidents.length) {
    incidents.forEach((incident) => {
      lines.push(`- ${formatDocDate(incident.occurred_at, "Date not confirmed")}: ${incident.title}`);
      if (incident.description) lines.push(`  ${incident.description}`);
    });
  } else {
    lines.push("- No incident records added yet.");
  }

  lines.push("", "TIMELINE");
  if (events.length) {
    events.forEach((item) => {
      lines.push(`- ${formatDocDate(item.happened_at, "Date uncertain")}: ${item.label} [${formatCertainty(item.certainty)}]`);
    });
  } else {
    lines.push("- No timeline events added yet.");
  }
  return lines.join("\n");
}

function cleanText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function buildReportingGroups(details = {}) {
  const normalized = { ...EMPTY_REPORTING_DETAILS, ...(details || {}) };
  const groups = [
    {
      id: "contact",
      title: "Complainant contact",
      fields: [
        { label: "Contact / mobile number", value: cleanText(normalized.contactPhone) },
        { label: "Email address", value: cleanText(normalized.contactEmail) },
      ].filter((field) => field.value),
    },
    {
      id: "jurisdiction",
      title: "Reporting jurisdiction",
      fields: [
        { label: "State", value: cleanText(normalized.jurisdictionState) },
        { label: "District", value: cleanText(normalized.jurisdictionDistrict) },
        { label: "Police station", value: cleanText(normalized.policeStation) },
        { label: "Intended reporting authority", value: cleanText(normalized.reportingAuthority) },
      ].filter((field) => field.value),
    },
    {
      id: "platform",
      title: "Digital platform information",
      fields: [
        { label: "Platform / service name", value: cleanText(normalized.platformName) },
        { label: "Account username / handle", value: cleanText(normalized.accountHandle) },
        { label: "Profile or website URL", value: cleanText(normalized.platformUrl) },
        { label: "Associated phone / email", value: cleanText(normalized.associatedIdentifier) },
      ].filter((field) => field.value),
    },
    {
      id: "reference",
      title: "Previous reporting reference",
      fields: [
        { label: "Previous NCRP acknowledgement / complaint reference", value: cleanText(normalized.previousReference) },
      ].filter((field) => field.value),
    },
  ].filter((group) => group.fields.length > 0);

  return {
    hasAny: groups.length > 0,
    groups,
  };
}

function deriveFileType(item) {
  const mime = cleanText(item?.mime_type);
  if (mime) return mime;
  const filename = cleanText(item?.original_filename);
  const ext = filename.includes(".") ? filename.split(".").pop()?.trim().toUpperCase() : "";
  return ext || "File";
}

function buildPublicEvidenceEntries({ evidence = [], selectedEvidenceIds = [], incidents = [] }) {
  const selectedSet = new Set(selectedEvidenceIds || []);
  const incidentMap = new Map((incidents || []).map((inc) => [inc.id, inc.title]));

  return (evidence || [])
    .filter((item) => item && item.storage_status !== "deleted" && selectedSet.has(item.evidence_id))
    .map((item, index) => {
      const incidentTitle = item.incident_id ? incidentMap.get(item.incident_id) || "Linked incident" : null;
      const eventDateText = item.event_time ? formatDocDate(item.event_time) : null;
      const importedAtText = formatDocDate(item.imported_at || item.created_at, "Import date unavailable");
      // Intentionally omit private storage-provider IDs, account IDs, and object refs.
      return {
        index: index + 1,
        evidenceId: String(item.evidence_id),
        shortId: String(item.evidence_id).slice(0, 8),
        originalFilename: cleanText(item.original_filename) || "Unnamed file",
        fileType: deriveFileType(item),
        fileSize: formatDocBytes(item.size_bytes),
        eventDate: eventDateText,
        importedAt: importedAtText,
        sha256: cleanText(item.sha256) || null,
        reviewStatus: formatReviewStatus(item.review_status),
        storageStatus: formatStorageStatus(item.storage_status),
        incidentTitle,
      };
    });
}

export function buildReviewFlags({
  selectedCase = null,
  incidents = [],
  events = [],
  evidence = [],
  selectedEvidenceIds = [],
  userStatement = "",
  incidentDates = "",
  reportingDetails = {},
}) {
  const flags = [];
  if (!selectedCase) {
    flags.push("No case selected.");
    return flags;
  }
  if (!incidents.length) {
    flags.push("No incident records have been added to this case yet.");
  }
  for (const item of incidents) {
    if (!item.occurred_at) {
      flags.push(`Incident date not confirmed: ${item.title}`);
    }
  }
  if (!cleanText(incidentDates)) {
    flags.push("Incident date range has not been specified in Document details.");
  }
  for (const item of events) {
    if (!item.happened_at || item.certainty === "uncertain") {
      const reason = !item.happened_at ? "date uncertain" : "marked uncertain";
      flags.push(`Timeline uncertainty (${reason}): ${item.label}`);
    }
  }
  const activeEvidence = (evidence || []).filter((item) => item && item.storage_status !== "deleted");
  const selectedSet = new Set(selectedEvidenceIds || []);
  const relevantEvidence = activeEvidence.filter((item) => selectedSet.has(item.evidence_id));
  for (const item of relevantEvidence) {
    if (!item.incident_id) {
      flags.push(`Evidence not associated with an incident: ${item.original_filename}`);
    }
  }
  if (activeEvidence.length > 0 && relevantEvidence.length === 0) {
    flags.push("No supporting records are currently selected for inclusion.");
  }
  if (!cleanText(userStatement)) {
    flags.push("Personal statement has not been added yet.");
  }
  const reporting = buildReportingGroups(reportingDetails);
  if (!reporting.hasAny) {
    flags.push("Optional reporting details (contact, jurisdiction, or digital platform identifiers) are currently blank.");
  }
  return flags;
}

/**
 * Shared complaint document model used identically by:
 * 1) On-screen Document preview
 * 2) Local PDF generator
 * 3) Optional TXT exporter
 */
export function buildComplaintDocumentModel({
  selectedCase = null,
  incidents = [],
  events = [],
  evidence = [],
  selectedEvidenceIds = [],
  documentTitle = DEFAULT_DOCUMENT_TITLE,
  authorName = "",
  recipient = "",
  incidentDates = "",
  statement = "",
  userStatement = "",
  reportingDetails = EMPTY_REPORTING_DETAILS,
  generatedAt = new Date(),
}) {
  const safeTitle = cleanText(documentTitle) || DEFAULT_DOCUMENT_TITLE;
  const preparedBy = cleanText(authorName) || "Not provided";
  const preparedFor = cleanText(recipient) || "For review";
  const dateRange = cleanText(incidentDates) || "Not specified";
  const caseId = selectedCase?.id ? String(selectedCase.id) : "";
  const caseReference = caseId ? caseId.slice(0, 8) : "None";
  const caseTitle = cleanText(selectedCase?.title) || "No case selected";
  const caseDescription = cleanText(selectedCase?.description);
  const incidentTitleMap = new Map((incidents || []).map((inc) => [inc.id, inc.title]));

  const sortedEvents = [...(events || [])].sort((left, right) => {
    const leftDate = left.happened_at ? new Date(left.happened_at).getTime() : Number.POSITIVE_INFINITY;
    const rightDate = right.happened_at ? new Date(right.happened_at).getTime() : Number.POSITIVE_INFINITY;
    if (leftDate !== rightDate) return leftDate - rightDate;
    return new Date(left.created_at || 0).getTime() - new Date(right.created_at || 0).getTime();
  });

  const timelineEntries = sortedEvents.map((event, index) => ({
    index: index + 1,
    id: event.id || `event-${index + 1}`,
    dateText: formatDocDate(event.happened_at, "Date uncertain"),
    label: cleanText(event.label) || "Untitled timeline entry",
    certainty: event.certainty || "uncertain",
    certaintyLabel: formatCertainty(event.certainty),
    incidentTitle: event.incident_id ? incidentTitleMap.get(event.incident_id) || null : null,
  }));

  const incidentEntries = (incidents || []).map((incident, index) => ({
    index: index + 1,
    id: incident.id || `incident-${index + 1}`,
    title: cleanText(incident.title) || "Untitled incident",
    dateText: formatDocDate(incident.occurred_at, "Date not confirmed"),
    certaintyLabel: formatCertainty(incident.occurrence_certainty || "uncertain"),
    description: cleanText(incident.description),
  }));

  const activeCaseEvidence = (evidence || []).filter((item) => item && item.storage_status !== "deleted");
  const selectedEvidence = buildPublicEvidenceEntries({
    evidence: activeCaseEvidence,
    selectedEvidenceIds,
    incidents,
  });

  const additionalReporting = buildReportingGroups(reportingDetails);
  const reviewFlags = buildReviewFlags({
    selectedCase,
    incidents,
    events: sortedEvents,
    evidence: activeCaseEvidence,
    selectedEvidenceIds,
    userStatement,
    incidentDates,
    reportingDetails,
  });

  const standardReviewChecks = [
    "Confirm exact dates and chronology where known.",
    "Review the source and context of every supporting record.",
    "Remove or amend any detail that is incomplete or inaccurate.",
    "Confirm recipient or official portal requirements before sharing.",
  ];

  const editableChronology = cleanText(statement);
  const trimmedUserStatement = cleanText(userStatement);

  return {
    kicker: "CaseSaathi · Draft document",
    draftStatus: "Draft · not submitted",
    generatedAtLabel: formatDocDate(generatedAt, ""),
    documentTitle: safeTitle,
    caseId,
    caseReference,
    caseTitle,
    caseDescription,
    preparedBy,
    preparedFor,
    dateRange,
    additionalReporting,
    contextSummary: `This draft summarizes records associated with “${caseTitle}”. It is based on the information selected for review and should be checked by the person preparing it.`,
    hasUserStatement: Boolean(trimmedUserStatement),
    userStatement: trimmedUserStatement || "No user statement has been added yet.",
    editableChronology,
    incidents: incidentEntries,
    timelineCount: timelineEntries.length,
    timelineEntries,
    evidenceIndex: selectedEvidence,
    evidenceAttachmentNotice: EVIDENCE_ATTACHMENT_NOTICE,
    reviewFlags,
    standardReviewChecks,
    officialReportingPortalUrl: OFFICIAL_REPORTING_PORTAL_URL,
    disclaimer: OFFICIAL_DISCLAIMER,
    declaration: {
      text: "I confirm that this written statement and the listed supporting records have been reviewed by me, and any uncertain dates or unverified details are left marked as uncertain rather than assumed.",
      signatoryName: preparedBy !== "Not provided" ? preparedBy : "",
    },
  };
}

export function composeDraftText(model) {
  const lines = [
    model.kicker.toUpperCase(),
    `Status: ${model.draftStatus}`,
    model.generatedAtLabel ? `Prepared on: ${model.generatedAtLabel}` : null,
    "",
    model.documentTitle,
    "=".repeat(Math.min(72, Math.max(24, model.documentTitle.length))),
    "",
    `Case: ${model.caseTitle}`,
    `Case reference: ${model.caseReference}`,
    `Prepared by: ${model.preparedBy}`,
    `Prepared for: ${model.preparedFor}`,
    `Date range provided: ${model.dateRange}`,
  ].filter((line) => line !== null);

  if (model.additionalReporting.hasAny) {
    lines.push("", "ADDITIONAL REPORTING DETAILS");
    for (const group of model.additionalReporting.groups) {
      lines.push(`[${group.title}]`);
      for (const field of group.fields) {
        lines.push(`- ${field.label}: ${field.value}`);
      }
    }
  }

  lines.push("", "1. CONTEXT", model.contextSummary);
  if (model.caseDescription) {
    lines.push("", `Case context notes: ${model.caseDescription}`);
  }

  lines.push("", "2. STATEMENT", model.userStatement);

  lines.push(
    "",
    "3. TIMELINE SUMMARY",
    `${model.timelineCount} timeline ${model.timelineCount === 1 ? "entry is" : "entries are"} currently associated with this case. Verify all reported dates and source details against the originals before relying on this count.`,
  );
  if (model.timelineEntries.length) {
    for (const entry of model.timelineEntries) {
      const incidentSuffix = entry.incidentTitle ? ` [Incident: ${entry.incidentTitle}]` : "";
      lines.push(`- ${entry.dateText} — ${entry.label} (${entry.certaintyLabel})${incidentSuffix}`);
    }
  } else {
    lines.push("- No timeline entries recorded.");
  }

  if (model.editableChronology) {
    lines.push("", "Editable record chronology:", model.editableChronology);
  }

  lines.push("", "4. EVIDENCE INDEX");
  if (model.evidenceIndex.length) {
    for (const item of model.evidenceIndex) {
      lines.push(
        `${item.index}. ${item.originalFilename} (ID: ${item.evidenceId})`,
        `   Type: ${item.fileType} | Size: ${item.fileSize} | Imported: ${item.importedAt}${item.eventDate ? ` | Event time: ${item.eventDate}` : ""}`,
        `   Status: ${item.storageStatus} | Review: ${item.reviewStatus}${item.incidentTitle ? ` | Incident: ${item.incidentTitle}` : ""}`,
        `   SHA-256: ${item.sha256 || "Unavailable"}`,
      );
    }
  } else {
    lines.push("No supporting records selected.");
  }
  lines.push("", model.evidenceAttachmentNotice);

  lines.push("", "5. ITEMS REQUIRING REVIEW");
  if (model.reviewFlags.length) {
    lines.push("Review warnings:");
    for (const flag of model.reviewFlags) {
      lines.push(`! ${flag}`);
    }
  }
  lines.push("Checklist:");
  for (const check of model.standardReviewChecks) {
    lines.push(`- ${check}`);
  }

  lines.push(
    "",
    "DECLARATION & NOTICE",
    model.declaration.text,
    `Signature: ________________________   Name: ${model.declaration.signatoryName || "________________________"}   Date: ________________`,
    "",
    model.disclaimer,
    `Official NCRP reference: ${model.officialReportingPortalUrl}`,
  );

  return lines.join("\n");
}
