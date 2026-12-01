import { useEffect, useMemo, useRef, useState } from "react";
import LandingPage from "./LandingPage.jsx";
import {
  acceptTrustedRequest,
  addIncident,
  addTimelineEvent,
  askLegalNavigator,
  askTrustedCircleSupport,
  createCaseRecord,
  declineTrustedRequest,
  deleteAccount,
  deleteEvidence,
  disconnectDrive,
  downloadEvidence,
  getStorageStatus,
  getSecurityStatus,
  inviteTrustedContact,
  isAppUnlockRequiredError,
  lockApp,
  triggerEmergency,
  loadWorkspace,
  reconcileEvidence,
  redeemEmergencyRecoveryCode,
  requestEmergencyRecovery,
  revokeTrustedContact,
  setLocationConsent,
  setTrustedDiscoveryPreferences,
  setupAppPin,
  startDriveAuthorization,
  updateEmergencyLocation,
  uploadEvidence,
  verifyAppPin,
} from "./lib/api.js";
import { clearAppUnlockToken, configurationMessage, supabase, supabaseConfigured } from "./lib/supabase.js";
import {
  AppLockScreen,
  EmergencyRecoveryScreen,
  IncomingTrustedRequestsPanel,
  ProfilePersonalInformation,
  SecurityErrorScreen,
  SecurityLoadingScreen,
  SecuritySetupGate,
  TrustedCircleView,
  TrustedInvitationAcceptView,
} from "./security.jsx";
import {
  describeEmergencyAlert,
  describeLocationOutcome,
  isFreshFix,
  LOCATION_FAILURE,
  locationFailureServerStatus,
  requestBrowserLocation,
} from "./lib/emergencyLocation.js";
import { EmergencyLocationPreview } from "./emergencyLocationViews.jsx";
import {
  InboxView,
  NotificationPreferencesPanel,
  NotificationUnreadSync,
  getInvitationTokenFromLocation,
} from "./notifications.jsx";

const PRIMARY_VIEWS = [
  { id: "dashboard", label: "Dashboard" },
  { id: "inbox", label: "Inbox" },
  { id: "evidence", label: "Evidence Vault" },
  { id: "timeline", label: "02 — Incident Timeline" },
  { id: "safepath", label: "CaseSaathi SafePath" },
  { id: "complaint", label: "Complaint Builder" },
];

const SECONDARY_VIEWS = [
  { id: "trusted-circle", label: "Trusted Circle" },
  { id: "privacy", label: "Privacy & Account" },
  { id: "storage-admin", label: "Storage Administration" },
];

// Set VITE_ZENOM_APK_URL to the verified public release asset URL when the
// APK has been published. Keeping this empty prevents the website from
// claiming a download exists before hosting is configured.
const APK_DOWNLOAD_URL = import.meta.env.VITE_ZENOM_APK_URL || "";

const STORAGE_STATUS_COPY = {
  uploaded: { label: "Available", tone: "ready" },
  already_exists: { label: "Available", tone: "ready" },
  pending_upload: { label: "Processing", tone: "pending" },
  upload_failed: { label: "Needs review", tone: "error" },
  reconciliation_required: { label: "Needs review", tone: "pending" },
  deletion_pending: { label: "Removing", tone: "pending" },
  deleted: { label: "Removed", tone: "muted" },
  deletion_failed: { label: "Needs review", tone: "error" },
};

const EMPTY_WORKSPACE = { cases: [], incidents: [], timeline: [], evidence: [] };

const ICON_PATHS = {
  grid: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
  folder: <><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H10l2 2h6.5A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5z" /><path d="M3 10h18" /></>,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7v5l3 2" /></>,
  shield: <><path d="M12 3 20 6v5c0 5-3.2 8.1-8 10-4.8-1.9-8-5-8-10V6z" /><path d="m8.7 12 2.1 2.1 4.5-4.7" /></>,
  file: <><path d="M6 3.5h7l5 5V20a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z" /><path d="M13 3.5V9h5M8 13h8M8 16.5h5" /></>,
  settings: <><path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z" /><path d="m19.4 15 .1.1a1.7 1.7 0 0 1-2.4 2.4l-.1-.1a1.7 1.7 0 0 0-2.9 1.2v.2a1.7 1.7 0 0 1-3.4 0v-.2a1.7 1.7 0 0 0-2.9-1.2l-.1.1a1.7 1.7 0 0 1-2.4-2.4l.1-.1a1.7 1.7 0 0 0-1.2-2.9H4a1.7 1.7 0 0 1 0-3.4h.2a1.7 1.7 0 0 0 1.2-2.9l-.1-.1a1.7 1.7 0 0 1 2.4-2.4l.1.1a1.7 1.7 0 0 0 2.9-1.2V4a1.7 1.7 0 0 1 3.4 0v.2a1.7 1.7 0 0 0 2.9 1.2l.1-.1a1.7 1.7 0 0 1 2.4 2.4l-.1.1a1.7 1.7 0 0 0 1.2 2.9h.2a1.7 1.7 0 0 1 0 3.4h-.2a1.7 1.7 0 0 0-1.2.9Z" /></>,
  upload: <><path d="M12 16V4" /><path d="m7 9 5-5 5 5" /><path d="M5 15v4a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-4" /></>,
  download: <><path d="M12 4v12" /><path d="m7 11 5 5 5-5" /><path d="M5 19h14" /></>,
  search: <><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 4.5 4.5" /></>,
  plus: <><path d="M12 5v14M5 12h14" /></>,
  arrow: <><path d="M5 12h13" /><path d="m13 6 6 6-6 6" /></>,
  check: <path d="m5 12 4 4L19 6" />,
  alert: <><path d="M12 4 21 20H3z" /><path d="M12 9v5M12 17h.01" /></>,
  lock: <><rect x="5" y="10" width="14" height="10" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>,
  user: <><circle cx="12" cy="8" r="3.5" /><path d="M5 20a7 7 0 0 1 14 0" /></>,
  logout: <><path d="M10 5H6a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h4" /><path d="M14 8l4 4-4 4M18 12H9" /></>,
  external: <><path d="M14 4h6v6M20 4l-9 9" /><path d="M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5" /></>,
  activity: <><path d="M3 12h4l2-7 4 14 2-7h6" /></>,
  eye: <><path d="M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6z" /><circle cx="12" cy="12" r="2.5" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>,
};

function Icon({ name, size = 18, strokeWidth = 1.8 }) {
  return <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICON_PATHS[name]}</svg>;
}

