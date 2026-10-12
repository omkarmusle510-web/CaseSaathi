import { useEffect, useMemo, useState } from "react";
import {
  addIncident,
  addTimelineEvent,
  createCaseRecord,
  getStorageStatus,
  listCaseRecord,
  uploadEvidence,
} from "./lib/api.js";
import { configurationMessage, supabase, supabaseConfigured } from "./lib/supabase.js";

const PROVIDERS = [
  { id: "supabase_storage", label: "Private Zenom storage" },
  { id: "google_drive_pro", label: "Connected Drive · Pro" },
  { id: "google_drive_plus", label: "Connected Drive · Plus" },
];

const VIEWS = [
  { id: "home", label: "Home / Dashboard" },
  { id: "safepath", label: "SafePath" },
  { id: "case-storage", label: "Case Storage" },
  { id: "privacy", label: "Privacy & Account" },
  { id: "storage-admin", label: "Storage Administration", admin: true },
];

const STORAGE_STATUS_COPY = {
  uploaded: { label: "Stored and verified", tone: "ready" },
  already_exists: { label: "Already stored and verified", tone: "ready" },
  pending_upload: { label: "Upload pending verification", tone: "pending" },
  upload_failed: { label: "Storage could not be verified", tone: "error" },
  reconciliation_required: { label: "Storage needs reconciliation", tone: "pending" },
  deletion_pending: { label: "Deletion pending verification", tone: "pending" },
  deleted: { label: "Deleted from storage", tone: "muted" },
  deletion_failed: { label: "Deletion needs review", tone: "error" },
};

function getInitialView() {
  if (typeof window === "undefined") return "home";
  const requested = window.location.hash.replace(/^#/, "");
  return VIEWS.some((view) => view.id === requested) ? requested : "home";
}

function providerLabel(providerId) {
  return PROVIDERS.find((provider) => provider.id === providerId)?.label || "Selected storage destination";
}

function storageStatusCopy(status) {
  return STORAGE_STATUS_COPY[status] || { label: "Storage status unavailable", tone: "pending" };
}

function capabilityStatusCopy(status) {
  const normalized = String(status || "").toLowerCase();
  if (normalized === "ready") return "Ready";
  if (normalized === "authorization_required") return "Authorization required";
  if (normalized === "disabled") return "Disabled";
  if (normalized === "error") return "Provider error";
  if (normalized === "not_configured") return "Not configured";
  if (normalized === "unavailable") return "Unavailable";
  return normalized ? normalized.replaceAll("_", " ") : "Status unavailable";
}

function capabilityTone(status) {
  return status === "ready" ? "ready" : status === "error" ? "error" : "pending";
}

function Panel({ eyebrow, title, children, className = "" }) {
  return (
    <section className={`panel ${className}`}>
      {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
      {title ? <h2>{title}</h2> : null}
      {children}
    </section>
  );
}

function Field({ label, children, hint }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint ? <small>{hint}</small> : null}
    </label>
  );
}

function StatusNotice({ notice }) {
  if (!notice) return null;
  return (
    <div className={`notice ${notice.type || "info"}`} role={notice.type === "error" ? "alert" : "status"}>
      {notice.message}
    </div>
  );
}

function LoadingState({ message = "Loading…" }) {
  return <div className="loading-state" role="status" aria-live="polite">{message}</div>;
}

function EmptyState({ children }) {
  return <div className="empty-state">{children}</div>;
}

function AuthPanel({ session, onSession, onNotice, loading }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);

  async function signIn(event) {
    event.preventDefault();
    if (!supabase) return;
    setBusy(true);
    const { error } = await supabase.auth.signInWithOtp({ email });
    setBusy(false);
    onNotice(error
      ? { type: "error", message: error.message }
      : { type: "success", message: "Check your email for the sign-in link. No password is collected here." });
  }

  async function signOut() {
    const { error } = await supabase?.auth.signOut() || {};
    if (error) {
      onNotice({ type: "error", message: error.message });
      return;
    }
    onSession(null);
  }

  if (loading) return <div className="auth-loading" role="status">Checking sign-in…</div>;

  if (session) {
    return (
      <div className="auth-state">
        <span className="signed-in">Signed in as {session.user?.email || "authorized user"}</span>
        <button className="button quiet" type="button" onClick={signOut}>Sign out</button>
      </div>
    );
  }

  if (!supabaseConfigured) {
    return <div className="auth-unavailable">Sign-in is unavailable until Supabase is configured.</div>;
  }

  return (
    <form className="auth-form" onSubmit={signIn}>
      <Field label="Email for a magic link">
        <input required type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" />
      </Field>
      <button className="button primary" disabled={busy} type="submit">{busy ? "Sending…" : "Sign in"}</button>
    </form>
  );
}

