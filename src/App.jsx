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
  { id: "supabase_storage", label: "Private Supabase Storage" },
  { id: "google_drive_pro", label: "Google Drive · Pro account" },
  { id: "google_drive_plus", label: "Google Drive · Plus account" },
];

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
  return <div className={`notice ${notice.type || "info"}`} role="status">{notice.message}</div>;
}

function AuthPanel({ session, onSession, onNotice }) {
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
    await supabase?.auth.signOut();
    onSession(null);
  }

  if (session) {
    return (
      <div className="auth-state">
        <span className="signed-in">Signed in as {session.user?.email || "authorized user"}</span>
        <button className="button quiet" type="button" onClick={signOut}>Sign out</button>
      </div>
    );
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

function ProviderStatus({ storageStatus, selectedProvider, onProviderChange }) {
  const providers = storageStatus?.providers || PROVIDERS.map((provider) => ({
    ...provider,
    status: "not_configured",
    accountId: null,
    quota: "not reported",
  }));
  return (
    <Panel eyebrow="STORAGE ROUTING" title="Choose one destination">
      <p className="muted">Each destination is independent. Zenom does not merge quotas or silently fail over to another account.</p>
      <Field label="Active provider">
        <select value={selectedProvider} onChange={(event) => onProviderChange(event.target.value)}>
          {providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.label || provider.id}</option>)}
        </select>
      </Field>
      <div className="provider-list">
        {providers.map((provider) => (
          <div className="provider-row" key={provider.id}>
            <div>
              <strong>{provider.label || provider.id}</strong>
              <small>Account: {provider.accountId || "not configured"}</small>
            </div>
            <span className={`status-pill ${provider.status === "ready" ? "ready" : "pending"}`}>{provider.status}</span>
          </div>
        ))}
      </div>
      <p className="microcopy">Drive access requires explicit server-side OAuth authorization. A Google AI subscription alone is not treated as API access.</p>
    </Panel>
  );
}

function CaseRecord({ caseRecord }) {
  if (!caseRecord) return null;
  return (
    <Panel eyebrow="CASE RECORD" title={caseRecord.case?.title || "Untitled case"} className="record-panel">
      <p className="muted">Case ID: <code>{caseRecord.case?.id}</code></p>
      {caseRecord.incidents?.length ? <div className="record-block"><h3>Incidents</h3>{caseRecord.incidents.map((incident) => <div className="record-item" key={incident.id}><strong>{incident.title}</strong><span>{incident.occurred_at || "Time not confirmed"}</span><p>{incident.description}</p></div>)}</div> : null}
      {caseRecord.timeline?.length ? <div className="record-block"><h3>Timeline</h3>{caseRecord.timeline.map((event) => <div className="record-item" key={event.id}><strong>{event.label}</strong><span>{event.happened_at || "Date uncertain"} · {event.certainty}</span></div>)}</div> : null}
      {caseRecord.evidence?.length ? <div className="record-block"><h3>Evidence</h3>{caseRecord.evidence.map((item) => { const stored = item.evidence_storage_objects?.[0]; return <div className="record-item" key={item.evidence_id}><strong>{item.original_filename}</strong><span>{item.storage_status} · {stored?.storage_provider_id || "provider pending"}</span><p>SHA-256: <code>{item.sha256}</code></p><p>Account: {stored?.storage_account_id || "not recorded"} · Object: <code>{stored?.provider_object_ref || "not recorded"}</code></p></div>; })}</div> : null}
      {!caseRecord.incidents?.length && !caseRecord.timeline?.length && !caseRecord.evidence?.length ? <p className="empty">Your reviewed incident, timeline, and evidence records will appear here.</p> : null}
    </Panel>
  );
}