function getInitialView() {
  if (typeof window === "undefined") return "landing";
  const requested = window.location.hash.replace(/^#/, "");
  const query = new URLSearchParams(window.location.search);
  if (!requested && !query.has("code") && !query.has("error") && !query.has("error_description")) return "landing";
  return [...PRIMARY_VIEWS, ...SECONDARY_VIEWS].some((view) => view.id === requested) ? requested : "dashboard";
}

function getInvitationToken() {
  return getInvitationTokenFromLocation();
}

function formatDate(value, fallback = "Date not confirmed") {
  if (!value) return fallback;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

function formatBytes(value) {
  const size = Number(value);
  if (!Number.isFinite(size)) return "Size unavailable";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function statusCopy(status) {
  return STORAGE_STATUS_COPY[status] || { label: "Storage status unavailable", tone: "pending" };
}

function activityItems(workspace) {
  return [
    ...(workspace.incidents || []).map((item) => ({ id: `incident-${item.id}`, kind: "Incident", label: item.title, at: item.created_at || item.occurred_at, detail: item.occurrence_certainty || "user_reported" })),
    ...(workspace.timeline || []).map((item) => ({ id: `timeline-${item.id}`, kind: "Timeline", label: item.label, at: item.happened_at || item.created_at, detail: item.certainty || "uncertain" })),
    ...(workspace.evidence || []).map((item) => ({ id: `evidence-${item.evidence_id}`, kind: "Evidence", label: item.original_filename, at: item.imported_at || item.created_at, detail: statusCopy(item.storage_status).label })),
  ].sort((left, right) => new Date(right.at || 0).getTime() - new Date(left.at || 0).getTime()).slice(0, 6);
}

function Panel({ eyebrow, title, children, className = "", id }) {
  return (
    <section id={id} className={`panel ${className}`}>
      {eyebrow ? <p className="eyebrow panel-eyebrow">{eyebrow}</p> : null}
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
  return <div className={`notice ${notice.type || "info"}`} role={notice.type === "error" ? "alert" : "status"}>{notice.message}</div>;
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
      : { type: "success", message: "Check your email for the CaseSaathi sign-in link. No password is collected here." });
  }

  async function signOut() {
    const { error } = await supabase?.auth.signOut() || {};
    if (error) {
      onNotice({ type: "error", message: error.message });
      return;
    }
    onSession(null);
  }

  if (loading) return <div className="auth-loading" role="status">Checking session…</div>;
  if (session) {
    const email = session.user?.email || "authorized user";
    const initials = email.split(/[.@\s]/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "U";
    return (
      <div className="auth-state">
        <div className="user-menu">
          <span className="user-avatar" aria-hidden="true">{initials}</span>
          <span className="user-copy"><strong>{email}</strong><small>Authenticated workspace</small></span>
        </div>
        <button className="icon-button" title="Sign out" aria-label="Sign out" type="button" onClick={signOut}><Icon name="logout" size={17} /></button>
      </div>
    );
  }
  if (!supabaseConfigured) return <div className="auth-unavailable"><span className="status-dot muted-dot" />Supabase not configured</div>;
  return (
    <form className="auth-form" onSubmit={signIn}>
      <input aria-label="Email for a magic link" required type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Email for a magic link" />
      <button className="button primary" disabled={busy} type="submit">{busy ? "Sending…" : "Sign in"}</button>
    </form>
  );
}

function Navigation({ activeView, onNavigate, onEmergency, isAdmin, workspace, unreadCount = 0 }) {
  const evidenceCount = workspace?.evidence?.filter((item) => item.storage_status !== "deleted").length || 0;
  const iconFor = (view) => view.id === "dashboard" ? "grid" : view.id === "inbox" ? "activity" : view.id === "evidence" ? "folder" : view.id === "timeline" ? "clock" : view.id === "safepath" ? "shield" : view.id === "trusted-circle" ? "user" : "file";
  const mobileLabel = (view) => view.id === "timeline" ? "Timeline" : view.id === "safepath" ? "SafePath" : view.id === "complaint" ? "Complaint" : view.label;
  return (
    <>
      <aside className="sidebar" aria-label="Main navigation">
        <button className="brand" type="button" onClick={() => onNavigate("dashboard")} aria-label="CaseSaathi dashboard">
          <span className="brand-mark" aria-hidden="true"><span /><span /><span /></span>
          <span className="brand-name">CaseSaathi</span>
        </button>
        <div className="workspace-label">PRIVATE WORKSPACE</div>
        <nav className="primary-nav" aria-label="Primary navigation">
           {PRIMARY_VIEWS.map((view) => (
             <button className={`nav-link ${activeView === view.id ? "active" : ""}`} key={view.id} type="button" aria-current={activeView === view.id ? "page" : undefined} onClick={() => onNavigate(view.id)}><span className="nav-icon"><Icon name={iconFor(view)} size={18} /></span><span>{view.label}</span>{view.id === "evidence" && evidenceCount ? <span className="nav-count">{evidenceCount}</span> : null}{view.id === "inbox" && unreadCount ? <span className="nav-count">{unreadCount}</span> : null}</button>
          ))}
        </nav>
         <div className="sidebar-bottom">
           <div className="privacy-note"><span className="privacy-dot" /><span><strong>Private by default</strong><small>{supabaseConfigured ? "Protected workspace" : "Configuration required"}</small></span></div>
           <button className="nav-link emergency-nav-link" type="button" onClick={onEmergency}><span className="nav-icon"><Icon name="alert" size={18} /></span><span>Emergency Button</span></button>
            <button className={`nav-link settings-link ${activeView === "privacy" || activeView === "trusted-circle" ? "active" : ""}`} type="button" onClick={() => onNavigate("privacy")}><span className="nav-icon"><Icon name="settings" size={18} /></span><span>Settings &amp; security</span></button>
          {isAdmin ? <button className={`nav-link admin-shortcut ${activeView === "storage-admin" ? "active" : ""}`} type="button" onClick={() => onNavigate("storage-admin")}><span className="nav-icon"><Icon name="shield" size={18} /></span><span>Admin preview</span><span className="tiny-demo">ADMIN</span></button> : null}
        </div>
      </aside>
       <div className="mobile-topbar"><button className="brand" type="button" onClick={() => onNavigate("dashboard")} aria-label="CaseSaathi dashboard"><span className="brand-mark" aria-hidden="true"><span /><span /><span /></span><span className="brand-name">CaseSaathi</span></button><div><button className="icon-button emergency-icon-button" type="button" aria-label="Emergency Button" title="Emergency Button" onClick={onEmergency}><Icon name="alert" size={17} /></button><button className="icon-button" type="button" aria-label="Open settings" title="Open settings" onClick={() => onNavigate("privacy")}><Icon name="settings" size={17} /></button></div></div>
      <nav className="mobile-nav" aria-label="Mobile navigation">
        {PRIMARY_VIEWS.map((view) => <button className={activeView === view.id ? "active" : ""} type="button" key={view.id} onClick={() => onNavigate(view.id)}><span><Icon name={iconFor(view)} size={17} /></span><small>{mobileLabel(view)}</small></button>)}
      </nav>
    </>
  );
}

function EmergencyConfirmation({ busy, trustedContactCount = 0, locationPreview, onCancel, onConfirm }) {
  return <div className="modal-backdrop"><section className="modal emergency-confirmation" role="dialog" aria-modal="true" aria-labelledby="emergency-confirmation-title"><div className="modal-head"><div><p className="eyebrow">SAFETY ACTION</p><h2 id="emergency-confirmation-title">Trigger an emergency event?</h2></div><button className="icon-button" type="button" aria-label="Cancel" onClick={onCancel} disabled={busy}>×</button></div><p>{trustedContactCount > 0 ? `This will create one server-recorded emergency event, attempt one location snapshot under your existing consent and device permission, notify ${trustedContactCount} linked Trusted Circle contact${trustedContactCount === 1 ? "" : "s"} inside CaseSaathi, and lock this app.` : "This will create one server-recorded emergency event, attempt one location snapshot under your existing consent and device permission, and lock this app. Because no linked Trusted Circle contacts are configured, no recipient will be notified."}</p><p><strong>Location is not continuously tracked.</strong> If no fresh fix is available, CaseSaathi records the location as unavailable or uses only a timestamped snapshot still within the short freshness window.</p><EmergencyLocationPreview preview={locationPreview} /><div className="modal-actions"><button className="button secondary" type="button" onClick={onCancel} disabled={busy}>Cancel</button><button className="button danger" type="button" onClick={onConfirm} disabled={busy}>{busy ? "Activating…" : "Confirm Emergency"}</button></div></section></div>;
}

function RecipientInboxView({ session, security, busy, onSession, onAcceptRequest, onDeclineRequest }) {
  const accountKey = `${session?.user?.id || ""}:${session?.access_token || ""}`;
  return <div className="lock-screen"><div className="neutral-page recipient-inbox-page"><div className="recipient-inbox-header"><div className="brand" aria-label="CaseSaathi"><span className="brand-mark" aria-hidden="true"><span /><span /><span /></span><span className="brand-name">CaseSaathi</span></div><AuthPanel session={session} loading={false} onSession={onSession} onNotice={() => undefined} /></div><IncomingTrustedRequestsPanel requests={security?.incomingRequests || []} busy={busy} onAccept={onAcceptRequest} onDecline={onDeclineRequest} /><NotificationUnreadSync canOperate accountKey={accountKey} onUnreadCountChange={() => undefined} /><InboxView canOperate accountKey={accountKey} /><p className="microcopy">This recipient view contains only event-specific Trusted Circle notifications. It does not grant access to the owner's workspace.</p></div></div>;
}

function CaseContextBar({ cases, selectedCaseId, onSelectCase, selectedCase, onNavigate }) {
  return (
    <div className="case-context-bar">
      <div className="case-context-copy">
        <span className="eyebrow">ACTIVE CASE</span>
        <strong>{selectedCase?.title || "No case selected"}</strong>
        <small>{selectedCase ? "All edits and uploads are tied to this authenticated case record." : "Create a case from Dashboard to begin."}</small>
      </div>
      <div className="case-context-actions">
        <label className="compact-field">
          <span>Case</span>
          <select value={selectedCaseId || ""} onChange={(event) => onSelectCase(event.target.value)} disabled={!cases.length}>
            {!cases.length ? <option value="">No cases yet</option> : null}
            {cases.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
        </label>
        {!selectedCase ? <button className="button primary" type="button" onClick={() => onNavigate("dashboard")}>Create a case</button> : null}
      </div>
    </div>
  );
}

function IncidentEntryForm({ canOperate, caseId, onCreateIncident, busy, compact = false }) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [occurredAt, setOccurredAt] = useState("");

  async function submit(event) {
    event.preventDefault();
    if (!caseId) return;
    const saved = await onCreateIncident({ caseId, title, description, occurredAt });
    if (saved !== false) {
      setTitle("");
      setDescription("");
      setOccurredAt("");
    }
  }

  return (
    <form className={compact ? "compact-entry-form" : ""} onSubmit={submit}>
      <Field label="Incident title">
        <input required disabled={!canOperate || busy} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="What happened?" />
      </Field>
      <Field label="Event date (optional)">
        <input disabled={!canOperate || busy} type="datetime-local" value={occurredAt} onChange={(event) => setOccurredAt(event.target.value)} />
      </Field>
      <Field label="Description">
        <textarea required disabled={!canOperate || busy} value={description} onChange={(event) => setDescription(event.target.value)} rows={compact ? 2 : 3} placeholder="Use the user's account." />
      </Field>
      <button className="button secondary" disabled={!canOperate || busy} type="submit">{busy ? "Saving…" : "Save incident"}</button>
    </form>
  );
}

function TimelineEntryForm({ canOperate, caseId, incidents, onCreateTimeline, busy, compact = false, showIncidentAssociation = true }) {
  const [label, setLabel] = useState("");
  const [happenedAt, setHappenedAt] = useState("");
  const [certainty, setCertainty] = useState("user_reported");
  const [incidentId, setIncidentId] = useState("");

  async function submit(event) {
    event.preventDefault();
    if (!caseId) return;
    const saved = await onCreateTimeline({ caseId, incidentId: incidentId || null, label, happenedAt, certainty });
    if (saved !== false) {
      setLabel("");
      setHappenedAt("");
      setIncidentId("");
    }
  }

  return (
    <form className={compact ? "compact-entry-form" : ""} onSubmit={submit}>
      <Field label="Event label">
        <input required disabled={!canOperate || busy} value={label} onChange={(event) => setLabel(event.target.value)} placeholder="Message received" />
      </Field>
      <Field label="Date (optional)">
        <input disabled={!canOperate || busy} type="datetime-local" value={happenedAt} onChange={(event) => setHappenedAt(event.target.value)} />
      </Field>
      <Field label="Certainty">
        <select disabled={!canOperate || busy} value={certainty} onChange={(event) => setCertainty(event.target.value)}>
          <option value="user_reported">User reported</option>
          <option value="metadata">Source metadata</option>
          <option value="uncertain">Uncertain</option>
        </select>
      </Field>
      {showIncidentAssociation ? <Field label="Associated incident (optional)">
        <select disabled={!canOperate || busy} value={incidentId} onChange={(event) => setIncidentId(event.target.value)}>
          <option value="">Unassociated entry</option>
          {incidents.map((incident) => <option key={incident.id} value={incident.id}>{incident.title}</option>)}
        </select>
      </Field> : null}
      <button className="button secondary" disabled={!canOperate || busy} type="submit">{busy ? "Saving…" : "Save timeline event"}</button>
    </form>
  );
}

function Metric({ label, value, detail }) {
  const icon = label.includes("case") ? "file" : label.includes("Evidence") ? "folder" : "clock";
  return <div className="metric"><span className="metric-icon"><Icon name={icon} size={17} /></span><div><span>{label}</span><strong>{String(value).padStart(2, "0")}</strong>{detail ? <small>{detail}</small> : null}</div></div>;
}

function DashboardView({ canOperate, workspace, selectedCase, selectedCaseId, onSelectCase, onCreateCase, onNavigate }) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [showCreateCase, setShowCreateCase] = useState(false);

  async function submitCase(event) {
    event.preventDefault();
    setBusy(true);
    await onCreateCase({ title, description });
    setTitle("");
    setDescription("");
    setBusy(false);
    setShowCreateCase(false);
  }

  const pending = workspace.evidence.filter((item) => !["uploaded", "already_exists", "deleted"].includes(item.storage_status)).length;
  const recentActivity = activityItems(workspace);
  const recentCases = [...workspace.cases].sort((left, right) => new Date(right.updated_at || right.created_at || 0).getTime() - new Date(left.updated_at || left.created_at || 0).getTime()).slice(0, 5);
  return (
    <>
      <section className="page-heading dashboard-heading">
        <div>
          <p className="eyebrow">YOUR PRIVATE WORKSPACE</p>
          <h1>A little more clarity, one step at a time.</h1>
          <p className="lede">Keep your records organized at your own pace. Nothing here requires you to take the next step before you are ready.</p>
        </div>
        <div className="heading-actions"><button className="button secondary" type="button" onClick={() => setShowCreateCase(true)}><Icon name="plus" size={16} />New case</button><button className="button" type="button" onClick={() => onNavigate("evidence")}><Icon name="upload" size={16} />Add evidence</button></div>
      </section>
      <section className="panel welcome-panel"><div className="welcome-copy"><p className="eyebrow">A PLACE TO BEGIN</p><h2>{selectedCase ? "Your records, brought into focus." : "Nothing to organize just yet."}</h2><p>{selectedCase ? "Collect what happened, keep original records together, and decide what—if anything—you want to do next. You remain in control of every step." : "You can begin with one case label, keep an original record, or explore how CaseSaathi works. There is no need to fill every section now."}</p><button className="button" type="button" onClick={() => selectedCase ? onNavigate("evidence") : setShowCreateCase(true)}>{selectedCase ? "Continue your case" : "Create your first case"}<Icon name="arrow" size={16} /></button></div><div className="welcome-art" aria-hidden="true"><div className="orbit" /><div className="orbit-dot" /><div className="orbit-leaf" /></div></section>
      <div className="stat-strip"><div className="stat-item"><div className="stat-icon"><Icon name="file" size={18} /></div><div><div className="stat-number">{String(workspace.cases.length).padStart(2, "0")}</div><div className="stat-label">Private case records</div></div></div><div className="stat-item"><div className="stat-icon"><Icon name="folder" size={18} /></div><div><div className="stat-number">{String(workspace.evidence.filter((item) => item.storage_status !== "deleted").length).padStart(2, "0")}</div><div className="stat-label">Evidence items</div></div></div><div className="stat-item"><div className="stat-icon"><Icon name="clock" size={18} /></div><div><div className="stat-number">{String(workspace.timeline.length).padStart(2, "0")}</div><div className="stat-label">Timeline entries</div></div></div></div>
      <div className="grid two"><section className="panel pad"><div className="panel-header"><div><h2>Recent cases</h2><div className="panel-subtitle">Neutral labels keep sensitive details out of view.</div></div><button className="text-link" type="button" onClick={() => setShowCreateCase(true)}>Create case <Icon name="arrow" size={12} /></button></div>{!recentCases.length ? <EmptyState>No cases yet. Create a private case when you are ready.</EmptyState> : <div className="case-list">{recentCases.map((item) => <div className="case-row" key={item.id}><div className="case-main"><div className="case-glyph"><Icon name="file" size={18} /></div><div><div className="case-name sensitive">{item.title}</div><div className="case-meta">{item.case_code || item.id.slice(0, 8)} · {workspace.incidents.filter((incident) => incident.case_id === item.id).length} incidents · {workspace.evidence.filter((evidence) => evidence.case_id === item.id && evidence.storage_status !== "deleted").length} items</div></div></div><div className="case-status"><span className="status green">{item.id === selectedCase?.id ? "In progress" : "Review"}</span><button className="icon-button" type="button" title="Open case" aria-label={`Open ${item.title}`} onClick={() => onSelectCase(item.id)}><Icon name="arrow" size={14} /></button></div></div>)}</div>}</section>
        <section className="panel pad"><div className="panel-header"><div><h2>Recent activity</h2><div className="panel-subtitle">A simple history of recent changes.</div></div><button className="text-link" type="button" onClick={() => onNavigate("timeline")}>View timeline</button></div>{!recentActivity.length ? <EmptyState>Activity will appear here after you add an incident, event, or original.</EmptyState> : <div className="activity-list">{recentActivity.slice(0, 3).map((item) => <div className="activity-item" key={item.id}><div className="activity-rail"><span className="activity-dot" /></div><div><div className="activity-title">{item.label}</div><div className="activity-meta">{formatDate(item.at, "Recently")} · {item.detail}</div></div></div>)}</div>}</section></div>
      <div className="content-section"><div className="section-head"><div><h2>What would help right now?</h2><p>Choose one small next step. You can return whenever you need.</p></div></div><div className="grid three"><button className="quick-action" type="button" onClick={() => onNavigate("evidence")}><span className="quick-icon"><Icon name="upload" size={17} /></span><span><strong>Add a record</strong><small>Keep an original file with your case</small></span><Icon name="arrow" size={15} /></button><button className="quick-action" type="button" onClick={() => onNavigate("timeline")}><span className="quick-icon"><Icon name="clock" size={17} /></span><span><strong>Review the timeline</strong><small>See events in chronological order</small></span><Icon name="arrow" size={15} /></button><button className="quick-action" type="button" onClick={() => onNavigate("safepath")}><span className="quick-icon"><Icon name="shield" size={17} /></span><span><strong>Explore SafePath</strong><small>Find general, source-led information</small></span><Icon name="arrow" size={15} /></button></div></div>
      {pending ? <div className="notice warning" style={{ marginTop: 21 }}><Icon name="alert" size={15} /><span><strong>Review needed.</strong> {pending} evidence record{pending === 1 ? "" : "s"} still need{pending === 1 ? "s" : ""} review before they are available to rely on.</span></div> : null}
      {showCreateCase ? <div className="modal-backdrop"><section className="modal" role="dialog" aria-modal="true" aria-labelledby="create-case-title"><div className="modal-head"><div><h2 id="create-case-title">Create a case</h2><p>Use a neutral label if someone else might see your screen. You can add context later.</p></div><button className="icon-button" type="button" aria-label="Close" onClick={() => setShowCreateCase(false)}>×</button></div><form onSubmit={submitCase}><Field label="Case title" hint="Use a neutral title that helps you recognize the record later."><input required disabled={!canOperate || busy} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="e.g. Repeated contact record" /></Field><Field label="Context (optional)"><textarea disabled={!canOperate || busy} value={description} onChange={(event) => setDescription(event.target.value)} rows="3" placeholder="Your words, not an automated conclusion." /></Field><div className="modal-actions"><button className="button secondary" type="button" onClick={() => setShowCreateCase(false)}>Cancel</button><button className="button" disabled={!canOperate || busy} type="submit">{busy ? "Saving…" : "Create case"} <Icon name="arrow" size={15} /></button></div></form></section></div> : null}
      {!canOperate ? <div className="notice info">Sign in to load or change your protected case records. The product boundaries remain visible while signed out.</div> : null}
    </>
  );
}

function EvidenceVaultView({ canOperate, workspace, selectedCaseId, selectedCase, onSelectCase, onNavigate, onCreateIncident, onCreateTimeline, onUpload, onDownload, onDelete, onReconcile, busy }) {
  const [vaultCaseId, setVaultCaseId] = useState(selectedCaseId || "all");
  const [incidentId, setIncidentId] = useState("");
  const [file, setFile] = useState(null);
  const [uploadFeedback, setUploadFeedback] = useState(null);

  useEffect(() => {
    if (selectedCaseId && vaultCaseId !== "all") setVaultCaseId(selectedCaseId);
    if (!selectedCaseId) setVaultCaseId("all");
  }, [selectedCaseId]);

  const caseIdForUpload = selectedCaseId;
  const visibleEvidence = workspace.evidence.filter((item) => vaultCaseId === "all" || item.case_id === vaultCaseId);
  const caseIncidents = workspace.incidents.filter((item) => item.case_id === caseIdForUpload);

  async function submit(event) {
    event.preventDefault();
    if (!file || !caseIdForUpload) {
      setUploadFeedback({ type: "error", message: "Choose an original file and a case before preserving it." });
      return;
    }
    const form = event.currentTarget;
    setUploadFeedback({ type: "info", message: "Checking the original before the protected upload operation…" });
    const uploaded = await onUpload({ caseId: caseIdForUpload, incidentId, file });
    if (!uploaded) {
      setUploadFeedback({ type: "error", message: "The original could not be preserved. Review the storage status and try again." });
      return;
    }
    setUploadFeedback({ type: "success", message: "Original preserved and verified." });
    setFile(null);
    setIncidentId("");
    form.reset();
  }

  return (
    <>
      <section className="page-heading"><div><p className="eyebrow">02 / EVIDENCE</p><h1>Evidence Vault</h1><p className="lede">A private, structured place for original records. Keep the source file, then connect it to the event it may help document.</p></div><div className="heading-actions"><button className="button secondary" type="button" onClick={() => onNavigate("dashboard")}><Icon name="plus" size={16} />New case</button><button className="button" type="button" onClick={() => document.getElementById("evidence-upload")?.scrollIntoView({ behavior: "smooth", block: "center" })}><Icon name="upload" size={16} />Add evidence</button></div></section>
      <div className="toolbar"><span className="eyebrow toolbar-label">CURRENT CASE</span><select className="control" value={vaultCaseId} onChange={(event) => setVaultCaseId(event.target.value)} aria-label="Select case"><option value="all">All cases</option>{workspace.cases.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select><span className="panel-subtitle toolbar-summary">{visibleEvidence.length} records shown</span></div>
        <section className="panel pad evidence-entry-panel" id="evidence-record-entry">
         <div className="panel-header">
           <div>
            <p className="eyebrow">ADD INFORMATION</p>
             <h2>Keep the record clear</h2>
             <div className="panel-subtitle">Add a reviewed record or a source-labelled timeline entry without leaving the Evidence Vault.</div>
           </div>
         </div>
         <div className="evidence-entry-grid">
           <form id="evidence-upload" className="entry-panel preserve-entry-panel" onSubmit={submit}>
             <h3>Preserve original evidence</h3>
             <p>Keep the source file intact and connect it to an incident when you are ready.</p>
             {!caseIdForUpload ? <p className="microcopy">Create or select a case before preserving an original.</p> : <>
               <Field label="Original file" hint="Original bytes are checked before the protected upload operation. Derived artifacts never overwrite the source.">
                 <input required disabled={!canOperate || busy} type="file" onChange={(event) => { setFile(event.target.files?.[0] || null); setUploadFeedback(null); }} />
               </Field>
               <Field label="Incident association (optional)">
                 <select disabled={!canOperate || busy} value={incidentId} onChange={(event) => setIncidentId(event.target.value)}>
                   <option value="">Keep unassociated for now</option>
                   {caseIncidents.map((incident) => <option key={incident.id} value={incident.id}>{incident.title}</option>)}
                 </select>
               </Field>
               <button className="button" disabled={!canOperate || busy || !file} type="submit">{busy ? "Verifying storage…" : "Preserve original"} <Icon name="arrow" size={15} /></button>
               {uploadFeedback ? <div className={`notice ${uploadFeedback.type} entry-feedback`} role={uploadFeedback.type === "error" ? "alert" : "status"}>{uploadFeedback.message}</div> : <p className="entry-feedback neutral-feedback" role="status">Storage and integrity status will appear here after preservation.</p>}
             </>}
           </form>
           <section className="entry-panel">
             <h3>Add a reviewed record</h3>
             <p>Record an incident in the user's own words.</p>
             {caseIdForUpload ? <IncidentEntryForm canOperate={canOperate} caseId={caseIdForUpload} onCreateIncident={onCreateIncident} busy={busy} compact /> : <p className="microcopy">Create or select a case before adding a record.</p>}
           </section>
           <section className="entry-panel">
             <h3>OR TIMELINE ENTRY</h3>
             <p>Keep the date, certainty, and source label explicit.</p>
             {caseIdForUpload ? <TimelineEntryForm canOperate={canOperate} caseId={caseIdForUpload} incidents={caseIncidents} onCreateTimeline={onCreateTimeline} busy={busy} compact showIncidentAssociation={false} /> : <p className="microcopy">Create or select a case before adding a timeline entry.</p>}
           </section>
         </div>
       </section>
      <section className="panel pad">
        <div className="panel-header">
          <div>
            <h2>Case evidence</h2>
            <div className="panel-subtitle">{selectedCase ? <span className="sensitive">{selectedCase.title}</span> : "No case selected"} · {visibleEvidence.length} records shown</div>
          </div>
          <span className="status neutral">Authenticated records</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>FILE</th><th>ASSOCIATED CASE</th><th>IMPORTED</th><th>STATE</th><th aria-label="Actions" /></tr></thead>
            <tbody>
              {!visibleEvidence.length ? <tr><td colSpan="5"><EmptyState><div className="empty-icon"><Icon name="folder" size={20} /></div><h3>No evidence in this view</h3><p>Add an original file to begin building your record.</p></EmptyState></td></tr> : visibleEvidence.map((item) => {
                const copy = statusCopy(item.storage_status);
                const canRetrieve = ["uploaded", "already_exists"].includes(item.storage_status);
                const canReconcile = ["reconciliation_required", "upload_failed", "deletion_failed"].includes(item.storage_status);
                return <tr key={item.evidence_id}><td><div className="file-cell"><span className="file-type">{(item.original_filename.split(".").pop() || "FILE").slice(0, 4).toUpperCase()}</span><span><span className="file-name sensitive">{item.original_filename}</span><span className="file-sub">{formatBytes(item.size_bytes)} · {item.sha256 ? "SHA-256 recorded" : "Integrity pending"}</span></span></div></td><td><span className="sensitive">{workspace.cases.find((caseItem) => caseItem.id === item.case_id)?.title || "Unassigned case"}</span></td><td>{formatDate(item.imported_at || item.created_at)}</td><td><span className={`status ${copy.tone === "ready" ? "green" : copy.tone === "error" ? "red" : copy.tone === "muted" ? "neutral" : "amber"}`}>{copy.label}</span></td><td><div className="table-actions">{canRetrieve ? <button className="text-link" disabled={busy} type="button" onClick={() => onDownload(item)}>Retrieve</button> : null}{canReconcile ? <button className="text-link" disabled={busy} type="button" onClick={() => onReconcile(item)}>Reconcile</button> : null}{item.storage_status !== "deleted" ? <button className="text-link danger-link" disabled={busy} type="button" onClick={() => onDelete(item)}>Delete</button> : null}</div></td></tr>;
              })}
            </tbody>
          </table>
        </div>
      </section>
      <div className="grid two vault-support-grid"><section className="panel pad"><div className="panel-header"><div><h2>Evidence checklist</h2><div className="panel-subtitle">A helpful review—not a measure of credibility.</div></div></div><div className="activity-list"><div className="activity-item"><div className="activity-rail"><span className="activity-dot" /></div><div><div className="activity-title">Original filename retained</div><div className="activity-meta">Displayed for imported records.</div></div></div><div className="activity-item"><div className="activity-rail"><span className="activity-dot" /></div><div><div className="activity-title">Incident link can be added</div><div className="activity-meta">Associations need your review.</div></div></div><div className="activity-item"><div className="activity-rail"><span className="activity-dot" /></div><div><div className="activity-title">Integrity verification</div><div className="activity-meta">A confirmed record can be reviewed before it is relied on.</div></div></div></div></section></div>
    </>
  );
}

function TimelineView({ workspace, selectedCaseId, selectedCase, onSelectCase, onNavigate }) {
  const [search, setSearch] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");

  const incidents = workspace.incidents.filter((item) => item.case_id === selectedCaseId);
  const events = workspace.timeline.filter((item) => item.case_id === selectedCaseId);
  const caseEvidence = workspace.evidence.filter((item) => item.case_id === selectedCaseId && item.storage_status !== "deleted");
  const normalizedSearch = search.trim().toLowerCase();
  const inDateRange = (value) => {
    if (!value) return !fromDate && !toDate;
    const day = value.slice(0, 10);
    return (!fromDate || day >= fromDate) && (!toDate || day <= toDate);
  };
  const timelineItems = [
    ...incidents.map((item) => ({ kind: "incident", id: item.id, label: item.title, detail: item.description, at: item.occurred_at || item.created_at, certainty: item.occurrence_certainty || "uncertain", associated: true })),
    ...events.map((item) => ({ kind: "timeline", id: item.id, label: item.label, detail: `Provenance: ${item.provenance?.enteredBy || item.provenance?.source || "recorded by user"}`, at: item.happened_at || item.created_at, certainty: item.certainty, associated: Boolean(item.incident_id) })),
    ...caseEvidence.map((item) => ({ kind: "evidence", id: item.evidence_id, label: `Evidence imported: ${item.original_filename}`, detail: item.incident_id ? "Original associated with an incident." : "Unassociated original. Import time is recorded separately from any event date.", at: item.event_time || item.imported_at || item.created_at, certainty: "metadata", associated: Boolean(item.incident_id) })),
  ].sort((left, right) => new Date(left.at || 0).getTime() - new Date(right.at || 0).getTime());
  const matchingTimeline = timelineItems.filter((item) => `${item.label} ${item.detail} ${item.certainty}`.toLowerCase().includes(normalizedSearch) && inDateRange(item.at));

  return (
    <>
      <section className="page-heading"><div><p className="eyebrow">03 / CHRONOLOGY</p><h1>02 — Incident Timeline</h1><p className="lede">A chronology of what has been recorded—not a conclusion about who is responsible. Source times and user recollections are kept distinct.</p></div><div className="heading-actions"><button className="button secondary" type="button" onClick={() => onNavigate("evidence")}><Icon name="plus" size={16} />Add note in Evidence Vault</button></div></section>
      <CaseContextBar cases={workspace.cases} selectedCaseId={selectedCaseId} onSelectCase={onSelectCase} selectedCase={selectedCase} onNavigate={onNavigate} />
      {!selectedCaseId ? <Panel eyebrow="NO CASE" title="Create or select a case"><EmptyState>Timeline entries need an authenticated case record.</EmptyState></Panel> : null}
      {selectedCaseId ? <>
         <div className="toolbar"><div className="search-control"><Icon name="search" size={16} /><input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search events or evidence…" aria-label="Search events or evidence" /></div><select className="control" value={selectedCaseId || ""} onChange={(event) => onSelectCase(event.target.value)} aria-label="Filter by case">{workspace.cases.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select><input className="control" type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} aria-label="From date" /><input className="control" type="date" value={toDate} onChange={(event) => setToDate(event.target.value)} aria-label="To date" /><button className="button secondary" type="button" onClick={() => { setSearch(""); setFromDate(""); setToDate(""); }}>Clear filters</button></div>
         <div className="timeline-layout">
           <section className="panel timeline-panel">
             <div className="panel-header"><div><h2>Recorded events</h2><div className="panel-subtitle">{matchingTimeline.length} entries · source-labelled</div></div><span className="status neutral">Source-labelled</span></div>
             {!matchingTimeline.length ? <EmptyState><div className="empty-icon"><Icon name="search" size={20} /></div><h3>No matching entries</h3><p>Try a different search term or clear the current filters.</p><button className="button secondary" type="button" onClick={() => { setSearch(""); setFromDate(""); setToDate(""); }}>Clear filters</button></EmptyState> : <div className="timeline-records">{matchingTimeline.map((item) => <article className="timeline-event" key={`${item.kind}-${item.id}`}><div className="timeline-mark"><span /></div><div className="timeline-card"><div className="timeline-date">{formatDate(item.at, "Date uncertain")}</div><div className="timeline-title-row"><div className="timeline-title">{item.label}</div><time className="timeline-time">{item.kind} · {item.certainty}</time></div><p className="timeline-desc">{item.detail}</p><div className="chip-row"><span className="mini-chip"><Icon name="file" size={12} />{item.kind}</span><span className="status neutral">{item.associated ? "Associated record" : "Unconfirmed association"}</span></div></div></article>)}</div>}
           </section>
           <aside className="timeline-sidebar">
             <section className="panel side-panel">
               <h2>Reading the record</h2>
               <p className="panel-subtitle">Keep these distinctions in mind.</p>
               <div className="filter-block"><div className="filter-label">Record status</div><div className="filter-option"><span className="status green">User reported</span><span>Added from a person's account of events.</span></div><div className="filter-option"><span className="status neutral">Imported</span><span>A file was added; its claims may not be validated.</span></div><div className="filter-option"><span className="status amber">Unconfirmed</span><span>More review is needed before drawing conclusions.</span></div></div>
               <div className="filter-block"><div className="filter-label">Helpful reminder</div><p className="panel-subtitle">Keep the reported event time separate from the date you imported a record. Use “unknown” rather than guessing.</p></div>
             </section>
             <section className="panel side-panel">
               <h2>Unlinked evidence</h2>
               <p className="panel-subtitle">Records not yet tied to a timeline event.</p>
               {caseEvidence.filter((item) => !item.incident_id).slice(0, 2).map((item) => <div className="unlinked-card" key={item.evidence_id}><strong className="sensitive">{item.original_filename}</strong><p>Imported {formatDate(item.imported_at || item.created_at)}. No incident connection has been confirmed.</p><button className="text-link" type="button" onClick={() => onNavigate("evidence")}>Review in vault <Icon name="arrow" size={12} /></button></div>)}
               {!caseEvidence.filter((item) => !item.incident_id).length ? <p className="panel-subtitle">No unlinked evidence in this case.</p> : null}
             </section>
            </aside>
         </div>
       </> : null}
    </>
  );
}

function SafePathView({ onNavigate, canOperate }) {
  const [question, setQuestion] = useState("");
  const [jurisdiction, setJurisdiction] = useState("India");
  const [topic, setTopic] = useState("Preserving records");
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    if (!question.trim()) return;
    setBusy(true);
    try {
      setResult(await askLegalNavigator({ query: question, jurisdiction, topic }));
    } catch (error) {
      setResult({ answer: { status: "error", text: null, claims: [] }, citations: [], warnings: [error.message], retrieval: { status: "error" } });
    } finally {
      setBusy(false);
    }
  }

  const citationMap = new Map((result?.citations || []).map((citation) => {
    const sourceMetadata = [citation.publisher, citation.document_type, citation.publication_date ? `published ${citation.publication_date}` : null]
      .filter((value) => typeof value === "string" && value.trim())
      .join(" · ");
    return [citation.chunk_id, {
      ...citation,
      title: [citation.title, sourceMetadata].filter(Boolean).join(" · "),
    }];
  }));
  return (
    <>
      <section className="page-heading"><div><p className="eyebrow">04 / INFORMATION &amp; OPTIONS</p><h1>CaseSaathi SafePath</h1><p className="lede">A focused place to explore general information and possible next steps, with uncertainty made visible and sources kept close to the answer.</p></div></section>
       <div className="safepath-layout"><div><section className="panel question-panel"><div className="panel-header"><div><h2>What would you like to understand?</h2><div className="panel-subtitle">Ask about Indian cybercrime, harassment, stalking, reporting, privacy, or preserving digital evidence.</div></div><div className="stat-icon"><Icon name="shield" size={18} /></div></div><form onSubmit={submit}><div className="field"><label htmlFor="safeQuestion">Your question or situation</label><textarea id="safeQuestion" value={question} onChange={(event) => setQuestion(event.target.value)} disabled={!canOperate || busy} placeholder="For example: What details should I keep when documenting repeated unwanted messages?" /><span className="hint">Avoid entering passwords, account access codes, or unnecessary personal identifiers. Do not treat this as a legal determination.</span></div><div className="grid two safe-form-grid"><div className="field"><label htmlFor="jurisdiction">Jurisdiction (if relevant)</label><select id="jurisdiction" value={jurisdiction} onChange={(event) => setJurisdiction(event.target.value)} disabled={!canOperate || busy}><option>India</option><option>Not sure yet</option><option>Other / outside India</option></select></div><div className="field"><label htmlFor="topic">Topic</label><select id="topic" value={topic} onChange={(event) => setTopic(event.target.value)} disabled={!canOperate || busy}><option>Preserving records</option><option>Online harassment</option><option>Reporting options</option><option>Privacy and account security</option></select></div></div><button className="button" disabled={!canOperate || busy || !question.trim()} type="submit">{busy ? "Researching verified sources…" : "Explore guidance"} <Icon name="arrow" size={15} /></button></form><div className="topic-links"><button type="button" className="topic-link" onClick={() => setQuestion("How can I preserve original messages and screenshots?")} disabled={!canOperate || busy}>Preserving messages</button><button type="button" className="topic-link" onClick={() => setQuestion("What should I write in an incident log when some dates are uncertain?")} disabled={!canOperate || busy}>Incident logs</button><button type="button" className="topic-link" onClick={() => setQuestion("What privacy checks should I review after unwanted online contact?")} disabled={!canOperate || busy}>Privacy checks</button></div>{!canOperate ? <div className="notice info" style={{ marginTop: 15 }}><Icon name="info" size={15} /><span>Sign in to use the protected Legal Navigator. The shared knowledge base never receives private case evidence through this question form.</span></div> : null}</section>{result ? <section className="panel answer-panel"><div className="answer-eyebrow">{result.answer?.status === "grounded" ? "Grounded general information" : result.answer?.status === "blocked" ? "Urgent safety handoff" : result.answer?.status === "general_safety_guidance" ? "General safety guidance" : "Unable to verify"}</div><h2>{result.answer?.status === "grounded" ? "Answer from the indexed and researched sources" : result.answer?.status === "blocked" ? "Your immediate safety comes first" : result.answer?.status === "general_safety_guidance" ? "Practical steps you can take now" : "No reliable answer was generated"}</h2>{result.safety_notice ? <div className="notice urgent"><Icon name="alert" size={15} /><span>{result.safety_notice}</span></div> : null}{result.answer?.text ?<div className="answer-copy"><p>{result.answer.text}</p></div> : <div className="answer-copy"><p>{result.warnings?.join(" ") || "The available sources do not support a grounded answer."}</p></div>}{result.answer?.status === "general_safety_guidance" && result.warnings?.length ? <p className="answer-verification-note">{result.warnings.join(" ")}</p> : null}{result.answer?.claims?.length ? <details className="sources-details"><summary>More guidance and sources</summary><div className="navigator-claims">{result.answer.claims.map((claim, index) =><div className="navigator-claim" key={`${claim.text}-${index}`}><p>{claim.text}</p><div className="claim-citations">{(claim.citation_chunk_ids || []).map((chunkId) => { const citation = citationMap.get(chunkId); return citation ? <a href={citation.source_url} target="_blank" rel="noreferrer" key={chunkId}>[{citation.citation_id}] {citation.title}{citation.section ? ` · ${citation.section}` : ""}{citation.page ? ` · p. ${citation.page}` : ""}</a> : null; })}</div></div>)}</div></details> : null}<div className="notice warning"><Icon name="alert" size={15} /><span>SafePath provides general information, not legal advice or a conclusion about an individual case. Retrieved passages and citations are shown so you can verify the source.</span></div></section> : <section className="panel answer-panel"><div className="answer-eyebrow">Sources first</div><h2>Ask a question when you are ready.</h2><div className="answer-copy"><p>CaseSaathi researches current official web pages when configured, combines them with the approved corpus, and withholds claims it cannot trace to supporting passages.</p></div></section>}</div><aside className="safepath-aside"><section className="panel aside-block"><div className="stat-icon" style={{ marginBottom: 12 }}><Icon name="shield" size={18} /></div><h3>You stay in control</h3><p>SafePath should offer options, not push you into a report, confrontation, or a decision you are not ready to make.</p></section><section className="panel aside-block"><div className="stat-icon" style={{ marginBottom: 12 }}><Icon name="file" size={18} /></div><h3>Sources first</h3><p>Legal information needs current, official references. Each answer keeps the source title, section, page where available, and link close to the claim.</p><button className="safety-link" type="button" onClick={() => onNavigate("evidence")}>Keep organizing records <Icon name="arrow" size={14} /></button></section><section className="panel aside-block"><div className="stat-icon" style={{ marginBottom: 12 }}><Icon name="alert" size={18} /></div><h3>Need urgent help?</h3><p>If you are in immediate danger, use local emergency services. In India, the official emergency response number is 112.</p><a className="safety-link" href="https://112.gov.in/" target="_blank" rel="noreferrer">Open 112.gov.in <Icon name="external" size={14} /></a></section></aside></div><p className="panel-subtitle safepath-disclaimer">SafePath provides general information, not legal advice. Availability of support channels may vary by location and circumstances.</p>
    </>
  );
}

function ComplaintBuilderView({ workspace, selectedCaseId, selectedCase, onSelectCase, onNavigate }) {
  const [statement, setStatement] = useState("");
  const [userStatement, setUserStatement] = useState("");
  const [statementCaseId, setStatementCaseId] = useState(null);
  const [documentTitle, setDocumentTitle] = useState("Incident record and supporting information");
  const [authorName, setAuthorName] = useState("");
  const [recipient, setRecipient] = useState("");
  const [incidentDates, setIncidentDates] = useState("");
  const [selectedEvidenceIds, setSelectedEvidenceIds] = useState([]);
  const incidents = workspace.incidents.filter((item) => item.case_id === selectedCaseId);
  const events = workspace.timeline.filter((item) => item.case_id === selectedCaseId);
  const evidence = workspace.evidence.filter((item) => item.case_id === selectedCaseId && item.storage_status !== "deleted");
  const generatedDraft = useMemo(() => {
    if (!selectedCase) return "Select or create a case to begin a user-reviewed draft.";
    const lines = [`CASE: ${selectedCase.title}`, "", selectedCase.description ? `CONTEXT\n${selectedCase.description}` : "CONTEXT\nNot provided", "", "INCIDENTS"];
    if (incidents.length) incidents.forEach((incident) => lines.push(`- ${formatDate(incident.occurred_at, "Date not confirmed")}: ${incident.title}\n  ${incident.description}`));
    else lines.push("- No incident records added yet.");
    lines.push("", "TIMELINE");
    if (events.length) events.forEach((item) => lines.push(`- ${formatDate(item.happened_at, "Date uncertain")}: ${item.label} [${item.certainty}]`));
    else lines.push("- No timeline events added yet.");
    lines.push("", "EVIDENCE INDEX");
    if (evidence.length) evidence.forEach((item) => lines.push(`- ${item.original_filename} — imported ${formatDate(item.imported_at || item.created_at)} — ${statusCopy(item.storage_status).label}`));
    else lines.push("- No active evidence records added yet.");
    return lines.join("\n");
  }, [selectedCase, incidents, events, evidence]);

  useEffect(() => {
    if (statementCaseId !== selectedCaseId) {
      setStatement(generatedDraft);
      const savedStatement = typeof window !== "undefined" && selectedCaseId
        ? window.localStorage.getItem(`zenom:complaint:${selectedCaseId}`) || ""
        : "";
      setUserStatement(savedStatement);
      setStatementCaseId(selectedCaseId);
      setSelectedEvidenceIds(evidence.map((item) => item.evidence_id));
    }
  }, [selectedCaseId, generatedDraft, statementCaseId, evidence]);

  const flags = [
    !selectedCase && "No case selected",
    selectedCase && !incidents.length && "No incident records",
    ...incidents.filter((item) => !item.occurred_at).map((item) => `Incident date not confirmed: ${item.title}`),
    ...events.filter((item) => !item.happened_at || item.certainty === "uncertain").map((item) => `Timeline uncertainty: ${item.label}`),
    ...evidence.filter((item) => !item.incident_id).map((item) => `Evidence not associated with an incident: ${item.original_filename}`),
  ].filter(Boolean);

  function composeDraft() {
    return `${documentTitle}\n\nCASE\n${selectedCase?.title || "No case selected"}\n\n${statement}\n\nUSER STATEMENT\n${userStatement.trim() || "[Add your statement before sharing.]"}`;
  }

  function exportDraft() {
    const blob = new Blob([composeDraft()], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${(selectedCase?.title || "casesaathi-draft").replace(/[^a-z0-9_-]+/gi, "-").toLowerCase()}.txt`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <>
      <section className="page-heading"><div><p className="eyebrow">05 / DOCUMENT PREPARATION</p><h1>Complaint Builder</h1><p className="lede">Bring reviewed records into an editable draft. Check every detail, remove anything you do not want to share, and approve the document yourself.</p></div><div className="heading-actions"><button className="button secondary" type="button" onClick={() => { setStatement(generatedDraft); setUserStatement(""); setDocumentTitle("Incident record and supporting information"); }}>Reset draft</button><button className="button" type="button" onClick={exportDraft}><Icon name="external" size={15} />Export draft</button></div></section>
      <CaseContextBar cases={workspace.cases} selectedCaseId={selectedCaseId} onSelectCase={onSelectCase} selectedCase={selectedCase} onNavigate={onNavigate} />
      {!selectedCase ? <Panel eyebrow="NO CASE" title="Select a case"><EmptyState>Create a case on Dashboard before drafting a statement.</EmptyState></Panel> : <>
        <div className="notice info"><Icon name="info" size={15} /><span>This document-preparation surface uses only records already stored for your account. It does not decide allegations, add facts, or submit anything to an authority.</span></div>
        <div className="complaint-layout"><section className="panel editor-panel"><div className="editor-section"><div className="editor-section-header"><h2><span className="step-number">01</span>Document details</h2></div><Field label="Document heading"><input value={documentTitle} maxLength="140" onChange={(event) => setDocumentTitle(event.target.value)} /></Field><div className="grid two"><Field label="Prepared by (optional)"><input value={authorName} onChange={(event) => setAuthorName(event.target.value)} placeholder="Your name or a neutral label" /></Field><Field label="Prepared for"><input value={recipient} onChange={(event) => setRecipient(event.target.value)} placeholder="Authority / support service / personal record" /></Field></div></div><div className="editor-section"><div className="editor-section-header"><h2><span className="step-number">02</span>Incident summary</h2><span className="status neutral">Editable</span></div><Field label="Record chronology" hint="Generated from current case records; you can edit wording without changing the underlying records."><textarea className="statement-editor" value={statement} onChange={(event) => setStatement(event.target.value)} rows="8" /></Field><Field label="Your statement" hint="Use your own words. Distinguish what you saw, what you were told, and what you are unsure about."><textarea rows="5" value={userStatement} onChange={(event) => { setUserStatement(event.target.value); if (selectedCaseId && typeof window !== "undefined") window.localStorage.setItem(`zenom:complaint:${selectedCaseId}`, event.target.value); }} placeholder="Write your statement here…" /></Field><Field label="Date range (optional)"><input value={incidentDates} onChange={(event) => setIncidentDates(event.target.value)} placeholder="e.g. 7–12 October 2026" /></Field></div><div className="editor-section"><div className="editor-section-header"><h2><span className="step-number">03</span>Supporting records</h2><span className="status neutral">{selectedEvidenceIds.length} selected</span></div><p className="panel-subtitle">Select only records you have reviewed and intend to include.</p>{evidence.length ? evidence.map((item) => <label className="evidence-choice" key={item.evidence_id}><input type="checkbox" checked={selectedEvidenceIds.includes(item.evidence_id)} onChange={(event) => setSelectedEvidenceIds((current) => event.target.checked ? [...new Set([...current, item.evidence_id])] : current.filter((id) => id !== item.evidence_id))} /><span><strong className="sensitive">{item.original_filename}</strong><small>{formatBytes(item.size_bytes)} · {formatDate(item.imported_at || item.created_at)} · {statusCopy(item.storage_status).label}</small></span></label>) : <p className="panel-subtitle">No evidence is associated with this case yet. Add records in the Evidence Vault.</p>}</div><div className="editor-section"><div className="editor-section-header"><h2><span className="step-number">04</span>Review before sharing</h2></div><div className="notice warning"><Icon name="alert" size={15} /><span>Confirm the dates, names, attachments, and every statement. Unknown details are better left marked uncertain than guessed.</span></div><div className="action-row"><button className="button quiet" type="button" onClick={() => { setStatement(generatedDraft); setStatementCaseId(selectedCaseId); }}>Regenerate chronology</button><button className="button" type="button" onClick={exportDraft}><Icon name="external" size={15} />Export draft</button></div></div></section><section className="panel preview-panel"><div className="preview-toolbar"><strong>Document preview</strong><span className="status neutral">Draft · not submitted</span><button className="icon-button" type="button" title="Refresh preview" aria-label="Refresh preview" onClick={() => setStatement((current) => current)}><Icon name="check" size={15} /></button></div><div className="preview-paper"><div className="doc-kicker">CaseSaathi · Draft document</div><h2>{documentTitle}</h2><div className="doc-meta"><div><span>Prepared by</span><strong>{authorName || "Not provided"}</strong></div><div><span>Prepared for</span><strong>{recipient || "For review"}</strong></div><div><span>Case reference</span><strong>{selectedCase.id.slice(0, 8)}</strong></div><div><span>Date range provided</span><strong>{incidentDates || "Not specified"}</strong></div></div><div className="doc-section"><h3>1. Context</h3><p>This draft summarizes records associated with “{selectedCase.title}”. It is based on the information selected for review and should be checked by the person preparing it.</p></div><div className="doc-section"><h3>2. Statement</h3><p>{userStatement || "No user statement has been added yet."}</p></div><div className="doc-section"><h3>3. Timeline summary</h3><p>{events.length} timeline entries are currently associated with this case. Verify all reported dates and source details against the originals before relying on this count.</p>{events.length ? <ul>{events.slice(0, 4).map((event) => <li key={event.id}>{formatDate(event.happened_at, "Date uncertain")} — {event.label} ({event.certainty})</li>)}</ul> : null}</div><div className="doc-section"><h3>4. Evidence index</h3>{selectedEvidenceIds.length ? <ul>{evidence.filter((item) => selectedEvidenceIds.includes(item.evidence_id)).map((item) => <li key={item.evidence_id}><span className="sensitive">{item.original_filename}</span> — {formatBytes(item.size_bytes)}, imported {formatDate(item.imported_at || item.created_at)}.</li>)}</ul> : <div className="doc-placeholder">No supporting records selected.</div>}</div><div className="doc-section"><h3>5. Items requiring review</h3><ul><li>Confirm exact dates and chronology where known.</li><li>Review the source and context of every supporting record.</li><li>Remove or amend any detail that is incomplete or inaccurate.</li><li>Confirm recipient requirements before sharing.</li></ul></div></div></section></div>
        <div className="notice warning"><Icon name="alert" size={15} /><span>Review every date, certainty label, association, and allegation yourself. CaseSaathi does not provide legal advice or submit this draft.</span></div>
      </>}
    </>
  );
}

function PrivacyView({ session, canOperate, security }) {
  const [privacyPreview, setPrivacyPreview] = useState(true);
  const [discreetNotifications, setDiscreetNotifications] = useState(true);
  const [securityNote, setSecurityNote] = useState(false);
  return (
    <>
      <section className="page-heading"><div><p className="eyebrow">SETTINGS / SECURITY &amp; PRIVACY</p><h1>Settings &amp; security</h1><p className="lede">Manage your app security, optional Trusted Circle contacts, screen privacy preferences, and account boundaries.</p></div></section>
      <ProfilePersonalInformation
        canOperate={canOperate}
        initialProfile={{
          phone: security?.profilePhone || null,
          maskedPhone: security?.profilePhone || null,
          phoneStatus: security?.profilePhoneVerified ? "verified" : security?.profilePhone ? "unverified" : "not_added",
          phoneVerified: security?.profilePhoneVerified === true,
          phoneFieldsAvailable: security?.profilePhoneFieldsAvailable !== false,
        }}
      />
      <div className="settings-layout"><section className="panel pad"><div className="panel-header"><div><h2>Discreet use</h2><div className="panel-subtitle">Adjust what is visible while you are in the workspace.</div></div><div className="stat-icon"><Icon name="eye" size={18} /></div></div><div className="settings-row"><div><strong>Privacy-conscious previews</strong><p>Prefer neutral case labels and avoid showing case detail in crowded views.</p></div><button className="switch" role="switch" aria-checked={privacyPreview} onClick={() => setPrivacyPreview((value) => !value)} aria-label="Toggle privacy-conscious previews"><span /></button></div><div className="settings-row"><div><strong>Discreet notifications</strong><p>Prefer generic notification text over incident descriptions. Notification delivery is not connected here.</p></div><button className="switch" role="switch" aria-checked={discreetNotifications} onClick={() => setDiscreetNotifications((value) => !value)} aria-label="Toggle discreet notifications"><span /></button></div></section><section className="panel pad"><div className="panel-header"><div><h2>Session and security</h2><div className="panel-subtitle">Security controls need real backend enforcement.</div></div><div className="stat-icon"><Icon name="lock" size={18} /></div></div><div className="settings-row"><div><strong>Authenticated session</strong><p>{session?.user?.email || "No authenticated session. Sign in from the top bar to use protected case operations."}</p></div><span className={`status ${session ? "green" : "amber"}`}>{session ? "Connected" : "Not connected"}</span></div><div className="settings-row"><div><strong>Workspace pause</strong><p>Quick exit changes the visible screen only. It does not clear browser history, downloads, cached files, or protect content at the operating-system level.</p></div><button className="button secondary" type="button" onClick={() => setSecurityNote((value) => !value)}>{securityNote ? "Hide boundary" : "Review boundary"}</button></div>{securityNote ? <div className="notice warning"><Icon name="alert" size={15} /><span>Visual concealment is not encryption or a secure lock. Use your device and account security controls for those protections.</span></div> : null}</section></div>
    </>
  );
}

function capabilityStatusCopy(status) {
  const normalized = String(status || "").toLowerCase();
  if (normalized === "ready") return "Ready";
  if (normalized === "authorization_required") return "Authorization required";
  if (normalized === "disabled") return "Disabled";
  if (normalized === "error") return "Provider error";
  return normalized ? normalized.replaceAll("_", " ") : "Status unavailable";
}

function capabilityTone(status) {
  return status === "ready" ? "ready" : status === "error" ? "error" : "pending";
}

function PrivacyCommitments({ session, onDeleteAccount, busy }) {
  return (
    <section className="settings-layout privacy-commitments">
      <section className="panel pad">
        <div className="panel-header">
          <div>
            <h2>Privacy commitments</h2>
            <div className="panel-subtitle">How CaseSaathi handles information in this application.</div>
          </div>
          <div className="stat-icon"><Icon name="lock" size={18} /></div>
        </div>
        <div className="privacy-policy-list">
          <div><strong>No sale of personal data</strong><p>CaseSaathi does not sell users' personal data.</p></div>
          <div><strong>No training use of case records</strong><p>CaseSaathi's application flow does not use your case records or uploaded evidence to train AI models. SafePath questions are sent to the configured inference provider to answer the request and remain subject to that provider's current policies.</p></div>
          <div><strong>Purpose-limited processing</strong><p>Information is used only for the disclosed purposes needed to provide, secure, and operate the service, not for unrelated purposes.</p></div>
        </div>
      </section>
      <section className="panel pad account-delete-panel">
        <div className="panel-header">
          <div>
            <h2>Delete your account</h2>
            <div className="panel-subtitle">Remove your authenticated account and associated CaseSaathi records.</div>
          </div>
          <div className="stat-icon"><Icon name="alert" size={18} /></div>
        </div>
        <p className="panel-subtitle">Deletion removes your cases, incidents, timeline entries, evidence metadata, derived artifacts, and provider objects that CaseSaathi can verify. Shared administrator storage authorization is not revoked automatically and may be retained for other users.</p>
        <button className="button danger" type="button" disabled={!session || busy} onClick={onDeleteAccount}>{busy ? "Deleting…" : "Delete account"}</button>
      </section>
    </section>
  );
}

function StorageAdminView({ storageStatus, storageState, onRefresh, onConnect, onDisconnect, busy }) {
  const allowed = storageStatus?.adminCapability?.allowed === true;
  if (storageState.status === "loading" || storageState.status === "idle") return <><section className="view-heading"><span className="kicker">SETTINGS / STORAGE</span><h1>Storage Administration</h1><p>Central account controls are never inferred in the browser.</p></section><Panel eyebrow="ACCESS CHECK" title="Waiting for backend status"><LoadingState message="Checking authenticated storage capability…" /></Panel></>;
  if (storageState.status === "error") return <><section className="view-heading"><span className="kicker">SETTINGS / STORAGE</span><h1>Storage Administration</h1><p>Administration status could not be checked.</p></section><Panel eyebrow="ACCESS CHECK" title="Status unavailable"><div className="error-state" role="alert"><p>{storageState.error}</p><button className="button quiet" type="button" onClick={onRefresh}>Try again</button></div></Panel></>;
   if (!allowed) return <><section className="view-heading"><span className="kicker">SETTINGS / STORAGE</span><h1>Storage Administration</h1><p>This separate surface is limited to accounts granted the backend storage administration capability.</p></section><Panel eyebrow="FORBIDDEN / UNAVAILABLE" title="No administration capability"><div className="forbidden-state" role="status"><strong>Not granted by backend</strong><span>No privileged storage controls are rendered for this account.</span></div></Panel></>;
  const providers = storageStatus.providers || [];
  return <><section className="page-heading"><div><p className="eyebrow">ADMINISTRATOR AREA</p><h1>Storage administration</h1><p className="lede">A separate administrative view for connection health and authorization state. Controls are guarded by the backend capability check.</p></div></section><div className="notice warning"><Icon name="shield" size={15} /><span><strong>Admin-only surface.</strong> Provider authorization and role checks are enforced by the server; hiding this view in navigation is not access control.</span></div><div className="admin-header"><div className="stat-icon"><Icon name="shield" size={18} /></div><div><h2>Storage control plane</h2><p>Secrets and credentials are never displayed in the browser.</p></div><span className="status green" style={{ marginLeft: "auto" }}>Backend authorized</span></div><section className="panel pad"><div className="panel-header"><div><h2>Storage connections</h2><div className="panel-subtitle">Connection state shown here is returned by the authenticated backend.</div></div><button className="button secondary" type="button" onClick={onRefresh}>Refresh status</button></div>{providers.filter((provider) => provider.id !== "supabase_storage").map((provider) => <div className="admin-row" key={provider.id}><div className="admin-provider"><div className="provider-mark">G+</div><div><strong>{provider.id === "google_drive_pro" ? "CaseSaathi Pro · Google Drive" : "CaseSaathi Plus · Google Drive"}</strong><small>{provider.reason || "Optional connected storage for policy-approved uploads."}</small><small>Account: {provider.accountId || "not available"}</small></div></div><div className="admin-row-actions"><span className={`status ${capabilityTone(provider.status) === "ready" ? "green" : capabilityTone(provider.status) === "error" ? "red" : "amber"}`}>{capabilityStatusCopy(provider.status)}</span><button className="button secondary small" disabled={busy} type="button" onClick={() => onConnect(provider.id)}>{provider.status === "ready" ? "Reconnect" : "Connect"}</button><button className="button danger small" disabled={busy || provider.status !== "ready"} type="button" onClick={() => onDisconnect(provider.id)}>Disconnect</button></div></div>)}<div className="admin-help"><strong>Production requirements</strong><br />Verify provider connection state on the server, protect administrative routes with role-based access control, store OAuth credentials in a secrets manager, and audit connect/disconnect actions.</div></section></>;
}

export default function App() {
  const [session, setSession] = useState(null);
  const sessionRef = useRef(null);
  const [sessionLoading, setSessionLoading] = useState(Boolean(supabase));
  const [notice, setNotice] = useState(null);
  const [activeView, setActiveView] = useState(getInitialView);
  const [workspace, setWorkspace] = useState(EMPTY_WORKSPACE);
  const [workspaceState, setWorkspaceState] = useState({ status: "idle", error: null });
  const [storageStatus, setStorageStatus] = useState(null);
  const [storageState, setStorageState] = useState({ status: "idle", error: null });
  const [selectedCaseId, setSelectedCaseId] = useState(() => typeof window === "undefined" ? "" : window.localStorage.getItem("zenom:selectedCaseId") || "");
  const [busy, setBusy] = useState(false);
  const [securityState, setSecurityState] = useState({ status: "idle", data: null, error: null });
  const [securityBusy, setSecurityBusy] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [lockError, setLockError] = useState("");
  const [unreadNotificationCount, setUnreadNotificationCount] = useState(0);
  const [discreetMode, setDiscreetMode] = useState(false);
  const [quickExit, setQuickExit] = useState(false);
  const [showEmergencyConfirm, setShowEmergencyConfirm] = useState(false);
  const [emergencyRecovery, setEmergencyRecovery] = useState(null);
  const emergencyInFlightRef = useRef(false);
  const [emergencyPreview, setEmergencyPreview] = useState(null);
  const emergencyPreviewRef = useRef(null);
  const lastEmergencyFixRef = useRef(null);
  const [emergencyLocation, setEmergencyLocation] = useState(null);
  const [emergencyAlert, setEmergencyAlert] = useState(null);

  const selectedCase = workspace.cases.find((item) => item.id === selectedCaseId) || workspace.cases[0] || null;
  const effectiveCaseId = selectedCase?.id || "";
  const security = securityState.data;
  const securitySetupComplete = Boolean(security?.setupComplete);
  const canOperate = supabaseConfigured && Boolean(session) && unlocked && securitySetupComplete;
  const isAdmin = storageStatus?.adminCapability?.allowed === true;
  const setupHint = useMemo(() => {
    if (!supabaseConfigured) return configurationMessage();
    if (!sessionLoading && !session) return "Sign in before creating or loading a case. Protected operations run through Supabase Auth, PostgreSQL, private Storage, and Edge Functions.";
    return null;
  }, [session, sessionLoading]);

  function navigate(view) {
    setQuickExit(false);
    // Notices from a form are scoped to that route. Do not carry a phone
    // validation error into Inbox or another unrelated page.
    setNotice(null);
    setActiveView(view);
    if (typeof window !== "undefined" && window.location.hash !== `#${view}`) window.history.replaceState(null, "", `#${view}`);
  }

  function handleSession(nextSession) {
    const currentSession = sessionRef.current;
    const changed = currentSession?.access_token !== nextSession?.access_token || currentSession?.user?.id !== nextSession?.user?.id;
    sessionRef.current = nextSession;
    setSession(nextSession);
    if (!nextSession) {
      clearAppUnlockToken();
      setUnlocked(false);
      setLockError("");
      setSecurityState({ status: "idle", data: null, error: null });
      setWorkspace(EMPTY_WORKSPACE);
      setWorkspaceState({ status: "idle", error: null });
      setStorageStatus(null);
      setStorageState({ status: "idle", error: null });
      setUnreadNotificationCount(0);
      setEmergencyRecovery(null);
      resetEmergencyLocationState();
    } else if (changed) {
      clearAppUnlockToken();
      setUnlocked(false);
      setLockError("");
      setSecurityState({ status: "idle", data: null, error: null });
      setWorkspace(EMPTY_WORKSPACE);
      setWorkspaceState({ status: "idle", error: null });
      setStorageStatus(null);
      setStorageState({ status: "idle", error: null });
      setUnreadNotificationCount(0);
      setEmergencyRecovery(null);
      resetEmergencyLocationState();
    }
  }

  function enterLocalLock() {
    clearAppUnlockToken();
    setUnlocked(false);
    setLockError("");
    setWorkspace(EMPTY_WORKSPACE);
    setWorkspaceState({ status: "idle", error: null });
    setStorageStatus(null);
    setStorageState({ status: "idle", error: null });
    setUnreadNotificationCount(0);
  }

  useEffect(() => {
    // Earlier builds kept the last precise emergency fix in localStorage.
    try { window.localStorage.removeItem("zenom:lastEmergencyLocation"); } catch { /* storage unavailable */ }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const onHashChange = (event) => {
      const previousFragment = new URLSearchParams(new URL(event.oldURL).hash.slice(1));
      // Supabase clears the magic-link fragment after consuming it. Stay in the workspace.
      if (!window.location.hash && previousFragment.has("access_token")) {
        window.history.replaceState(window.history.state, "", "#dashboard");
      }
      setNotice(null);
      setActiveView(getInitialView());
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  async function refreshSecurity() {
    if (!session) return null;
    setSecurityState((current) => ({ ...current, status: "loading", error: null }));
    try {
      const data = await getSecurityStatus();
      setSecurityState({ status: "ready", data: data || null, error: null });
      if (data?.recovery) setEmergencyRecovery(data.recovery);
      return data;
    } catch (error) {
      setSecurityState({ status: "error", data: null, error: error.message || "Security setup could not be checked." });
      return null;
    }
  }

  useEffect(() => {
    if (!session) return undefined;
    refreshSecurity();
    return undefined;
  }, [session?.access_token, session?.user?.id]);

  useEffect(() => {
    if (!supabase) {
      setSessionLoading(false);
      return undefined;
    }
    let mounted = true;
    supabase.auth.getSession().then(({ data, error }) => {
      if (!mounted) return;
      if (error) setNotice({ type: "error", message: error.message });
      handleSession(data.session);
    }).catch((error) => {
      if (mounted) setNotice({ type: "error", message: error.message });
    }).finally(() => {
      if (mounted) setSessionLoading(false);
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => handleSession(nextSession));
    return () => { mounted = false; listener.subscription.unsubscribe(); };
  }, []);

  async function refreshWorkspace() {
    if (!canOperate) return;
    setWorkspaceState({ status: "loading", error: null });
    try {
      const nextWorkspace = await loadWorkspace();
      setWorkspace(nextWorkspace || EMPTY_WORKSPACE);
      setWorkspaceState({ status: "ready", error: null });
      const available = nextWorkspace?.cases || [];
      const stored = typeof window !== "undefined" ? window.localStorage.getItem("zenom:selectedCaseId") : null;
      const preferred = available.find((item) => item.id === selectedCaseId) || available.find((item) => item.id === stored) || available[0];
      if (preferred) {
        setSelectedCaseId(preferred.id);
        if (typeof window !== "undefined") window.localStorage.setItem("zenom:selectedCaseId", preferred.id);
      } else {
        setSelectedCaseId("");
      }
    } catch (error) {
      if (isAppUnlockRequiredError(error)) enterLocalLock();
      setWorkspaceState({ status: "error", error: error.message });
      setNotice({ type: "warning", message: error.message });
    }
  }

  async function refreshStorageStatus() {
    if (!canOperate) return;
    setStorageState({ status: "loading", error: null });
    try {
      const nextStatus = await getStorageStatus();
      setStorageStatus(nextStatus);
      setStorageState({ status: "ready", error: null });
    } catch (error) {
      setStorageStatus(null);
      setStorageState({ status: "error", error: error.message });
      if (isAppUnlockRequiredError(error)) enterLocalLock();
      if (activeView === "storage-admin") setNotice({ type: "warning", message: error.message });
    }
  }

  async function handleSetupPin(input) {
    setSecurityBusy(true);
    setLockError("");
    try {
      const data = await setupAppPin(input);
      setSecurityState({ status: "ready", data, error: null });
      if (data?.appUnlockToken) setUnlocked(true);
      return data;
    } catch (error) {
      setSecurityState((current) => ({ ...current, error: error.message || "The app PIN could not be saved." }));
      setLockError(error.message || "The app PIN could not be saved.");
      return null;
    } finally {
      setSecurityBusy(false);
    }
  }

  async function handleInviteContact(input) {
    setSecurityBusy(true);
    try {
      const result = await inviteTrustedContact(input);
      await refreshSecurity();
      return result;
    } catch (error) {
      const message = error.message || "The trusted contact invitation failed.";
      setSecurityState((current) => ({ ...current, error: message }));
      return { status: "error", message };
    } finally {
      setSecurityBusy(false);
    }
  }

  async function handleAcceptRequest(contactId) {
    setSecurityBusy(true);
    try {
      const data = await acceptTrustedRequest(contactId);
      await refreshSecurity();
      setNotice({ type: "success", message: data?.message || "Trusted Circle request accepted." });
    } catch (error) {
      setNotice({ type: "error", message: error.message || "The Trusted Circle request could not be accepted." });
    } finally {
      setSecurityBusy(false);
    }
  }

  async function handleDeclineRequest(contactId) {
    setSecurityBusy(true);
    try {
      const data = await declineTrustedRequest(contactId);
      await refreshSecurity();
      setNotice({ type: "info", message: data?.message || "Trusted Circle request declined." });
    } catch (error) {
      setNotice({ type: "error", message: error.message || "The Trusted Circle request could not be declined." });
    } finally {
      setSecurityBusy(false);
    }
  }

  async function handleSetDiscoveryPreferences(preferences) {
    setSecurityBusy(true);
    try {
      const data = await setTrustedDiscoveryPreferences(preferences);
      setSecurityState({ status: "ready", data, error: null });
    } catch (error) {
      return { status: "error", message: error.message || "Discovery preferences could not be saved." };
    } finally {
      setSecurityBusy(false);
    }
  }

  async function handleLocationConsent(enabled) {
    setSecurityBusy(true);
    try {
      if (enabled && navigator.geolocation) {
        await new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(() => resolve(), () => reject(new Error("Location permission was not granted.")), { enableHighAccuracy: false, maximumAge: 0, timeout: 10_000 }));
      }
      const data = await setLocationConsent(enabled);
      setSecurityState({ status: "ready", data, error: null });
    } catch (error) {
      setNotice({ type: "error", message: error.message || "Location consent could not be saved." });
    } finally {
      setSecurityBusy(false);
    }
  }

  function resetEmergencyLocationState() {
    emergencyPreviewRef.current = null;
    lastEmergencyFixRef.current = null;
    setEmergencyPreview(null);
    setEmergencyLocation(null);
    setEmergencyAlert(null);
  }

  function locateForEmergency() {
    if (!security?.locationConsent) return Promise.resolve({ failure: LOCATION_FAILURE.consentOff });
    return requestBrowserLocation({ geolocation: navigator.geolocation, permissions: navigator.permissions });
  }

  function openEmergencyConfirm() {
    setShowEmergencyConfirm(true);
    setEmergencyPreview({ status: "locating" });
    const pending = locateForEmergency().catch(() => ({ failure: LOCATION_FAILURE.error }));
    emergencyPreviewRef.current = pending;
    void pending.then((result) => {
      if (emergencyPreviewRef.current === pending) setEmergencyPreview({ status: "ready", result });
    });
  }

  function cancelEmergencyConfirm() {
    emergencyPreviewRef.current = null;
    setEmergencyPreview(null);
    setShowEmergencyConfirm(false);
  }

  async function handleRevokeContact(contactId) {
    setSecurityBusy(true);
    try {
      await revokeTrustedContact(contactId);
      await refreshSecurity();
      setNotice({ type: "success", message: "The trusted contact was revoked." });
    } catch (error) {
      setNotice({ type: "error", message: error.message || "The trusted contact could not be revoked." });
    } finally {
      setSecurityBusy(false);
    }
  }

  async function handleSupportRequest(input) {
    setSecurityBusy(true);
    try {
      return await askTrustedCircleSupport(input);
    } catch (error) {
      setNotice({ type: "error", message: error.message || "The support request could not be sent." });
      return null;
    } finally {
      setSecurityBusy(false);
    }
  }

  async function captureEmergencyLocation(eventId, { preview = null, recipientCount = null } = {}) {
    setEmergencyLocation({ state: "locating", message: "Attaching your location to the emergency event…" });
    let result = await (preview || locateForEmergency()).catch(() => ({ failure: LOCATION_FAILURE.error }));
    if (result.fix && !isFreshFix(result.fix)) result = { failure: LOCATION_FAILURE.timedOut };
    const last = lastEmergencyFixRef.current;
    if (!result.fix && [LOCATION_FAILURE.timedOut, LOCATION_FAILURE.unavailable, LOCATION_FAILURE.error].includes(result.failure) && last && isFreshFix(last)) {
      result = { fix: { ...last, stale: true } };
    }
    let outcome;
    if (!result.fix) {
      await updateEmergencyLocation({ eventId, status: locationFailureServerStatus(result.failure) }).catch(() => undefined);
      outcome = describeLocationOutcome({ failure: result.failure });
    } else {
      const { fix } = result;
      try {
        const response = await updateEmergencyLocation({ eventId, status: "available", latitude: fix.latitude, longitude: fix.longitude, accuracyMeters: fix.accuracyMeters, capturedAt: fix.capturedAt, stale: fix.stale });
        outcome = describeLocationOutcome({ serverStatus: response?.status, fix, recipientCount });
        if (!fix.stale && response?.status === "available") lastEmergencyFixRef.current = fix;
      } catch {
        outcome = describeLocationOutcome({ serverStatus: "", fix, recipientCount });
      }
    }
    setEmergencyLocation(outcome);
  }

  async function handleEmergencyConfirm() {
    if (emergencyInFlightRef.current) return;
    emergencyInFlightRef.current = true;
    setSecurityBusy(true);
    setShowEmergencyConfirm(false);
    const locationPreview = emergencyPreviewRef.current;
    emergencyPreviewRef.current = null;
    setEmergencyPreview(null);
    setEmergencyLocation(null);
    setEmergencyAlert(null);
    // Keep the current app-unlock header until the emergency request reaches
    // the backend. The recovery screen below blocks ordinary workspace use
    // while the request is in flight; the token is cleared immediately after
    // the backend responds.
    setWorkspace(EMPTY_WORKSPACE);
    setWorkspaceState({ status: "idle", error: null });
    setStorageStatus(null);
    setStorageState({ status: "idle", error: null });
    setUnreadNotificationCount(0);
    setEmergencyRecovery({ status: "requesting", message: "Emergency lockdown is being recorded. Recovery options are being checked." });
    try {
      const key = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const result = await triggerEmergency(key);
      enterLocalLock();
      setEmergencyRecovery(result?.recovery || {
        status: "delivery_failed",
        message: "Emergency lockdown is active, but recovery status could not be confirmed. The app remains locked; try recovery delivery again later.",
        retryable: true,
      });
      const recipientCount = typeof result?.notifiedRecipientCount === "number" ? result.notifiedRecipientCount : null;
      if (result?.eventId) {
        setEmergencyAlert(describeEmergencyAlert(recipientCount));
        void captureEmergencyLocation(result.eventId, { preview: locationPreview, recipientCount });
      } else {
        setEmergencyAlert({ state: "failed", message: "The server did not return an emergency event, so no Trusted Circle alert was created." });
        setEmergencyLocation({ state: "not_attached", message: "No location was shared because the emergency event was not recorded." });
      }
    } catch (error) {
      enterLocalLock();
      setEmergencyAlert({ state: "failed", message: "The emergency event was not confirmed by the server, so no Trusted Circle alert was created." });
      setEmergencyLocation({ state: "not_attached", message: "No location was shared because the emergency event was not recorded." });
      setEmergencyRecovery({
        status: "delivery_failed",
        message: error.message || "The emergency event could not be confirmed. The app remains locally locked; use the normal app PIN after the lockout period or try again.",
        retryable: true,
      });
    } finally {
      setSecurityBusy(false);
      emergencyInFlightRef.current = false;
    }
  }

  async function handleUnlock(pin) {
    setSecurityBusy(true);
    setLockError("");
    try {
      const result = await verifyAppPin(pin);
      if (result?.status === "success") {
        setUnlocked(true);
        setEmergencyRecovery(null);
        setEmergencyLocation(null);
        setEmergencyAlert(null);
        return true;
      }
      if (result?.eventId) {
        void captureEmergencyLocation(result.eventId);
        setEmergencyRecovery(result.recovery || {
          status: "no_eligible_recovery_contact",
          message: "The app is locked after the PIN lockout. No eligible recovery contact was available, so no code was created.",
          retryable: false,
        });
        setLockError("");
      } else {
        setLockError("PIN could not be verified.");
      }
      return false;
    } catch (error) {
      setLockError(error.message || "PIN verification is unavailable.");
      return false;
    } finally {
      setSecurityBusy(false);
    }
  }

  async function handleRecoveryCode(code) {
    setSecurityBusy(true);
    setLockError("");
    try {
      const result = await redeemEmergencyRecoveryCode(code);
      if (result?.status === "success") {
        setEmergencyRecovery(null);
        setEmergencyLocation(null);
        setEmergencyAlert(null);
        setUnlocked(true);
        void refreshSecurity();
        return result;
      }
      setEmergencyRecovery((current) => ({
        ...(current || {}),
        status: result?.status || "invalid",
        message: result?.status === "too_many_attempts"
          ? "Too many recovery attempts were made. The code is no longer usable and the app remains locked."
          : result?.status === "expired"
          ? "This recovery code has expired. Request a new code if delivery is still available."
          : result?.status === "reused"
          ? "This recovery code was already used and cannot be reused."
          : result?.status === "revoked"
          ? "This recovery code is no longer valid because the recovery relationship changed."
          : "That recovery code could not be verified.",
        retryable: ["expired", "delivery_failed", "delivery_unavailable"].includes(result?.status),
      }));
      return result;
    } catch (error) {
      setLockError(error.message || "Recovery verification is unavailable.");
      return null;
    } finally {
      setSecurityBusy(false);
    }
  }

  async function handleRecoveryRetry() {
    setSecurityBusy(true);
    setLockError("");
    try {
      const result = await requestEmergencyRecovery();
      setEmergencyRecovery(result);
      return result;
    } catch (error) {
      setEmergencyRecovery({ status: "delivery_failed", message: error.message || "Recovery delivery failed. The app remains locked.", retryable: true });
      return null;
    } finally {
      setSecurityBusy(false);
    }
  }

  useEffect(() => {
    if (canOperate) {
      refreshWorkspace();
      refreshStorageStatus();
    } else {
      setWorkspace(EMPTY_WORKSPACE);
      setWorkspaceState({ status: "idle", error: null });
      setStorageStatus(null);
      setStorageState({ status: "idle", error: null });
      setUnreadNotificationCount(0);
    }
  }, [canOperate]);

  useEffect(() => {
    if (!session || !unlocked) return undefined;
    const lock = () => {
      if (emergencyInFlightRef.current) return;
      void lockApp().catch(() => undefined);
      enterLocalLock();
    };
    const onVisibility = () => { if (document.hidden) lock(); };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [session?.access_token, unlocked]);

  function selectCase(caseId) {
    setSelectedCaseId(caseId);
    if (typeof window !== "undefined") window.localStorage.setItem("zenom:selectedCaseId", caseId);
  }

  async function runMutation(action, successMessage) {
    setBusy(true);
    setNotice(null);
    try {
      await action();
      await refreshWorkspace();
      if (successMessage) setNotice({ type: "success", message: successMessage });
      return true;
    } catch (error) {
      if (isAppUnlockRequiredError(error)) enterLocalLock();
      setNotice({ type: "error", message: error.message });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateCase(input) {
    return runMutation(async () => {
      const created = await createCaseRecord(input);
      if (created?.case?.id) selectCase(created.case.id);
    }, "Case created. Add incident information or preserve an original when you are ready.");
  }

  async function handleCreateIncident(input) {
    return runMutation(() => addIncident(input), "Incident saved as a user-created record.");
  }

  async function handleCreateTimeline(input) {
    return runMutation(() => addTimelineEvent(input), "Timeline event saved with its certainty state.");
  }

  async function handleUpload(input) {
    let result = null;
    const completed = await runMutation(async () => {
      result = await uploadEvidence(input);
      if (result?.status === "reconciliation_required") setNotice({ type: "warning", message: result.message || "Evidence needs reconciliation before it can be called stored and verified." });
      else if (["uploaded", "already_exists"].includes(result?.status)) setNotice({ type: "success", message: result.message || "Evidence was uploaded and verified." });
      else setNotice({ type: "warning", message: "Evidence returned an unrecognized storage state and remains selected for review." });
    });
    return completed && ["uploaded", "already_exists"].includes(result?.status);
  }

  async function handleDownload(evidence) {
    setBusy(true); setNotice(null);
    try {
      const result = await downloadEvidence(evidence.evidence_id);
      const url = URL.createObjectURL(result.blob);
      const link = document.createElement("a"); link.href = url; link.download = result.filename || evidence.original_filename; link.click(); URL.revokeObjectURL(url);
      setNotice({ type: "success", message: "The original was retrieved after byte-level verification." });
    } catch (error) {
      if (isAppUnlockRequiredError(error)) enterLocalLock();
      setNotice({ type: "error", message: error.message });
    } finally { setBusy(false); }
  }

  async function handleDelete(evidence) {
    if (!window.confirm(`Delete the original “${evidence.original_filename}”?`)) return;
    await runMutation(() => deleteEvidence(evidence.evidence_id), "The original was deleted and its record was updated.");
  }

  async function handleReconcile(evidence) {
    await runMutation(async () => {
      const result = await reconcileEvidence(evidence.evidence_id);
      const message = result.status === "consistent" ? "The evidence record is consistent and available." : result.status === "repaired" ? "The evidence record was repaired and is available." : result.status === "missing" ? "The original could not be found; the record remains flagged for review." : result.status === "mismatch" ? "The original did not match its recorded integrity details; the record remains flagged." : "The original could not be verified; the record remains flagged.";
      setNotice({ type: result.status === "consistent" || result.status === "repaired" ? "success" : "warning", message });
    });
  }

  async function handleConnect(provider) {
    setBusy(true); setNotice(null);
    try {
      const result = await startDriveAuthorization(provider);
      if (result.authorizationUrl) window.open(result.authorizationUrl, "_blank", "noopener,noreferrer");
      setNotice({ type: "success", message: "Authorization opened in a new tab. Refresh status after the callback completes." });
    } catch (error) { setNotice({ type: "error", message: error.message }); } finally { setBusy(false); }
  }

  async function handleDisconnect(provider) {
    if (!window.confirm("Disconnect this central Google Drive authorization? Future policy-approved external uploads will stop until it is reconnected.")) return;
    setBusy(true); setNotice(null);
    try { await disconnectDrive(provider); await refreshStorageStatus(); setNotice({ type: "success", message: "Central Google Drive authorization was disconnected." }); } catch (error) { setNotice({ type: "error", message: error.message }); } finally { setBusy(false); }
  }

  async function handleDeleteAccount() {
    if (!session || !window.confirm("Delete your CaseSaathi account and its associated case records? This cannot be undone.")) return;
    setBusy(true);
    setNotice(null);
    try {
      await deleteAccount();
      await supabase?.auth.signOut();
      handleSession(null);
      navigate("dashboard");
      setNotice({ type: "success", message: "Your account and associated case records were deleted. Shared storage authorization, if any, was not revoked." });
    } catch (error) {
      setNotice({ type: "error", message: error.message });
    } finally {
      setBusy(false);
    }
  }

  const activeViewLabel = [...PRIMARY_VIEWS, ...SECONDARY_VIEWS].find((view) => view.id === activeView)?.label || "Dashboard";
  const invitationToken = getInvitationToken();

  if (invitationToken) return <TrustedInvitationAcceptView />;

  if (activeView === "landing") return <LandingPage />;

  if (session && securityState.status !== "ready") {
    return securityState.status === "error"
      ? <SecurityErrorScreen message={securityState.error || "Security setup could not be checked."} onRetry={refreshSecurity} />
      : <SecurityLoadingScreen />;
  }

  if (session && securityState.status === "ready" && !securitySetupComplete) {
    return <SecuritySetupGate security={security} busy={securityBusy} error={securityState.error} onSetupPin={handleSetupPin} onAcceptRequest={handleAcceptRequest} onDeclineRequest={handleDeclineRequest} />;
  }

  if (session && securityState.status === "ready" && security?.recipientOnly) {
    return <RecipientInboxView session={session} security={security} busy={securityBusy} onSession={handleSession} onAcceptRequest={handleAcceptRequest} onDeclineRequest={handleDeclineRequest} />;
  }

  if (session && securitySetupComplete && emergencyRecovery) {
    return <EmergencyRecoveryScreen recovery={emergencyRecovery} alert={emergencyAlert} location={emergencyLocation} busy={securityBusy} error={lockError} onSubmitCode={handleRecoveryCode} onRetry={handleRecoveryRetry} />;
  }

  if (session && securitySetupComplete && !unlocked) {
    return <AppLockScreen onUnlock={handleUnlock} busy={securityBusy} error={lockError} />;
  }

  if (quickExit) {
    return <div className="quick-exit-screen"><div className="neutral-page"><button className="brand" type="button" onClick={() => setQuickExit(false)}><span className="brand-mark" aria-hidden="true"><span /><span /><span /></span><span className="brand-name">CaseSaathi</span></button><h1>Workspace paused.</h1><p className="lede">This screen is a neutral pause from the CaseSaathi workspace. It does not clear browser history, downloads, or cached content.</p><div className="neutral-note"><h2>Return when you are ready</h2><p>Your authenticated case records remain unchanged. Use the button below to return to the current workspace.</p><button className="button" type="button" onClick={() => setQuickExit(false)}>Return to CaseSaathi</button></div><p className="prototype-warning">Quick exit is a visual workspace control. It is not an operating-system privacy or emergency feature.</p></div></div>;
  }

  return (
    <div className={`app-shell ${discreetMode ? "discreet" : ""}`}>
       <NotificationUnreadSync canOperate={canOperate} accountKey={`${session?.user?.id || ""}:${session?.access_token || ""}`} onUnreadCountChange={setUnreadNotificationCount} />
       <Navigation activeView={activeView} onNavigate={navigate} onEmergency={openEmergencyConfirm} isAdmin={isAdmin} workspace={workspace} unreadCount={unreadNotificationCount} />
      <div className="main-area">
        <header className="topbar">
          <div className="breadcrumbs"><span className="breadcrumb-root">Workspace</span><span className="crumb-sep">/</span><span id="currentSection">{activeViewLabel}</span></div>
          <div className="topbar-actions"><span className="prototype-label"><span /> AUTHENTICATED WORKSPACE</span><a className="button secondary download-app-button" href={APK_DOWNLOAD_URL || undefined} aria-disabled={!APK_DOWNLOAD_URL} title={APK_DOWNLOAD_URL ? "Download the CaseSaathi Android app" : "Android APK hosting is not configured yet"} onClick={(event) => { if (!APK_DOWNLOAD_URL) event.preventDefault(); }}><Icon name="download" size={15} /><span>Download App</span></a><button className="quiet-button discreet-toggle" type="button" onClick={() => setDiscreetMode((value) => !value)}><Icon name="eye" size={15} /><span>{discreetMode ? "Discreet on" : "Discreet mode"}</span></button><button className="exit-button" type="button" onClick={() => setQuickExit(true)}><Icon name="external" size={15} /><span>Quick exit</span></button><AuthPanel session={session} loading={sessionLoading} onSession={handleSession} onNotice={setNotice} /></div>
        </header>
        <main className="page-content">
        <StatusNotice notice={notice} />
        {setupHint ? <div className="notice info">{setupHint}</div> : null}
        {workspaceState.status === "error" ? <div className="notice warning">Workspace data could not be loaded: {workspaceState.error}. <button className="button quiet" type="button" onClick={refreshWorkspace}>Try again</button></div> : null}
         {activeView === "dashboard" ? <DashboardView canOperate={canOperate} workspace={workspace} selectedCase={selectedCase} selectedCaseId={effectiveCaseId} onSelectCase={selectCase} onCreateCase={handleCreateCase} onNavigate={navigate} /> : null}
           {activeView === "inbox" ? <InboxView canOperate={canOperate} accountKey={`${session?.user?.id || ""}:${session?.access_token || ""}`} onUnreadCountChange={setUnreadNotificationCount} /> : null}
         {activeView === "evidence" ? <EvidenceVaultView canOperate={canOperate} workspace={workspace} selectedCaseId={effectiveCaseId} selectedCase={selectedCase} onSelectCase={selectCase} onNavigate={navigate} onCreateIncident={handleCreateIncident} onCreateTimeline={handleCreateTimeline} onUpload={handleUpload} onDownload={handleDownload} onDelete={handleDelete} onReconcile={handleReconcile} busy={busy} /> : null}
         {activeView === "timeline" ? <TimelineView workspace={workspace} selectedCaseId={effectiveCaseId} selectedCase={selectedCase} onSelectCase={selectCase} onNavigate={navigate} /> : null}
         {activeView === "safepath" ? <SafePathView onNavigate={navigate} canOperate={canOperate} /> : null}
         {activeView === "complaint" ? <ComplaintBuilderView workspace={workspace} selectedCaseId={effectiveCaseId} selectedCase={selectedCase} onSelectCase={selectCase} onNavigate={navigate} /> : null}
         {activeView === "trusted-circle" ? <TrustedCircleView security={security} busy={securityBusy} onInvite={handleInviteContact} onRevoke={handleRevokeContact} onAcceptRequest={handleAcceptRequest} onDeclineRequest={handleDeclineRequest} onSupport={handleSupportRequest} onSetLocationConsent={handleLocationConsent} onSetDiscoveryPreferences={handleSetDiscoveryPreferences} onRefresh={refreshSecurity} /> : null}
           {activeView === "privacy" ? <><PrivacyView session={session} canOperate={canOperate} security={security} /><TrustedCircleView embedded security={security} busy={securityBusy} onInvite={handleInviteContact} onRevoke={handleRevokeContact} onAcceptRequest={handleAcceptRequest} onDeclineRequest={handleDeclineRequest} onSupport={handleSupportRequest} onSetLocationConsent={handleLocationConsent} onSetDiscoveryPreferences={handleSetDiscoveryPreferences} onRefresh={refreshSecurity} /><NotificationPreferencesPanel canOperate={canOperate} accountKey={session?.user?.id || ""} /><PrivacyCommitments session={session} onDeleteAccount={handleDeleteAccount} busy={busy} /></> : null}
        {activeView === "storage-admin" ? <StorageAdminView storageStatus={storageStatus} storageState={storageState} onRefresh={refreshStorageStatus} onConnect={handleConnect} onDisconnect={handleDisconnect} busy={busy} /> : null}
        </main>
         <footer className="app-footer"><span>CaseSaathi assists. The user decides.</span><span>Protected case operations require authenticated backend services.</span></footer>
       </div>
       {showEmergencyConfirm ? <EmergencyConfirmation busy={securityBusy} trustedContactCount={security?.trustedContactCount || 0} locationPreview={emergencyPreview} onCancel={cancelEmergencyConfirm} onConfirm={handleEmergencyConfirm} /> : null}
     </div>
  );
}