function Navigation({ activeView, onNavigate }) {
  return (
    <nav className="primary-nav" aria-label="Primary navigation">
      <div className="nav-scroll">
        {VIEWS.map((view) => (
          <button
            className={`nav-button ${activeView === view.id ? "active" : ""}`}
            key={view.id}
            type="button"
            aria-current={activeView === view.id ? "page" : undefined}
            onClick={() => onNavigate(view.id)}
          >
            {view.label}{view.admin ? <span className="nav-badge">Admin</span> : null}
          </button>
        ))}
      </div>
    </nav>
  );
}

function ProviderStatus({ storageStatus, loading, error, selectedProvider, onProviderChange, onRefresh }) {
  if (loading) {
    return (
      <Panel eyebrow="STORAGE ROUTING" title="Choose one destination">
        <LoadingState message="Checking available storage destinations…" />
      </Panel>
    );
  }

  if (error) {
    return (
      <Panel eyebrow="STORAGE ROUTING" title="Storage status unavailable">
        <div className="error-state" role="alert">
          <p>{error}</p>
          <button className="button quiet" type="button" onClick={onRefresh}>Try again</button>
        </div>
      </Panel>
    );
  }

  const providers = storageStatus?.providers?.length
    ? storageStatus.providers
    : PROVIDERS.map((provider) => ({
      ...provider,
      status: storageStatus ? "not_configured" : "unavailable",
      reason: storageStatus ? "No destination status was returned." : "Sign in and configure storage to check this destination.",
    }));

  return (
    <Panel eyebrow="STORAGE ROUTING" title="Choose one destination">
      <p className="muted">Each destination is independent. Zenom does not merge quotas or silently fail over to another account.</p>
      <Field label="Active provider">
        <select value={selectedProvider} onChange={(event) => onProviderChange(event.target.value)}>
          {providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.label || providerLabel(provider.id)}</option>)}
        </select>
      </Field>
      <div className="provider-list">
        {providers.map((provider) => (
          <div className="provider-row" key={provider.id}>
            <div>
              <strong>{provider.label || providerLabel(provider.id)}</strong>
              <small>{provider.reason || (provider.status === "ready" ? "Available for an explicit upload." : "No upload success is claimed.")}</small>
            </div>
            <span className={`status-pill ${capabilityTone(provider.status)}`}>{capabilityStatusCopy(provider.status)}</span>
          </div>
        ))}
      </div>
      <p className="microcopy">Drive access requires explicit server-side OAuth authorization. A Google AI subscription alone is not treated as API access.</p>
    </Panel>
  );
}

function CaseRecord({ caseRecord }) {
  if (!caseRecord) {
    return (
      <Panel eyebrow="CASE RECORD" title="No case loaded">
        <EmptyState>Create a case above to see reviewed incidents, timeline entries, and evidence in one record.</EmptyState>
      </Panel>
    );
  }

  const hasContent = caseRecord.incidents?.length || caseRecord.timeline?.length || caseRecord.evidence?.length;
  return (
    <Panel eyebrow="CASE RECORD" title={caseRecord.case?.title || "Untitled case"} className="record-panel">
      <p className="muted">Case reference: <code>{caseRecord.case?.id || "not available"}</code></p>
      {caseRecord.case?.description ? <p className="record-description">{caseRecord.case.description}</p> : null}
      {caseRecord.incidents?.length ? (
        <div className="record-block">
          <h3>Incidents</h3>
          {caseRecord.incidents.map((incident) => (
            <div className="record-item" key={incident.id}>
              <strong>{incident.title}</strong>
              <span>{incident.occurred_at || "Time not confirmed"}</span>
              <p>{incident.description}</p>
            </div>
          ))}
        </div>
      ) : null}
      {caseRecord.timeline?.length ? (
        <div className="record-block">
          <h3>Timeline</h3>
          {caseRecord.timeline.map((event) => (
            <div className="record-item" key={event.id}>
              <strong>{event.label}</strong>
              <span>{event.happened_at || "Date uncertain"} · {event.certainty}</span>
            </div>
          ))}
        </div>
      ) : null}
      {caseRecord.evidence?.length ? (
        <div className="record-block">
          <h3>Evidence</h3>
          {caseRecord.evidence.map((item) => {
            const stored = item.evidence_storage_objects?.[0];
            const storageCopy = storageStatusCopy(item.storage_status);
            return (
              <div className="record-item evidence-record" key={item.evidence_id}>
                <strong>{item.original_filename}</strong>
                <span className={`status-pill ${storageCopy.tone}`}>{storageCopy.label}</span>
                <p>Destination: {stored ? providerLabel(stored.storage_provider_id) : "Not confirmed"}</p>
                <p>Integrity check: {item.sha256 ? "SHA-256 recorded" : "Pending"}</p>
              </div>
            );
          })}
        </div>
      ) : null}
      {!hasContent ? <EmptyState>Your reviewed incident, timeline, and evidence records will appear here.</EmptyState> : null}
    </Panel>
  );
}