export default function App() {
  const [session, setSession] = useState(null);
  const [notice, setNotice] = useState(null);
  const [storageStatus, setStorageStatus] = useState(null);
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
  const setupHint = useMemo(() => !supabaseConfigured ? configurationMessage() : !session ? "Sign in before creating a case or uploading evidence. Protected operations are performed by Supabase and Edge Functions." : null, [session]);

  useEffect(() => {
    if (!supabase) return undefined;
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => setSession(nextSession));
    return () => listener.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!canOperate) return;
    getStorageStatus().then(setStorageStatus).catch((error) => setNotice({ type: "warning", message: error.message }));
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
      setNotice({ type: uploaded.status === "uploaded" || uploaded.status === "already_exists" ? "success" : "warning", message: uploaded.message || `Evidence status: ${uploaded.status}` });
      setFile(null); event.target.reset();
      setExternalProcessingConsent(false);
    } catch (error) { setNotice({ type: "error", message: error.message }); }
    finally { setBusy(false); }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div><p className="eyebrow">EVIDENCE → INCIDENTS → RECORD</p><h1>Zenom</h1><p className="tagline">When harassment becomes a pattern, Zenom turns the fragments into a record.</p></div>
        <AuthPanel session={session} onSession={setSession} onNotice={setNotice} />
      </header>
      <main>
        <div className="hero"><div><span className="kicker">CASE WORKSPACE</span><h2>Keep the original. Review every inference.</h2><p>Zenom helps organize incidents, timeline entries, and evidence while keeping the user in control. It does not determine guilt, submit complaints, or silently share files.</p></div><div className="trust-card"><strong>Privacy boundary</strong><span>Private storage only · no public evidence URLs · no provider fallback</span></div></div>
        <StatusNotice notice={notice} />
        {setupHint ? <div className="notice info">{setupHint}</div> : null}
        <div className="grid two-col">
          <Panel eyebrow="01 / CASE" title="Create a case">
            <form onSubmit={handleCreateCase}>
              <Field label="Case title"><input required disabled={!canOperate || hasCase} value={caseTitle} onChange={(event) => setCaseTitle(event.target.value)} placeholder="e.g. Repeated contact record" /></Field>
              <Field label="Context (optional)"><textarea disabled={!canOperate || hasCase} value={caseDescription} onChange={(event) => setCaseDescription(event.target.value)} rows="4" placeholder="Your words, not an automated conclusion." /></Field>
              <button className="button primary" disabled={!canOperate || hasCase || busy} type="submit">{busy ? "Saving…" : hasCase ? "Case created" : "Create case"}</button>
            </form>
          </Panel>
          <ProviderStatus storageStatus={storageStatus} selectedProvider={selectedProvider} onProviderChange={setSelectedProvider} />
        </div>
        <div className="grid three-col">
          <Panel eyebrow="02 / INCIDENT" title="Record an occurrence">
            <form onSubmit={handleIncident}>
              <Field label="Incident title"><input required disabled={!canOperate || !hasCase || busy} value={incidentTitle} onChange={(event) => setIncidentTitle(event.target.value)} placeholder="What happened?" /></Field>
              <Field label="Event date (optional)" hint="Leave blank if uncertain; import time is kept separately."><input disabled={!canOperate || !hasCase || busy} type="datetime-local" value={incidentDate} onChange={(event) => setIncidentDate(event.target.value)} /></Field>
              <Field label="Description"><textarea required disabled={!canOperate || !hasCase || busy} value={incidentDescription} onChange={(event) => setIncidentDescription(event.target.value)} rows="5" placeholder="Use the user's account. Keep machine suggestions separate." /></Field>
              <button className="button secondary" disabled={!canOperate || !hasCase || busy} type="submit">Save incident</button>
            </form>
          </Panel>
          <Panel eyebrow="03 / TIMELINE" title="Add a reviewed event">
            <form onSubmit={handleTimeline}>
              <Field label="Event label"><input required disabled={!canOperate || !hasCase || busy} value={timelineLabel} onChange={(event) => setTimelineLabel(event.target.value)} placeholder="Message received" /></Field>
              <Field label="Date (optional)"><input disabled={!canOperate || !hasCase || busy} type="datetime-local" value={timelineDate} onChange={(event) => setTimelineDate(event.target.value)} /></Field>
              <Field label="Certainty"><select disabled={!canOperate || !hasCase || busy} value={timelineCertainty} onChange={(event) => setTimelineCertainty(event.target.value)}><option value="user_reported">User reported</option><option value="metadata">Source metadata</option><option value="uncertain">Uncertain</option></select></Field>
              <button className="button secondary" disabled={!canOperate || !hasCase || busy} type="submit">Save timeline event</button>
            </form>
          </Panel>
          <Panel eyebrow="04 / EVIDENCE VAULT" title="Preserve an original">
            <form onSubmit={handleEvidence}>
              <Field label="File" hint="The original is hashed before provider upload; derived artifacts never overwrite it."><input required disabled={!canOperate || !hasCase || busy} type="file" onChange={(event) => setFile(event.target.files?.[0] || null)} /></Field>
              {selectedProvider !== "supabase_storage" ? <label className="consent-check"><input type="checkbox" disabled={!canOperate || !hasCase || busy} checked={externalProcessingConsent} onChange={(event) => setExternalProcessingConsent(event.target.checked)} /><span>I explicitly authorize sending this evidence to the selected external Google Drive account for this upload.</span></label> : null}
              <p className="microcopy">Selected destination: <strong>{PROVIDERS.find((item) => item.id === selectedProvider)?.label}</strong>. Upload does not silently copy to the other accounts.</p>
              <button className="button secondary" disabled={!canOperate || !hasCase || busy || (selectedProvider !== "supabase_storage" && !externalProcessingConsent)} type="submit">{busy ? "Verifying storage…" : "Preserve evidence"}</button>
            </form>
          </Panel>
        </div>
        <CaseRecord caseRecord={caseRecord} />
      </main>
      <footer><span>Zenom assists. The user decides.</span><span>Current build requires configured Supabase Auth, PostgreSQL, private Storage, and authorized provider adapters.</span></footer>
    </div>
  );
}
