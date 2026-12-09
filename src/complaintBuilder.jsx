import React, { useEffect, useMemo, useState } from "react";
import {
  DEFAULT_DOCUMENT_TITLE,
  EMPTY_REPORTING_DETAILS,
  buildChronologyDraft,
  buildComplaintDocumentModel,
  buildComplaintFilename,
  composeDraftText,
  formatDocBytes,
  formatDocDate,
  formatStorageStatus,
} from "./lib/complaintDocument.js";

const LOCAL_ICON_PATHS = {
  external: <><path d="M14 4h6v6M20 4l-9 9" /><path d="M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5" /></>,
  download: <><path d="M12 4v12" /><path d="m7 11 5 5 5-5" /><path d="M5 19h14" /></>,
  check: <path d="m5 12 4 4L19 6" />,
  alert: <><path d="M12 4 21 20H3z" /><path d="M12 9v5M12 17h.01" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>,
};

function LocalIcon({ name, size = 15 }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {LOCAL_ICON_PATHS[name]}
    </svg>
  );
}

function LocalField({ label, children, hint }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint ? <small>{hint}</small> : null}
    </label>
  );
}

function triggerBrowserDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ComplaintBuilderView({
  workspace,
  selectedCaseId,
  selectedCase,
  caseContextBar = null,
}) {
  const [statement, setStatement] = useState("");
  const [userStatement, setUserStatement] = useState("");
  const [statementCaseId, setStatementCaseId] = useState(null);
  const [documentTitle, setDocumentTitle] = useState(DEFAULT_DOCUMENT_TITLE);
  const [authorName, setAuthorName] = useState("");
  const [recipient, setRecipient] = useState("");
  const [incidentDates, setIncidentDates] = useState("");
  const [reportingDetails, setReportingDetails] = useState(EMPTY_REPORTING_DETAILS);
  const [declarationConfirmed, setDeclarationConfirmed] = useState(false);
  const [selectedEvidenceIds, setSelectedEvidenceIds] = useState([]);
  const [pdfExportState, setPdfExportState] = useState(null);
  const [, setPreviewTick] = useState(0);

  const incidents = useMemo(
    () => (workspace?.incidents || []).filter((item) => item.case_id === selectedCaseId),
    [workspace?.incidents, selectedCaseId],
  );
  const events = useMemo(
    () => (workspace?.timeline || []).filter((item) => item.case_id === selectedCaseId),
    [workspace?.timeline, selectedCaseId],
  );
  const evidence = useMemo(
    () => (workspace?.evidence || []).filter((item) => item.case_id === selectedCaseId && item.storage_status !== "deleted"),
    [workspace?.evidence, selectedCaseId],
  );

  const generatedDraft = useMemo(
    () => buildChronologyDraft({ selectedCase, incidents }),
    [selectedCase, incidents],
  );

  useEffect(() => {
    if (statementCaseId !== selectedCaseId) {
      setStatement(generatedDraft);
      const savedStatement = typeof window !== "undefined" && selectedCaseId
        ? window.localStorage.getItem(`zenom:complaint:${selectedCaseId}`) || ""
        : "";
      setUserStatement(savedStatement);
      setStatementCaseId(selectedCaseId);
      setSelectedEvidenceIds(evidence.map((item) => item.evidence_id));
      // Do not persist sensitive reporting details in localStorage or carry across cases.
      setReportingDetails(EMPTY_REPORTING_DETAILS);
      setDeclarationConfirmed(false);
      setPdfExportState(null);
    }
  }, [selectedCaseId, generatedDraft, statementCaseId, evidence]);

  const documentModel = useMemo(
    () => buildComplaintDocumentModel({
      selectedCase,
      incidents,
      events,
      evidence,
      selectedEvidenceIds,
      documentTitle,
      authorName,
      recipient,
      incidentDates,
      statement,
      userStatement,
      reportingDetails,
      declarationConfirmed,
    }),
    [
      selectedCase,
      incidents,
      events,
      evidence,
      selectedEvidenceIds,
      documentTitle,
      authorName,
      recipient,
      incidentDates,
      statement,
      userStatement,
      reportingDetails,
      declarationConfirmed,
    ],
  );

  function updateReportingField(field, value) {
    setReportingDetails((current) => ({ ...current, [field]: value }));
  }

  function resetDraft() {
    setStatement(generatedDraft);
    setUserStatement("");
    if (selectedCaseId && typeof window !== "undefined") {
      window.localStorage.removeItem(`zenom:complaint:${selectedCaseId}`);
    }
    setDocumentTitle(DEFAULT_DOCUMENT_TITLE);
    setAuthorName("");
    setRecipient("");
    setIncidentDates("");
    setReportingDetails(EMPTY_REPORTING_DETAILS);
    setDeclarationConfirmed(false);
    setSelectedEvidenceIds(evidence.map((item) => item.evidence_id));
    setPdfExportState(null);
  }

  async function handleDownloadPdf() {
    if (pdfExportState?.status === "preparing") return;
    setPdfExportState({ status: "preparing", message: "Preparing PDF..." });
    try {
      // Yield a frame so "Preparing PDF..." paints before local PDF generation runs.
      await new Promise((resolve) => setTimeout(resolve, 0));
      const freshModel = buildComplaintDocumentModel({
        selectedCase,
        incidents,
        events,
        evidence,
        selectedEvidenceIds,
        documentTitle,
        authorName,
        recipient,
        incidentDates,
        statement,
        userStatement,
        reportingDetails,
        declarationConfirmed,
        generatedAt: new Date(),
      });
      const { generateComplaintPdf } = await import("./lib/complaintPdf.js");
      const { bytes, filename } = await generateComplaintPdf(freshModel);
      const blob = new Blob([bytes], { type: "application/pdf" });
      triggerBrowserDownload(blob, filename);
      setPdfExportState({ status: "success", message: "Download successful." });
    } catch (error) {
      setPdfExportState({
        status: "error",
        message: `Could not generate PDF: ${error?.message || "Unexpected error during local PDF creation."}`,
      });
    }
  }

  function handleDownloadTxt() {
    try {
      const freshModel = buildComplaintDocumentModel({
        selectedCase,
        incidents,
        events,
        evidence,
        selectedEvidenceIds,
        documentTitle,
        authorName,
        recipient,
        incidentDates,
        statement,
        userStatement,
        reportingDetails,
        declarationConfirmed,
        generatedAt: new Date(),
      });
      const blob = new Blob([composeDraftText(freshModel)], { type: "text/plain;charset=utf-8" });
      triggerBrowserDownload(blob, buildComplaintFilename("txt"));
    } catch (error) {
      setPdfExportState({
        status: "error",
        message: `Could not export TXT draft: ${error?.message || "Unexpected error."}`,
      });
    }
  }

  const isPreparingPdf = pdfExportState?.status === "preparing";

  return (
    <>
      <section className="page-heading">
        <div>
          <p className="eyebrow">05 / DOCUMENT PREPARATION</p>
          <h1>Complaint Builder</h1>
          <p className="lede">Bring reviewed records into an editable draft. Check every detail, remove anything you do not want to share, and approve the document yourself.</p>
        </div>
        <div className="heading-actions">
          <button className="button secondary" type="button" onClick={resetDraft} disabled={!selectedCase || isPreparingPdf}>Reset draft</button>
          <button className="button" type="button" onClick={handleDownloadPdf} disabled={!selectedCase || isPreparingPdf}>
            <LocalIcon name="download" size={15} />
            {isPreparingPdf ? "Preparing PDF..." : "Download PDF"}
          </button>
        </div>
      </section>
      {caseContextBar}
      {!selectedCase ? (
        <section className="panel">
          <p className="eyebrow panel-eyebrow">NO CASE</p>
          <h2>Select a case</h2>
          <div className="empty-state">Create a case on Dashboard before drafting a statement.</div>
        </section>
      ) : (
        <>
          <div className="notice info">
            <LocalIcon name="info" size={15} />
            <span>This document-preparation surface uses only records already stored for your account. It does not decide allegations, add facts, or submit anything to an authority.</span>
          </div>
          {pdfExportState ? (
            <div
              className={`notice ${pdfExportState.status === "error" ? "error" : pdfExportState.status === "success" ? "success" : "info"} export-feedback-banner`}
              role={pdfExportState.status === "error" ? "alert" : "status"}
            >
              <span>{pdfExportState.message}</span>
            </div>
          ) : null}
          <div className="complaint-layout">
            <section className="panel editor-panel">
              <div className="editor-section">
                <div className="editor-section-header">
                  <h2><span className="step-number">01</span>Document details</h2>
                </div>
                <LocalField label="Document heading">
                  <input value={documentTitle} maxLength={140} onChange={(event) => setDocumentTitle(event.target.value)} />
                </LocalField>
                <div className="grid two">
                  <LocalField label="Prepared by (optional)">
                    <input value={authorName} onChange={(event) => setAuthorName(event.target.value)} placeholder="Your name or a neutral label" />
                  </LocalField>
                  <LocalField label="Prepared for">
                    <input value={recipient} onChange={(event) => setRecipient(event.target.value)} placeholder="Authority / support service / personal record" />
                  </LocalField>
                </div>

                <details className="reporting-details-collapse">
                  <summary>Additional reporting details (optional)</summary>
                  <p className="panel-subtitle reporting-details-hint">
                    {documentModel.additionalReporting.hasAny
                      ? "Optional details aligned with police or NCRP reporting. Nothing is auto-filled from your account email or persisted in browser storage."
                      : "No additional reporting details provided. Include relevant information where available."}
                  </p>

                  <div className="reporting-subgroup">
                    <h3>A. Complainant contact</h3>
                    <div className="grid two">
                      <LocalField label="Contact / mobile number (optional)">
                        <input
                          type="tel"
                          value={reportingDetails.contactPhone}
                          onChange={(event) => updateReportingField("contactPhone", event.target.value)}
                          placeholder="e.g. +91 98XXXXXXXX"
                        />
                      </LocalField>
                      <LocalField label="Email address (optional)">
                        <input
                          type="email"
                          value={reportingDetails.contactEmail}
                          onChange={(event) => updateReportingField("contactEmail", event.target.value)}
                          placeholder="Only if you choose to include it"
                        />
                      </LocalField>
                    </div>
                  </div>

                  <div className="reporting-subgroup">
                    <h3>B. Reporting jurisdiction</h3>
                    <div className="grid two">
                      <LocalField label="State">
                        <input
                          value={reportingDetails.jurisdictionState}
                          onChange={(event) => updateReportingField("jurisdictionState", event.target.value)}
                          placeholder="e.g. Maharashtra"
                        />
                      </LocalField>
                      <LocalField label="District">
                        <input
                          value={reportingDetails.jurisdictionDistrict}
                          onChange={(event) => updateReportingField("jurisdictionDistrict", event.target.value)}
                          placeholder="e.g. Pune"
                        />
                      </LocalField>
                      <LocalField label="Police station, if known">
                        <input
                          value={reportingDetails.policeStation}
                          onChange={(event) => updateReportingField("policeStation", event.target.value)}
                          placeholder="Station name (optional)"
                        />
                      </LocalField>
                      <LocalField label="Intended reporting authority">
                        <input
                          value={reportingDetails.reportingAuthority}
                          onChange={(event) => updateReportingField("reportingAuthority", event.target.value)}
                          placeholder="e.g. NCRP / Cyber Police Station"
                        />
                      </LocalField>
                    </div>
                  </div>

                  <div className="reporting-subgroup">
                    <h3>C. Digital platform information</h3>
                    <div className="grid two">
                      <LocalField label="Platform / service name">
                        <input
                          value={reportingDetails.platformName}
                          onChange={(event) => updateReportingField("platformName", event.target.value)}
                          placeholder="e.g. Instagram, WhatsApp, UPI"
                        />
                      </LocalField>
                      <LocalField label="Relevant account username or handle">
                        <input
                          value={reportingDetails.accountHandle}
                          onChange={(event) => updateReportingField("accountHandle", event.target.value)}
                          placeholder="@handle or account ID"
                        />
                      </LocalField>
                      <LocalField label="Profile URL or relevant website URL">
                        <input
                          type="url"
                          value={reportingDetails.platformUrl}
                          onChange={(event) => updateReportingField("platformUrl", event.target.value)}
                          placeholder="https://..."
                        />
                      </LocalField>
                      <LocalField label="Associated phone number / email, if known">
                        <input
                          value={reportingDetails.associatedIdentifier}
                          onChange={(event) => updateReportingField("associatedIdentifier", event.target.value)}
                          placeholder="Identifier linked to the account"
                        />
                      </LocalField>
                    </div>
                  </div>

                  <div className="reporting-subgroup">
                    <h3>D. Previous reporting reference</h3>
                    <LocalField label="Previous NCRP acknowledgement or complaint reference, if applicable">
                      <input
                        value={reportingDetails.previousReference}
                        onChange={(event) => updateReportingField("previousReference", event.target.value)}
                        placeholder="e.g. NCRP acknowledgement number"
                      />
                    </LocalField>
                  </div>
                </details>
              </div>

              <div className="editor-section">
                <div className="editor-section-header">
                  <h2><span className="step-number">02</span>Incident summary</h2>
                  <span className="status neutral">Editable</span>
                </div>
                <LocalField label="Record chronology" hint="Generated from current case records; you can edit wording without changing the underlying records.">
                  <textarea className="statement-editor" value={statement} onChange={(event) => setStatement(event.target.value)} rows={8} />
                </LocalField>
                <LocalField label="Your statement" hint="Use your own words. Distinguish what you saw, what you were told, and what you are unsure about.">
                  <textarea
                    rows={5}
                    value={userStatement}
                    onChange={(event) => {
                      const nextValue = event.target.value;
                      setUserStatement(nextValue);
                      if (selectedCaseId && typeof window !== "undefined") {
                        window.localStorage.setItem(`zenom:complaint:${selectedCaseId}`, nextValue);
                      }
                    }}
                    placeholder="Write your statement here…"
                  />
                </LocalField>
                <LocalField label="Date range (optional)">
                  <input value={incidentDates} onChange={(event) => setIncidentDates(event.target.value)} placeholder="e.g. 7–12 October 2026" />
                </LocalField>
              </div>

              <div className="editor-section">
                <div className="editor-section-header">
                  <h2><span className="step-number">03</span>Supporting records</h2>
                  <span className="status neutral">{selectedEvidenceIds.length} selected</span>
                </div>
                <p className="panel-subtitle">Select only records you have reviewed and intend to include.</p>
                {evidence.length ? evidence.map((item) => (
                  <label className="evidence-choice" key={item.evidence_id}>
                    <input
                      type="checkbox"
                      checked={selectedEvidenceIds.includes(item.evidence_id)}
                      onChange={(event) => setSelectedEvidenceIds((current) => (
                        event.target.checked
                          ? [...new Set([...current, item.evidence_id])]
                          : current.filter((id) => id !== item.evidence_id)
                      ))}
                    />
                    <span>
                      <strong className="sensitive">{item.original_filename}</strong>
                      <small>
                        {formatDocBytes(item.size_bytes)} · {formatDocDate(item.imported_at || item.created_at)} · {formatStorageStatus(item.storage_status)}
                        {item.sha256 ? " · SHA-256 recorded" : ""}
                      </small>
                    </span>
                  </label>
                )) : (
                  <p className="panel-subtitle">No evidence is associated with this case yet. Add records in the Evidence Vault.</p>
                )}
              </div>

              <div className="editor-section">
                <div className="editor-section-header">
                  <h2><span className="step-number">04</span>Review before sharing</h2>
                </div>
                <div className="notice warning">
                  <LocalIcon name="alert" size={15} />
                  <span>Confirm the dates, names, attachments, and every statement. Unknown details are better left marked uncertain than guessed.</span>
                </div>
                <label className="evidence-choice declaration-confirmation">
                  <input
                    type="checkbox"
                    checked={declarationConfirmed}
                    onChange={(event) => setDeclarationConfirmed(event.target.checked)}
                  />
                  <span>{documentModel.declaration.text}</span>
                </label>

                {documentModel.reviewFlags.length ? (
                  <div className="flag-list review-flags-block" aria-label="Review flags">
                    {documentModel.reviewFlags.map((flag, index) => (
                      <div className="review-flag" key={`${flag}-${index}`}>
                        <span aria-hidden="true">!</span>
                        <p>{flag}</p>
                      </div>
                    ))}
                  </div>
                ) : null}

                <div className="action-row review-action-row">
                  <button
                    className="button quiet"
                    type="button"
                    onClick={() => {
                      setStatement(generatedDraft);
                      setStatementCaseId(selectedCaseId);
                    }}
                  >
                    Regenerate chronology
                  </button>
                  <button className="button" type="button" onClick={handleDownloadPdf} disabled={isPreparingPdf}>
                    <LocalIcon name="download" size={15} />
                    {isPreparingPdf ? "Preparing PDF..." : "Download PDF"}
                  </button>
                  <button className="button secondary" type="button" onClick={handleDownloadTxt} disabled={isPreparingPdf}>
                    <LocalIcon name="external" size={15} />
                    Download TXT
                  </button>
                </div>

                {pdfExportState ? (
                  <div
                    className={`notice ${pdfExportState.status === "error" ? "error" : pdfExportState.status === "success" ? "success" : "info"} export-feedback`}
                    role={pdfExportState.status === "error" ? "alert" : "status"}
                  >
                    <span>{pdfExportState.message}</span>
                  </div>
                ) : null}
              </div>
            </section>

            <section className="panel preview-panel">
              <div className="preview-toolbar">
                <strong>Document preview</strong>
                <span className="status neutral">{documentModel.draftStatus}</span>
                <button
                  className="icon-button"
                  type="button"
                  title="Refresh preview"
                  aria-label="Refresh preview"
                  onClick={() => setPreviewTick((count) => count + 1)}
                >
                  <LocalIcon name="check" size={15} />
                </button>
              </div>
              <div className="preview-paper">
                <div className="doc-kicker">{documentModel.kicker}</div>
                <h2>{documentModel.documentTitle}</h2>
                <div className="doc-meta">
                  <div><span>Prepared by</span><strong>{documentModel.preparedBy}</strong></div>
                  <div><span>Prepared for</span><strong>{documentModel.preparedFor}</strong></div>
                  <div><span>Case reference</span><strong>{documentModel.caseReference}</strong></div>
                  <div><span>Date range provided</span><strong>{documentModel.dateRange}</strong></div>
                </div>

                {documentModel.additionalReporting.hasAny ? (
                  <div className="doc-section doc-reporting-section">
                    <h3>Additional reporting details</h3>
                    {documentModel.additionalReporting.groups.map((group) => (
                      <div className="doc-reporting-group" key={group.id}>
                        <div className="doc-reporting-group-title">{group.title}</div>
                        <dl className="doc-reporting-grid">
                          {group.fields.map((field) => (
                            <div key={field.label}>
                              <dt>{field.label}</dt>
                              <dd>{field.value}</dd>
                            </div>
                          ))}
                        </dl>
                      </div>
                    ))}
                  </div>
                ) : null}

                <div className="doc-section">
                  <h3>1. Context</h3>
                  <p>{documentModel.contextSummary}</p>
                  {documentModel.caseDescription ? (
                    <p className="doc-context-notes"><strong>Case context notes:</strong> {documentModel.caseDescription}</p>
                  ) : null}
                </div>

                <div className="doc-section">
                  <h3>2. Statement</h3>
                  <p className="doc-prewrap">{documentModel.userStatement}</p>
                </div>

                <div className="doc-section">
                  <h3>3. Timeline summary</h3>
                  <p>
                    {documentModel.timelineCount} timeline {documentModel.timelineCount === 1 ? "entry is" : "entries are"} currently associated with this case. Verify all reported dates and source details against the originals before relying on this count.
                  </p>
                  {documentModel.timelineEntries.length ? (
                    <ul>
                      {documentModel.timelineEntries.map((entry) => (
                        <li key={entry.id}>
                          {entry.dateText} — {entry.label} ({entry.certaintyLabel})
                          {entry.incidentTitle ? ` · Incident: ${entry.incidentTitle}` : ""}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {documentModel.editableChronology ? (
                    <div className="doc-chronology-block">
                      <div className="doc-subheading">Editable record chronology</div>
                      <pre className="doc-chronology">{documentModel.editableChronology}</pre>
                    </div>
                  ) : null}
                </div>

                <div className="doc-section">
                  <h3>4. Evidence index</h3>
                  {documentModel.evidenceIndex.length ? (
                    <ul className="doc-evidence-list">
                      {documentModel.evidenceIndex.map((item) => (
                        <li key={item.evidenceId}>
                          <div>
                            <strong className="sensitive">{item.originalFilename}</strong>{" "}
                            <span className="doc-evidence-id">({item.shortId})</span>
                          </div>
                          <div className="doc-evidence-meta">
                            {item.fileType} · {item.fileSize} · Imported {item.importedAt}
                            {item.eventDate ? ` · Event: ${item.eventDate}` : ""}
                            {` · ${item.storageStatus} · ${item.reviewStatus}`}
                            {item.incidentTitle ? ` · Incident: ${item.incidentTitle}` : " · Unassociated"}
                          </div>
                          {item.sha256 ? (
                            <div className="doc-evidence-hash">SHA-256: <code>{item.sha256}</code></div>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div className="doc-placeholder">No supporting records selected.</div>
                  )}
                  <p className="doc-attachment-note">{documentModel.evidenceAttachmentNotice}</p>
                </div>

                <div className="doc-section">
                  <h3>5. Items requiring review</h3>
                  {documentModel.reviewFlags.length ? (
                    <ul className="doc-warning-list">
                      {documentModel.reviewFlags.map((flag, index) => (
                        <li key={`${flag}-${index}`}>{flag}</li>
                      ))}
                    </ul>
                  ) : null}
                  <ul>
                    {documentModel.standardReviewChecks.map((check) => (
                      <li key={check}>{check}</li>
                    ))}
                  </ul>
                </div>

                <div className="doc-section doc-declaration">
                  <h3>Declaration &amp; notice</h3>
                  {documentModel.declaration.confirmed ? <p>{documentModel.declaration.text}</p> : null}
                  <div className="doc-signature-grid">
                    <div><span>Signature</span><strong>______________________</strong></div>
                    <div><span>Name</span><strong>{documentModel.declaration.signatoryName || "______________________"}</strong></div>
                    <div><span>Date</span><strong>______________________</strong></div>
                    <div><span>Place</span><strong>______________________</strong></div>
                  </div>
                  <p className="doc-disclaimer">{documentModel.disclaimer}</p>
                </div>
              </div>
            </section>
          </div>
          <div className="notice warning">
            <LocalIcon name="alert" size={15} />
            <span>Review every date, certainty label, association, and allegation yourself. CaseSaathi does not provide legal advice or submit this draft.</span>
          </div>
        </>
      )}
    </>
  );
}