function HomeView({ session, caseRecord, canOperate, storageState, onNavigate }) {
  const storageSummary = !supabaseConfigured
    ? "Supabase unavailable"
    : !session
      ? "Sign-in required"
      : storageState.status === "loading"
        ? "Checking destinations"
        : storageState.status === "error"
          ? "Status unavailable"
          : storageState.status === "ready"
            ? "Destination status checked"
            : "Not checked";

  const recordSummary = caseRecord
    ? `${caseRecord.incidents?.length || 0} incidents · ${caseRecord.timeline?.length || 0} timeline entries · ${caseRecord.evidence?.length || 0} evidence items`
    : "No case is loaded in this session";

  return (
    <>
      <section className="view-heading">
        <span className="kicker">HOME / DASHBOARD</span>
        <h2>Make the next careful step visible.</h2>
        <p>Start with a private case record, review what you have, and keep legal information separate from evidence organization.</p>
      </section>
      <div className="dashboard-grid">
        <Panel eyebrow="CONTINUE" title={caseRecord ? caseRecord.case?.title || "Current case" : "Start a case record"} className="dashboard-primary">
          <p className="muted">{caseRecord ? "Your current case is available in the Case Storage workspace." : "Create a case only after signing in. Zenom does not keep case data in this browser-only state."}</p>
          <button className="button primary" type="button" onClick={() => onNavigate("case-storage")}>
            {caseRecord ? "Open Case Storage" : "Open Case Storage"}
          </button>
        </Panel>
        <Panel eyebrow="SESSION SNAPSHOT" title="Current workspace">
          <div className="snapshot-list">
            <div><span>Account</span><strong>{session?.user?.email || "Not signed in"}</strong></div>
            <div><span>Case record</span><strong>{recordSummary}</strong></div>
            <div><span>Storage</span><strong>{storageSummary}</strong></div>
          </div>
        </Panel>
      </div>
      <div className="grid three-col">
        <Panel eyebrow="SAFEPATH" title="Legal-information shell">
          <p className="muted">The legal corpus and provider are unavailable. SafePath will abstain and keep you in evidence-only mode.</p>
          <button className="button quiet" type="button" onClick={() => onNavigate("safepath")}>View SafePath status</button>
        </Panel>
        <Panel eyebrow="PRIVACY" title="Account boundaries">
          <p className="muted">Review sign-in, private storage, external-processing consent, and what Zenom does not claim.</p>
          <button className="button quiet" type="button" onClick={() => onNavigate("privacy")}>Open privacy settings</button>
        </Panel>
        <Panel eyebrow="ADMINISTRATION" title="Storage administration">
          <p className="muted">This surface is available only when the backend explicitly grants the storage administration capability.</p>
          <button className="button quiet" type="button" onClick={() => onNavigate("storage-admin")}>Check access</button>
        </Panel>
      </div>
      {!canOperate ? <div className="notice info">Sign in to enable protected case and storage operations. You can still review the product boundaries above.</div> : null}
    </>
  );
}

function SafePathView({ onNavigate }) {
  return (
    <>
      <section className="view-heading">
        <span className="kicker">SAFEPATH / LEGAL INFORMATION</span>
        <h2>Grounded legal information starts with an available corpus.</h2>
        <p>SafePath is the legal-information shell. It does not turn an unavailable provider into an answer.</p>
      </section>
      <div className="grid two-col">
        <Panel eyebrow="ABSTENTION STATE" title="Legal corpus unavailable" className="abstention-panel">
          <div className="abstention-state" role="status">
            <strong>No legal answer is available</strong>
            <span>The approved legal corpus and legal-information provider have not been connected in this build.</span>
          </div>
          <p className="muted">SafePath will not invent legal guidance, sources, citations, jurisdiction-specific conclusions, or provider success. There is no answer to review here.</p>
          <ul className="boundary-list">
            <li>No legal answer generated</li>
            <li>No source list or citation claimed</li>
            <li>No provider request presented as successful</li>
          </ul>
        </Panel>
        <Panel eyebrow="EVIDENCE-ONLY MODE" title="Keep organizing what you know">
          <p className="muted">You can still create a private case, record incidents, add reviewed timeline entries, and preserve original evidence. Those records are not legal advice.</p>
          <button className="button primary" type="button" onClick={() => onNavigate("case-storage")}>Open Case Storage</button>
        </Panel>
      </div>
      <Panel eyebrow="QUESTION SHELL" title="Ask SafePath">
        <Field label="Legal question" hint="Unavailable while the approved corpus/provider is unavailable. This field does not submit or generate an answer.">
          <textarea disabled rows="4" placeholder="Legal information is unavailable in this build." />
        </Field>
        <button className="button secondary" disabled type="button">Unavailable — no legal provider connected</button>
      </Panel>
    </>
  );
}

