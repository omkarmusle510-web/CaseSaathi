import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PageSizes, decodePDFRawStream } from "pdf-lib";
import {
  EMPTY_REPORTING_DETAILS,
  buildChronologyDraft,
  buildComplaintDocumentModel,
  buildComplaintFilename,
  composeDraftText,
} from "../src/lib/complaintDocument.js";
import { generateComplaintPdf } from "../src/lib/complaintPdf.js";
import { ComplaintBuilderView } from "../src/complaintBuilder.jsx";

/**
 * Extracts selectable Unicode text from a pdf-lib generated PDF by resolving each
 * page's own font ToUnicode CMaps and decoding its content streams via pdf-lib.
 */
async function extractSelectablePdfText(pdfBytes: Uint8Array): Promise<{ pageCount: number; pages: string[]; fullText: string }> {
  const doc = await PDFDocument.load(pdfBytes);

  function parseCmap(cmapText: string): Map<string, string> {
    const map = new Map<string, string>();
    for (const bfCharBlock of cmapText.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
      for (const pair of bfCharBlock[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
        const gid = pair[1].toUpperCase();
        const hex = pair[2];
        const codeUnits: number[] = [];
        for (let i = 0; i < hex.length; i += 4) {
          codeUnits.push(Number.parseInt(hex.slice(i, i + 4), 16));
        }
        map.set(gid, String.fromCharCode(...codeUnits));
      }
    }
    for (const bfRangeBlock of cmapText.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
      for (const range of bfRangeBlock[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
        const start = Number.parseInt(range[1], 16);
        const end = Number.parseInt(range[2], 16);
        let dst = Number.parseInt(range[3], 16);
        const width = range[1].length;
        for (let code = start; code <= end; code += 1, dst += 1) {
          map.set(code.toString(16).toUpperCase().padStart(width, "0"), String.fromCharCode(dst));
        }
      }
    }
    return map;
  }

  function decodeHexString(hex: string, cmap: Map<string, string> | undefined): string {
    if (!cmap) return "";
    const clean = hex.replace(/\s+/g, "").toUpperCase();
    let out = "";
    for (let i = 0; i < clean.length; i += 4) {
      out += cmap.get(clean.slice(i, i + 4)) ?? "";
    }
    return out;
  }

  const pages: string[] = [];
  for (const page of doc.getPages()) {
    const resources = page.node.lookupMaybe(PDFName.of("Resources"), PDFDict);
    const fontDict = resources?.lookupMaybe(PDFName.of("Font"), PDFDict);
    const pageFontMap = new Map<string, Map<string, string>>();

    if (fontDict) {
      for (const [key, val] of fontDict.entries()) {
        const fontObj = doc.context.lookupMaybe(val, PDFDict);
        const toUnicodeRef = fontObj?.get(PDFName.of("ToUnicode"));
        const toUnicodeStream = toUnicodeRef ? doc.context.lookupMaybe(toUnicodeRef, PDFRawStream) : undefined;
        if (toUnicodeStream) {
          const cmapBytes = decodePDFRawStream(toUnicodeStream).decode();
          pageFontMap.set(key.decodeText(), parseCmap(Buffer.from(cmapBytes).toString("latin1")));
        }
      }
    }

    const contents = page.node.get(PDFName.of("Contents"));
    const contentStreams: PDFRawStream[] = [];
    const resolvedContents = doc.context.lookup(contents);
    if (resolvedContents instanceof PDFRawStream) {
      contentStreams.push(resolvedContents);
    } else if (resolvedContents instanceof PDFArray) {
      for (let i = 0; i < resolvedContents.size(); i += 1) {
        const item = doc.context.lookup(resolvedContents.get(i));
        if (item instanceof PDFRawStream) contentStreams.push(item);
      }
    }

    let activeFontName = "";
    let pageText = "";
    for (const cs of contentStreams) {
      const text = Buffer.from(decodePDFRawStream(cs).decode()).toString("latin1");
      const opRegex = /\/([^\s/]+)\s+[\d.]+\s+Tf|<([0-9A-Fa-f]+)>\s*Tj|\[(.*?)\]\s*TJ/gs;
      for (const op of text.matchAll(opRegex)) {
        if (op[1]) {
          activeFontName = op[1];
        } else if (op[2]) {
          pageText += decodeHexString(op[2], pageFontMap.get(activeFontName)) + "\n";
        } else if (op[3]) {
          let line = "";
          for (const inner of op[3].matchAll(/<([0-9A-Fa-f]+)>/g)) {
            line += decodeHexString(inner[1], pageFontMap.get(activeFontName));
          }
          pageText += line + "\n";
        }
      }
    }
    pages.push(pageText);
  }

  return { pageCount: pages.length, pages, fullText: pages.join("\n") };
}

const BASE_CASE = {
  id: "9a7c2b10-4f2d-4c8a-a123-9876543210ab",
  title: "Repeated impersonation and UPI fraud attempt",
  description: "Multiple spoofed messages demanding urgent transfer.",
};

const BASE_INCIDENTS = [
  {
    id: "inc-1",
    case_id: BASE_CASE.id,
    title: "First phishing message received",
    description: "Received unsolicited payment request pretending to be bank support.",
    occurred_at: "2026-10-08T09:15:00Z",
    occurrence_certainty: "user_reported",
  },
  {
    id: "inc-2",
    case_id: BASE_CASE.id,
    title: "Follow-up threatening call",
    description: "Caller threatened account freeze if OTP was not shared.",
    occurred_at: null,
    occurrence_certainty: "uncertain",
  },
];

function makeTimelineEvents(count: number) {
  return Array.from({ length: count }, (_, idx) => ({
    id: `tl-${idx + 1}`,
    case_id: BASE_CASE.id,
    incident_id: idx % 2 === 0 ? "inc-1" : null,
    label: `Chronology Milestone #${idx + 1}`,
    happened_at: idx === count - 1 ? null : new Date(Date.UTC(2026, 9, 8 + idx, 10, 0)).toISOString(),
    certainty: idx === count - 1 ? "uncertain" : "user_reported",
  }));
}

const BASE_EVIDENCE = [
  {
    evidence_id: "ev-11111111-aaaa-4444-8888-111111111111",
    owner_id: "private-owner-secret-id",
    case_id: BASE_CASE.id,
    incident_id: "inc-1",
    original_filename: "bank-chat-screenshot.png",
    mime_type: "image/png",
    size_bytes: 245760,
    sha256: "a".repeat(64),
    review_status: "approved",
    storage_status: "uploaded",
    event_time: "2026-10-08T09:20:00Z",
    imported_at: "2026-10-09T11:00:00Z",
    evidence_storage_objects: {
      storage_provider_id: "google_drive_pro",
      storage_account_id: "secret-drive-account-99",
      provider_object_ref: "drive-file-xyz-secret",
    },
  },
  {
    evidence_id: "ev-22222222-bbbb-4444-8888-222222222222",
    owner_id: "private-owner-secret-id",
    case_id: BASE_CASE.id,
    incident_id: null,
    original_filename: "unselected-notes.pdf",
    mime_type: "application/pdf",
    size_bytes: 102400,
    sha256: "b".repeat(64),
    review_status: "user_review_required",
    storage_status: "uploaded",
    imported_at: "2026-10-09T12:00:00Z",
  },
  {
    evidence_id: "ev-33333333-cccc-4444-8888-333333333333",
    case_id: BASE_CASE.id,
    incident_id: null,
    original_filename: "deleted-item.jpg",
    mime_type: "image/jpeg",
    size_bytes: 51200,
    sha256: "c".repeat(64),
    review_status: "rejected",
    storage_status: "deleted",
    imported_at: "2026-10-09T12:30:00Z",
  },
];

test("complaint filename follows casesaathi-complaint-draft-YYYYMMDD.pdf", () => {
  const filename = buildComplaintFilename("pdf", new Date(2026, 11, 9, 14, 30));
  assert.equal(filename, "casesaathi-complaint-draft-20261209.pdf");
});

test("shared document model includes all fields, omits empty optional reporting details, and excludes unselected/deleted/private fields", () => {
  const events = makeTimelineEvents(10);
  const chronology = buildChronologyDraft({
    selectedCase: BASE_CASE,
    incidents: BASE_INCIDENTS,
    events,
    evidence: BASE_EVIDENCE.filter((item) => item.storage_status !== "deleted"),
  });
  assert.ok(chronology.includes("Received unsolicited payment request"));
  assert.ok(chronology.includes("Caller threatened account freeze"));
  assert.equal(chronology.includes("Chronology Milestone"), false);

  const model = buildComplaintDocumentModel({
    selectedCase: BASE_CASE,
    incidents: BASE_INCIDENTS,
    events,
    evidence: BASE_EVIDENCE,
    selectedEvidenceIds: [BASE_EVIDENCE[0].evidence_id],
    documentTitle: "Formal Cybercrime Supporting Statement",
    authorName: "Asha Kulkarni",
    recipient: "National Cyber Crime Reporting Portal",
    incidentDates: "8–17 October 2026",
    statement: chronology,
    userStatement: "I received a message demanding ₹15,000 via UPI.",
    reportingDetails: EMPTY_REPORTING_DETAILS,
    generatedAt: new Date("2026-12-09T10:00:00Z"),
  });

  assert.equal(model.documentTitle, "Formal Cybercrime Supporting Statement");
  assert.equal(model.preparedBy, "Asha Kulkarni");
  assert.equal(model.preparedFor, "National Cyber Crime Reporting Portal");
  assert.equal(model.caseReference, "9a7c2b10");
  assert.equal(model.dateRange, "8–17 October 2026");
  assert.equal(model.additionalReporting.hasAny, false);
  assert.equal(model.declaration.confirmed, false);
  assert.equal(model.timelineEntries.length, 10);
  assert.equal(model.evidenceIndex.length, 1);
  assert.equal(model.evidenceIndex[0].originalFilename, "bank-chat-screenshot.png");
  assert.equal(model.evidenceIndex[0].sha256, "a".repeat(64));

  const serialized = JSON.stringify(model);
  assert.equal(serialized.includes("unselected-notes.pdf"), false);
  assert.equal(serialized.includes("deleted-item.jpg"), false);
  assert.equal(serialized.includes("google_drive_pro"), false);
  assert.equal(serialized.includes("secret-drive-account-99"), false);
  assert.equal(serialized.includes("drive-file-xyz-secret"), false);
  assert.equal(serialized.includes("private-owner-secret-id"), false);

  const txt = composeDraftText(model);
  assert.equal(txt.includes("ADDITIONAL REPORTING DETAILS"), false);
  assert.equal(txt.includes("Chronology Milestone #10"), true);
  const editableChronologyText = txt.split("Editable record chronology:")[1]?.split("4. EVIDENCE INDEX")[0] || "";
  assert.equal(editableChronologyText.includes("Chronology Milestone #10"), false);
  assert.equal(txt.includes(model.declaration.text), false);
  assert.ok(txt.includes("Signature:"));
  assert.ok(txt.includes("Date:"));
  assert.ok(txt.includes("Place:"));
  assert.equal(txt.includes("bank-chat-screenshot.png"), true);
  assert.equal(txt.includes("unselected-notes.pdf"), false);
});

test("PDF export generates valid A4 multi-page Unicode searchable PDF with all sections, reporting details, full timeline, and evidence SHA-256", async () => {
  const events = makeTimelineEvents(12);
  const longStatement = Array.from(
    { length: 28 },
    (_, i) =>
      `Paragraph ${i + 1}: On 8 October 2026 — I received a fraudulent demand for ₹25,000 (“Urgent KYC Update”) referencing café/merchant ID café-ñ-${i + 1}.`,
  ).join("\n\n");

  const model = buildComplaintDocumentModel({
    selectedCase: BASE_CASE,
    incidents: BASE_INCIDENTS,
    events,
    evidence: BASE_EVIDENCE,
    selectedEvidenceIds: [BASE_EVIDENCE[0].evidence_id],
    documentTitle: "Supporting Complaint Statement — Cyber Fraud",
    authorName: "Rohan Deshmukh",
    recipient: "Cyber Police Station, Pune",
    incidentDates: "8–20 October 2026",
    statement: "Edited chronology note: Caller impersonated bank officer at 09:15 IST.",
    userStatement: longStatement,
    reportingDetails: {
      ...EMPTY_REPORTING_DETAILS,
      contactPhone: "+91 9822001122",
      contactEmail: "rohan.personal@example.in",
      jurisdictionState: "Maharashtra",
      jurisdictionDistrict: "Pune",
      policeStation: "Shivajinagar Cyber Cell",
      reportingAuthority: "National Cyber Crime Reporting Portal (NCRP)",
      platformName: "WhatsApp / UPI",
      accountHandle: "@fake_bank_helpdesk",
      platformUrl: "https://example.invalid/profile/fake-bank-helpdesk-very-long-identifier-segment-to-verify-wrapping",
      associatedIdentifier: "+91 9000012345",
      previousReference: "NCRP-ACK-2026-99182",
    },
    generatedAt: new Date("2026-12-09T10:30:00Z"),
  });

  const result = await generateComplaintPdf(model, { now: new Date(2026, 11, 9) });
  assert.equal(result.filename, "casesaathi-complaint-draft-20261209.pdf");
  assert.ok(result.bytes instanceof Uint8Array);
  assert.ok(result.bytes.length > 2000);
  assert.equal(Buffer.from(result.bytes.slice(0, 5)).toString("ascii"), "%PDF-");
  assert.ok(Buffer.from(result.bytes.slice(-32)).toString("ascii").includes("%%EOF"));

  // Validate A4 portrait geometry via pdf-lib loader
  const parsedDoc = await PDFDocument.load(result.bytes);
  const pages = parsedDoc.getPages();
  assert.ok(pages.length >= 2, `Expected multi-page PDF for long statement, got ${pages.length} page(s)`);
  for (const page of pages) {
    const { width, height } = page.getSize();
    assert.ok(Math.abs(width - PageSizes.A4[0]) < 0.5);
    assert.ok(Math.abs(height - PageSizes.A4[1]) < 0.5);
  }

  // Validate searchable/selectable Unicode text content
  const extracted = await extractSelectablePdfText(result.bytes);
  assert.equal(extracted.pageCount, pages.length);

  // Page numbers on all pages
  for (let i = 0; i < pages.length; i += 1) {
    assert.ok(extracted.pages[i].includes(`Page ${i + 1} of ${pages.length}`), `Missing footer page number on page ${i + 1}`);
  }

  // Required fields and sections
  assert.ok(extracted.fullText.includes("Supporting Complaint Statement — Cyber Fraud"));
  assert.ok(extracted.fullText.includes("Rohan Deshmukh"));
  assert.ok(extracted.fullText.includes("Cyber Police Station, Pune"));
  assert.ok(extracted.fullText.includes("9a7c2b10"));
  assert.ok(extracted.fullText.includes("8–20 October 2026"));
  assert.ok(extracted.fullText.includes("Multiple spoofed messages demanding urgent transfer."));
  assert.ok(extracted.fullText.includes("Edited chronology note: Caller impersonated bank officer at 09:15 IST."));
  assert.equal(extracted.fullText.includes(model.declaration.text), false);
  assert.ok(extracted.fullText.includes("Signature of complainant / preparer"));
  assert.ok(extracted.fullText.includes("Date:"));
  assert.ok(extracted.fullText.includes("Place:"));

  // Additional reporting details
  assert.ok(extracted.fullText.includes("+91 9822001122"));
  assert.ok(extracted.fullText.includes("rohan.personal@example.in"));
  assert.ok(extracted.fullText.includes("Maharashtra"));
  assert.ok(extracted.fullText.includes("Shivajinagar Cyber Cell"));
  assert.ok(extracted.fullText.includes("@fake_bank_helpdesk"));
  assert.ok(extracted.fullText.includes("NCRP-ACK-2026-99182"));

  // Unicode characters preserved cleanly
  assert.ok(extracted.fullText.includes("₹25,000"));
  assert.ok(extracted.fullText.includes("café-ñ-28"));
  assert.ok(extracted.fullText.includes("Paragraph 28:"));

  // All 12 timeline entries included (no truncation)
  for (let i = 1; i <= 12; i += 1) {
    assert.ok(extracted.fullText.includes(`Chronology Milestone #${i}`), `Missing timeline milestone #${i}`);
  }

  // Selected evidence + SHA-256 included; unselected/deleted/private excluded
  assert.ok(extracted.fullText.includes("bank-chat-screenshot.png"));
  assert.ok(extracted.fullText.includes("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"));
  assert.equal(extracted.fullText.includes("unselected-notes.pdf"), false);
  assert.equal(extracted.fullText.includes("deleted-item.jpg"), false);
  assert.equal(extracted.fullText.includes("secret-drive-account-99"), false);
  assert.equal(extracted.fullText.includes("drive-file-xyz-secret"), false);

  // Official disclaimer & attachment boundary
  const normalizedFullText = extracted.fullText.replace(/\s+/g, " ");
  assert.ok(normalizedFullText.includes("It is not an FIR, government-issued document or confirmation of complaint acceptance."));
  assert.ok(normalizedFullText.includes("https://cybercrime.gov.in/"));
  assert.ok(normalizedFullText.includes("attached separately"));
});

test("PDF export handles empty optional reporting fields without blank sections", async () => {
  const model = buildComplaintDocumentModel({
    selectedCase: BASE_CASE,
    incidents: [],
    events: [],
    evidence: [],
    selectedEvidenceIds: [],
    reportingDetails: EMPTY_REPORTING_DETAILS,
  });

  const result = await generateComplaintPdf(model);
  const extracted = await extractSelectablePdfText(result.bytes);
  assert.equal(extracted.fullText.includes("Additional reporting details"), false);
  assert.equal(model.reviewFlags.some((flag) => flag.includes("Optional reporting details")), false);
  assert.ok(extracted.fullText.includes("No supporting records selected."));
  assert.ok(extracted.fullText.includes("Personal statement has not been added yet."));
});

test("affirmative declaration is included only after explicit confirmation", async () => {
  const model = buildComplaintDocumentModel({ selectedCase: BASE_CASE });
  const unconfirmedText = composeDraftText(model);
  assert.equal(unconfirmedText.includes(model.declaration.text), false);
  assert.ok(unconfirmedText.includes("Signature:"));
  assert.ok(unconfirmedText.includes("Date:"));
  assert.ok(unconfirmedText.includes("Place:"));

  const confirmedModel = buildComplaintDocumentModel({
    selectedCase: BASE_CASE,
    declarationConfirmed: true,
  });
  const confirmedText = composeDraftText(confirmedModel);
  assert.ok(confirmedText.includes(confirmedModel.declaration.text));

  const result = await generateComplaintPdf(confirmedModel);
  const extracted = await extractSelectablePdfText(result.bytes);
  assert.ok(extracted.fullText.replace(/\s+/g, " ").includes(confirmedModel.declaration.text));
  assert.ok(extracted.fullText.includes("Signature of complainant / preparer"));
  assert.ok(extracted.fullText.includes("Date:"));
  assert.ok(extracted.fullText.includes("Place:"));
});

test("PDF export blocks Devanagari text that cannot be reliably shaped and TXT retains it", async () => {
  const scriptSamples = [
    "हिन्दी भाषा में शिकायत", // conjunct and matras
    "मराठी तक्रार नोंद", // Marathi conjuncts and vowel signs
    "किरण", // pre-base short-i matra
  ];

  for (const statement of scriptSamples) {
    const model = buildComplaintDocumentModel({
      selectedCase: BASE_CASE,
      userStatement: statement,
    });
    await assert.rejects(
      generateComplaintPdf(model),
      /Devanagari text .* cannot currently be shaped reliably .* No PDF was created/,
    );
    assert.ok(composeDraftText(model).includes(statement));
  }
});

test("ComplaintBuilderView preserves existing sections, renders collapsible reporting details, full timeline, review flags, and Download PDF buttons", () => {
  const events = makeTimelineEvents(6);
  const markup = renderToStaticMarkup(
    React.createElement(ComplaintBuilderView, {
      workspace: {
        cases: [BASE_CASE],
        incidents: BASE_INCIDENTS,
        timeline: events,
        evidence: BASE_EVIDENCE,
      },
      selectedCaseId: BASE_CASE.id,
      selectedCase: BASE_CASE,
    }),
  );

  // Existing sections & numbering preserved
  assert.ok(markup.includes("01</span>Document details"));
  assert.ok(markup.includes("02</span>Incident summary"));
  assert.ok(markup.includes("03</span>Supporting records"));
  assert.ok(markup.includes("04</span>Review before sharing"));

  // Collapsible optional reporting details
  assert.ok(markup.includes("Additional reporting details (optional)"));
  assert.ok(markup.includes("Complainant contact"));
  assert.ok(markup.includes("Reporting jurisdiction"));
  assert.ok(markup.includes("Digital platform information"));
  assert.ok(markup.includes("Previous reporting reference"));
  assert.ok(markup.includes("No additional reporting details provided. Include relevant information where available."));
  assert.ok(markup.includes("declaration-confirmation"));

  // Export buttons upgraded to Download PDF + secondary TXT
  assert.ok(markup.includes("Download PDF"));
  assert.ok(markup.includes("Download TXT"));
  assert.equal(markup.includes("Export draft"), false);

  // Review flags rendered in yellow warning list
  assert.ok(markup.includes("review-flag"));
  assert.ok(markup.includes("Incident date not confirmed: Follow-up threatening call"));
  assert.ok(markup.includes("Personal statement has not been added yet."));

  // Preview includes all 6 timeline entries (no 4-entry slice)
  assert.ok(markup.includes("Chronology Milestone #5"));
  assert.ok(markup.includes("Chronology Milestone #6"));

  // Deleted evidence never appears
  assert.equal(markup.includes("deleted-item.jpg"), false);
});