function PrivacyView({ session }) {
  return (
    <>
      <section className="view-heading">
        <span className="kicker">PRIVACY / ACCOUNT</span>
        <h2>Know what Zenom stores and what it does not claim.</h2>
        <p>These settings describe the current account and privacy boundary without implying capabilities that are not connected.</p>
      </section>
      <div className="grid two-col">
        <Panel eyebrow="ACCOUNT" title="Sign-in status">
          <div className="account-summary">
            <div className="account-avatar" aria-hidden="true">{session ? "✓" : "—"}</div>
            <div>
              <strong>{session ? "Authenticated session" : "No authenticated session"}</strong>
              <p className="muted">{session?.user?.email || "Sign in from the top bar to use protected case operations."}</p>
            </div>
          </div>
          <p className="microcopy">Authentication uses a passwordless email link. The browser does not collect a password here.</p>
        </Panel>
        <Panel eyebrow="CONFIGURATION" title="Connection status">
          <div className="settings-list">
            <div><span>Supabase project</span><strong>{supabaseConfigured ? "Configured" : "Not configured"}</strong></div>
            <div><span>Case and evidence persistence</span><strong>{supabaseConfigured && session ? "Protected operations available" : "Unavailable"}</strong></div>
            <div><span>Legal corpus/provider</span><strong>Unavailable</strong></div>
          </div>
        </Panel>
      </div>
      <Panel eyebrow="PRIVACY BOUNDARY" title="Evidence stays under explicit control">
        <div className="boundary-grid">
          <div><strong>Private by default</strong><p className="muted">Evidence is sent only through an authenticated protected operation. No public evidence URLs are claimed.</p></div>
          <div><strong>Explicit destination</strong><p className="muted">A selected external destination requires explicit consent for that upload. Zenom does not silently copy or fail over.</p></div>
          <div><strong>Separate from legal information</strong><p className="muted">Your evidence is not presented as a legal corpus, legal answer, source, or citation.</p></div>
          <div><strong>Honest capability state</strong><p className="muted">Unavailable providers remain unavailable in the interface; a subscription alone is not treated as authorization.</p></div>
        </div>
      </Panel>
    </>
  );
}

function readAdminCapability(storageStatus) {
  const candidates = [
    storageStatus?.adminCapability,
    storageStatus?.admin,
    storageStatus?.capabilities?.storage_admin,
    storageStatus?.capabilities?.storageAdministration,
    storageStatus?.capabilities?.admin,
    storageStatus?.authorization?.storage_admin,
  ];
  const candidate = candidates.find((value) => value !== undefined && value !== null);

  if (candidate === true) return { allowed: true, label: "Granted by backend" };
  if (candidate === false) return { allowed: false, label: "Not granted by backend" };
  if (Array.isArray(storageStatus?.capabilities)) {
    const granted = storageStatus.capabilities.some((capability) => ["storage_admin", "storage_administration"].includes(String(capability).toLowerCase()));
    if (granted) return { allowed: true, label: "Granted by backend" };
  }
  if (candidate && typeof candidate === "object") {
    const state = String(candidate.status || candidate.state || "").toLowerCase();
    const allowed = candidate.allowed === true || candidate.granted === true || ["allowed", "granted", "ready", "enabled"].includes(state);
    return {
      allowed,
      label: allowed ? "Granted by backend" : "Not granted by backend",
      reason: candidate.reason || candidate.message || null,
    };
  }
  return {
    allowed: false,
    label: "Not returned by backend",
    reason: "The storage-status response did not return a storage administration capability for this account.",
  };
}

function AdminProviderStatus({ storageStatus, onRefresh }) {
  const providers = storageStatus?.providers || [];
  return (
    <Panel eyebrow="PROVIDER HEALTH" title="Storage destinations">
      {providers.length ? (
        <div className="admin-provider-grid">
          {providers.map((provider) => (
            <div className="admin-provider-card" key={provider.id}>
              <strong>{provider.label || providerLabel(provider.id)}</strong>
              <span className={`status-pill ${capabilityTone(provider.status)}`}>{capabilityStatusCopy(provider.status)}</span>
              <p>{provider.reason || "No additional provider message was returned."}</p>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState>No provider health records were returned by the backend.</EmptyState>
      )}
      <div className="admin-actions">
        <button className="button quiet" type="button" onClick={onRefresh}>Refresh status</button>
        <span className="microcopy">This refresh reads backend status; it does not change provider configuration.</span>
      </div>
    </Panel>
  );
}

function StorageAdminView({ session, storageStatus, storageState, onRefresh }) {
  if (!session) {
    return (
      <>
        <section className="view-heading">
          <span className="kicker">STORAGE ADMINISTRATION</span>
          <h2>Administration access is protected.</h2>
          <p>This surface requires an authenticated user and an explicit backend capability.</p>
        </section>
        <Panel eyebrow="AUTHENTICATION REQUIRED" title="Sign in to check access">
          <div className="forbidden-state" role="status">
            <strong>No authenticated user</strong>
            <span>Privileged storage administration controls are unavailable until a session is established.</span>
          </div>
        </Panel>
      </>
    );
  }

  if (storageState.status === "loading" || storageState.status === "idle") {
    return (
      <>
        <section className="view-heading">
          <span className="kicker">STORAGE ADMINISTRATION</span>
          <h2>Checking backend authorization.</h2>
          <p>Administration access is never inferred in the browser.</p>
        </section>
        <Panel eyebrow="ACCESS CHECK" title="Waiting for backend status"><LoadingState message="Checking authenticated storage capability…" /></Panel>
      </>
    );
  }

  if (storageState.status === "error") {
    return (
      <>
        <section className="view-heading">
          <span className="kicker">STORAGE ADMINISTRATION</span>
          <h2>Administration status could not be checked.</h2>
          <p>No privileged controls are shown when the backend status is unavailable.</p>
        </section>
        <Panel eyebrow="ACCESS CHECK" title="Status unavailable">
          <div className="error-state" role="alert">
            <p>{storageState.error}</p>
            <button className="button quiet" type="button" onClick={onRefresh}>Try again</button>
          </div>
        </Panel>
      </>
    );
  }

  const capability = readAdminCapability(storageStatus);
  return (
    <>
      <section className="view-heading">
        <span className="kicker">STORAGE ADMINISTRATION</span>
        <h2>{capability.allowed ? "Storage administration" : "Storage administration is unavailable"}</h2>
        <p>{capability.allowed ? "The backend returned an explicit administration capability for this session." : "Ordinary users cannot access privileged storage administration controls."}</p>
      </section>
      {!capability.allowed ? (
        <Panel eyebrow="FORBIDDEN / UNAVAILABLE" title="No administration capability">
          <div className="forbidden-state" role="status">
            <strong>{capability.label}</strong>
            <span>{capability.reason || "The backend did not grant storage administration for this account."}</span>
          </div>
          <p className="microcopy">No privileged controls are rendered. Storage status for ordinary case work remains available in Case Storage when the user is authorized.</p>
        </Panel>
      ) : (
        <>
          <Panel eyebrow="ACCESS CHECK" title="Backend capability">
            <div className="admin-access-granted" role="status"><strong>{capability.label}</strong><span>Provider health below is read from the authenticated backend response.</span></div>
          </Panel>
          <AdminProviderStatus storageStatus={storageStatus} onRefresh={onRefresh} />
        </>
      )}
    </>
  );
}

function CaseStorageView({
  canOperate,
  storageStatus,
  storageState,
  selectedProvider,
  setSelectedProvider,
  onRefreshStorage,
  caseRecord,
  busy,
  caseTitle,
  setCaseTitle,
  caseDescription,
  setCaseDescription,
  incidentTitle,
  setIncidentTitle,
  incidentDescription,
  setIncidentDescription,
  incidentDate,
  setIncidentDate,
  timelineLabel,
  setTimelineLabel,
  timelineDate,
  setTimelineDate,
  timelineCertainty,
  setTimelineCertainty,
  file,
  setFile,
  incidentId,
  externalProcessingConsent,
  setExternalProcessingConsent,
  onCreateCase,
  onIncident,
  onTimeline,
  onEvidence,
}) {
  const activeCaseId = caseRecord?.case?.id;
  const hasCase = Boolean(activeCaseId);
  return (
    <>
      <section className="view-heading">
        <span className="kicker">CASE STORAGE / EVIDENCE WORKSPACE</span>
        <h2>Keep the original. Review every inference.</h2>
        <p>Zenom helps organize incidents, timeline entries, and evidence while keeping the user in control. It does not determine guilt, submit complaints, or silently share files.</p>
      </section>
      <div className="trust-card wide-trust-card"><strong>Privacy boundary</strong><span>Private storage only · no public evidence URLs · no provider fallback</span></div>
      <div className="grid two-col">
        <Panel eyebrow="01 / CASE" title="Create a case">
          <form onSubmit={onCreateCase}>
            <Field label="Case title"><input required disabled={!canOperate || hasCase} value={caseTitle} onChange={(event) => setCaseTitle(event.target.value)} placeholder="e.g. Repeated contact record" /></Field>
            <Field label="Context (optional)"><textarea disabled={!canOperate || hasCase} value={caseDescription} onChange={(event) => setCaseDescription(event.target.value)} rows="4" placeholder="Your words, not an automated conclusion." /></Field>
            <button className="button primary" disabled={!canOperate || hasCase || busy} type="submit">{busy ? "Saving…" : hasCase ? "Case created" : "Create case"}</button>
          </form>
        </Panel>
        <ProviderStatus
          storageStatus={storageStatus}
          loading={storageState.status === "loading"}
          error={storageState.status === "error" ? storageState.error : null}
          selectedProvider={selectedProvider}
          onProviderChange={setSelectedProvider}
          onRefresh={onRefreshStorage}
        />
      </div>
      <div className="grid three-col">
        <Panel eyebrow="02 / INCIDENT" title="Record an occurrence">
          <form onSubmit={onIncident}>
            <Field label="Incident title"><input required disabled={!canOperate || !hasCase || busy} value={incidentTitle} onChange={(event) => setIncidentTitle(event.target.value)} placeholder="What happened?" /></Field>
            <Field label="Event date (optional)" hint="Leave blank if uncertain; import time is kept separately."><input disabled={!canOperate || !hasCase || busy} type="datetime-local" value={incidentDate} onChange={(event) => setIncidentDate(event.target.value)} /></Field>
            <Field label="Description"><textarea required disabled={!canOperate || !hasCase || busy} value={incidentDescription} onChange={(event) => setIncidentDescription(event.target.value)} rows="5" placeholder="Use the user's account. Keep machine suggestions separate." /></Field>
            <button className="button secondary" disabled={!canOperate || !hasCase || busy} type="submit">Save incident</button>
          </form>
        </Panel>
        <Panel eyebrow="03 / TIMELINE" title="Add a reviewed event">
          <form onSubmit={onTimeline}>
            <Field label="Event label"><input required disabled={!canOperate || !hasCase || busy} value={timelineLabel} onChange={(event) => setTimelineLabel(event.target.value)} placeholder="Message received" /></Field>
            <Field label="Date (optional)"><input disabled={!canOperate || !hasCase || busy} type="datetime-local" value={timelineDate} onChange={(event) => setTimelineDate(event.target.value)} /></Field>
            <Field label="Certainty"><select disabled={!canOperate || !hasCase || busy} value={timelineCertainty} onChange={(event) => setTimelineCertainty(event.target.value)}><option value="user_reported">User reported</option><option value="metadata">Source metadata</option><option value="uncertain">Uncertain</option></select></Field>
            <button className="button secondary" disabled={!canOperate || !hasCase || busy} type="submit">Save timeline event</button>
          </form>
        </Panel>
        <Panel eyebrow="04 / EVIDENCE VAULT" title="Preserve an original">
          <form onSubmit={onEvidence}>
            <Field label="File" hint="The original is hashed before provider upload; derived artifacts never overwrite it."><input required disabled={!canOperate || !hasCase || busy} type="file" onChange={(event) => setFile(event.target.files?.[0] || null)} /></Field>
            {selectedProvider !== "supabase_storage" ? <label className="consent-check"><input type="checkbox" disabled={!canOperate || !hasCase || busy} checked={externalProcessingConsent} onChange={(event) => setExternalProcessingConsent(event.target.checked)} /><span>I explicitly authorize sending this evidence to the selected external Google Drive account for this upload.</span></label> : null}
            <p className="microcopy">Selected destination: <strong>{providerLabel(selectedProvider)}</strong>. Upload does not silently copy to the other accounts.</p>
            <button className="button secondary" disabled={!canOperate || !hasCase || busy || (selectedProvider !== "supabase_storage" && !externalProcessingConsent)} type="submit">{busy ? "Verifying storage…" : "Preserve evidence"}</button>
          </form>
        </Panel>
      </div>
      <CaseRecord caseRecord={caseRecord} />
    </>
  );
}

export default function App() {
  const [session, setSession] = useState(null);
  const [sessionLoading, setSessionLoading] = useState(Boolean(supabase));
  const [notice, setNotice] = useState(null);
  const [storageStatus, setStorageStatus] = useState(null);
  const [storageState, setStorageState] = useState({ status: "idle", error: null });
  const [activeView, setActiveView] = useState(getInitialView);
  const [selectedProvider, setSelectedProvider] = useState("supabase_storage");
  const [caseRecord, setCaseRecord] = useState(null);
  const [busy, setBusy] = useState(false);
  const [caseTitle, setCaseTitle] = useState("");
  const [caseDescription, setCaseDescription] = useState("");
  const [incidentTitle, setIncidentTitle] = useState("");
  const [incidentDescription, setIncidentDescription] = useState("");
  const [incidentDate, setIncidentDate] = useState("");
  const [timelineLabel, setTimelineLabel] = useState("");
  const [timelineDate, setTimelineDate] = useState("");
  const [timelineCertainty, setTimelineCertainty] = useState("user_reported");
  const [file, setFile] = useState(null);
  const [incidentId, setIncidentId] = useState("");
  const [externalProcessingConsent, setExternalProcessingConsent] = useState(false);

  const activeCaseId = caseRecord?.case?.id;
  const hasCase = Boolean(activeCaseId);
  const canOperate = supabaseConfigured && Boolean(session);
  const setupHint = useMemo(() => {
    if (!supabaseConfigured) return configurationMessage();
    if (!sessionLoading && !session) return "Sign in before creating a case or uploading evidence. Protected operations are performed by Supabase and Edge Functions.";
    return null;
  }, [session, sessionLoading]);

  function handleSession(nextSession) {
    setSession(nextSession);
    if (!nextSession) {
      setCaseRecord(null);
      setStorageStatus(null);
      setStorageState({ status: "idle", error: null });
    }
  }

  function navigate(view) {
    setActiveView(view);
    if (typeof window !== "undefined" && window.location.hash !== `#${view}`) {
      window.history.replaceState(null, "", `#${view}`);
    }
  }

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const onHashChange = () => setActiveView(getInitialView());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    if (!supabase) {
      setSessionLoading(false);
      return undefined;
    }
    let mounted = true;
    supabase.auth.getSession()
      .then(({ data, error }) => {
        if (!mounted) return;
        if (error) setNotice({ type: "error", message: error.message });
        handleSession(data.session);
      })
      .catch((error) => {
        if (mounted) setNotice({ type: "error", message: error.message });
      })
      .finally(() => {
        if (mounted) setSessionLoading(false);
      });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => handleSession(nextSession));
    return () => {
      mounted = false;
      listener.subscription.unsubscribe();
    };
  }, []);

  async function refreshStorageStatus() {
    if (!canOperate) {
      setStorageState({ status: "idle", error: null });
      return;
    }
    setStorageState({ status: "loading", error: null });
    try {
      const nextStatus = await getStorageStatus();
      setStorageStatus(nextStatus);
      setStorageState({ status: "ready", error: null });
    } catch (error) {
      setStorageStatus(null);
      setStorageState({ status: "error", error: error.message });
      setNotice({ type: "warning", message: error.message });
    }
  }

  useEffect(() => {
    if (canOperate) refreshStorageStatus();
    else {
      setStorageStatus(null);
      setStorageState({ status: "idle", error: null });
    }
  }, [canOperate]);

  async function refreshCase(caseId) {
    const next = await listCaseRecord(caseId);
    setCaseRecord(next);
    if (!incidentId && next.incidents?.[0]?.id) setIncidentId(next.incidents[0].id);
  }

  async function handleCreateCase(event) {
    event.preventDefault();
    setBusy(true); setNotice(null);
    try {
      const created = await createCaseRecord({ title: caseTitle, description: caseDescription });
      setCaseRecord({ case: created.case, incidents: [], timeline: [], evidence: [] });
      setNotice({ type: "success", message: "Case created. The record is empty until you review and add incident information." });
      setCaseTitle(""); setCaseDescription("");
    } catch (error) { setNotice({ type: "error", message: error.message }); }
    finally { setBusy(false); }
  }

  async function handleIncident(event) {
    event.preventDefault();
    setBusy(true); setNotice(null);
    try {
      const created = await addIncident({ caseId: activeCaseId, title: incidentTitle, occurredAt: incidentDate, description: incidentDescription });
      setIncidentId(created.incident.id);
      await refreshCase(activeCaseId);
      setNotice({ type: "success", message: "Incident saved as a user-created record." });
      setIncidentTitle(""); setIncidentDescription(""); setIncidentDate("");
    } catch (error) { setNotice({ type: "error", message: error.message }); }
    finally { setBusy(false); }
  }

  async function handleTimeline(event) {
    event.preventDefault();
    setBusy(true); setNotice(null);
    try {
      await addTimelineEvent({ caseId: activeCaseId, incidentId: incidentId || null, label: timelineLabel, happenedAt: timelineDate, certainty: timelineCertainty });
      await refreshCase(activeCaseId);
      setNotice({ type: "success", message: "Timeline event saved with its certainty state." });
      setTimelineLabel(""); setTimelineDate("");
    } catch (error) { setNotice({ type: "error", message: error.message }); }
    finally { setBusy(false); }
  }

  async function handleEvidence(event) {
    event.preventDefault();
    if (!file) return setNotice({ type: "error", message: "Choose a file before uploading." });
    setBusy(true); setNotice(null);
    try {
      const uploaded = await uploadEvidence({ caseId: activeCaseId, incidentId, providerId: selectedProvider, file, externalProcessingConsent });
      await refreshCase(activeCaseId);
      setNotice({ type: uploaded.status === "uploaded" || uploaded.status === "already_exists" ? "success" : "warning", message: uploaded.message || `Evidence status: ${storageStatusCopy(uploaded.status).label}` });
      setFile(null); event.target.reset();
      setExternalProcessingConsent(false);
    } catch (error) { setNotice({ type: "error", message: error.message }); }
    finally { setBusy(false); }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-block">
          <p className="eyebrow">EVIDENCE → INCIDENTS → RECORD</p>
          <h1>Zenom</h1>
          <p className="tagline">When harassment becomes a pattern, Zenom turns the fragments into a record.</p>
        </div>
        <AuthPanel session={session} loading={sessionLoading} onSession={handleSession} onNotice={setNotice} />
      </header>
      <Navigation activeView={activeView} onNavigate={navigate} />
      <main>
        <StatusNotice notice={notice} />
        {setupHint ? <div className="notice info">{setupHint}</div> : null}
        {activeView === "home" ? <HomeView session={session} caseRecord={caseRecord} canOperate={canOperate} storageState={storageState} onNavigate={navigate} /> : null}
        {activeView === "safepath" ? <SafePathView onNavigate={navigate} /> : null}
        {activeView === "privacy" ? <PrivacyView session={session} /> : null}
        {activeView === "storage-admin" ? <StorageAdminView session={session} storageStatus={storageStatus} storageState={storageState} onRefresh={refreshStorageStatus} /> : null}
        {activeView === "case-storage" ? (
          <CaseStorageView
            canOperate={canOperate}
            storageStatus={storageStatus}
            storageState={storageState}
            selectedProvider={selectedProvider}
            setSelectedProvider={setSelectedProvider}
            onRefreshStorage={refreshStorageStatus}
            caseRecord={caseRecord}
            busy={busy}
            caseTitle={caseTitle}
            setCaseTitle={setCaseTitle}
            caseDescription={caseDescription}
            setCaseDescription={setCaseDescription}
            incidentTitle={incidentTitle}
            setIncidentTitle={setIncidentTitle}
            incidentDescription={incidentDescription}
            setIncidentDescription={setIncidentDescription}
            incidentDate={incidentDate}
            setIncidentDate={setIncidentDate}
            timelineLabel={timelineLabel}
            setTimelineLabel={setTimelineLabel}
            timelineDate={timelineDate}
            setTimelineDate={setTimelineDate}
            timelineCertainty={timelineCertainty}
            setTimelineCertainty={setTimelineCertainty}
            file={file}
            setFile={setFile}
            incidentId={incidentId}
            externalProcessingConsent={externalProcessingConsent}
            setExternalProcessingConsent={setExternalProcessingConsent}
            onCreateCase={handleCreateCase}
            onIncident={handleIncident}
            onTimeline={handleTimeline}
            onEvidence={handleEvidence}
          />
        ) : null}
      </main>
      <footer><span>Zenom assists. The user decides.</span><span>Case operations require configured Supabase Auth, PostgreSQL, private Storage, and authorized provider adapters.</span></footer>
    </div>
  );
}
