import { useEffect, useState } from "react";
import { acceptTrustedInvitation, getProfile, updateProfilePhone } from "./lib/api.js";
import { supabase, supabaseConfigured } from "./lib/supabase.js";
import { getInvitationTokenFromLocation, scrubInvitationUrl, TrustedContactChannelSummary } from "./notifications.jsx";
import { EmergencyOutcomeStatus } from "./emergencyLocationViews.jsx";

function SecurityField({ label, children, hint }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint ? <small>{hint}</small> : null}
    </label>
  );
}

function contactStatusBadge(contact) {
  if (contact?.status === "revoked" || contact?.state === "revoked") {
    return { label: "Revoked", className: "neutral" };
  }
  if (contact?.recipientLinked || contact?.state === "linked") {
    return { label: "Linked", className: "green" };
  }
  if (contact?.state === "pending_request" || contact?.recipientMatched) {
    return { label: "Pending request", className: "amber" };
  }
  return { label: "Invited", className: "amber" };
}

function contactPhoneCopy(contact) {
  if (!contact?.phone) return "No phone number provided";
  if (contact.phoneVerified) return `${contact.phone} (verified)`;
  return `${contact.phone} (unverified contact info)`;
}

export function SecurityLoadingScreen() {
  return (
    <div className="lock-screen">
      <div className="neutral-page">
        <div className="brand" aria-label="CaseSaathi"><span className="brand-mark" aria-hidden="true"><span /><span /><span /></span><span className="brand-name">CaseSaathi</span></div>
        <div className="panel pad"><p className="eyebrow">PRIVATE WORKSPACE</p><h1>Checking security setup…</h1><p className="lede">Private records remain unavailable until the server confirms your app lock state.</p></div>
      </div>
    </div>
  );
}

export function SecurityErrorScreen({ message, onRetry }) {
  return (
    <div className="lock-screen">
      <div className="neutral-page">
        <div className="brand" aria-label="CaseSaathi"><span className="brand-mark" aria-hidden="true"><span /><span /><span /></span><span className="brand-name">CaseSaathi</span></div>
        <div className="panel pad"><p className="eyebrow">PRIVATE WORKSPACE</p><h1>Security setup unavailable</h1><p className="lede">Private records stay unavailable until the authenticated security service can be checked.</p><div className="notice error" role="alert">{message}</div><button className="button" type="button" onClick={onRetry}>Try again</button></div>
      </div>
    </div>
  );
}

export function AppLockScreen({ onUnlock, busy, error }) {
  const [pin, setPin] = useState("");

  async function submit(event) {
    event.preventDefault();
    if (!/^\d{6}$/.test(pin)) return;
    const unlocked = await onUnlock(pin);
    if (unlocked) setPin("");
  }

  return (
    <div className="lock-screen">
      <div className="neutral-page lock-card">
        <div className="brand" aria-label="CaseSaathi"><span className="brand-mark" aria-hidden="true"><span /><span /><span /></span><span className="brand-name">CaseSaathi</span></div>
        <div className="panel pad">
          <h1>App is locked.</h1>
          <form onSubmit={submit}>
            <SecurityField label="Six-digit PIN" hint="Your PIN is checked by the authenticated security service.">
              <input autoFocus required inputMode="numeric" pattern="[0-9]{6}" maxLength="6" autoComplete="off" type="password" value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, "").slice(0, 6))} disabled={busy} />
            </SecurityField>
            {error ? <div className="notice error" role="alert">{error}</div> : null}
            <button className="button" disabled={busy || pin.length !== 6} type="submit">{busy ? "Checking…" : "Unlock"}</button>
          </form>
        </div>
      </div>
    </div>
  );
}

export function EmergencyRecoveryScreen({ recovery, alert = null, location = null, busy, error, onSubmitCode, onRetry }) {
  const [code, setCode] = useState("");
  const status = recovery?.status || "delivery_failed";
  const canEnterCode = ["code_sent", "invalid"].includes(status);
  const message = recovery?.message || "The app remains locked while recovery status is checked.";

  async function submit(event) {
    event.preventDefault();
    if (!/^\d{8}$/.test(code) || !onSubmitCode) return;
    const result = await onSubmitCode(code);
    if (result?.status === "success") setCode("");
  }

  return (
    <div className="lock-screen">
      <div className="neutral-page lock-card">
        <div className="brand" aria-label="CaseSaathi"><span className="brand-mark" aria-hidden="true"><span /><span /><span /></span><span className="brand-name">CaseSaathi</span></div>
        <div className="panel pad">
          <p className="eyebrow">EMERGENCY LOCKDOWN / RECOVERY</p>
          <h1>App remains locked.</h1>
          <p className="lede">Lockdown protects the current app session. It does not contact emergency services or grant a Trusted Circle contact access to your records.</p>
          <div className={`notice ${status === "code_sent" ? "info" : status === "success" ? "success" : "warning"}`} role="status">{message}</div>
          <EmergencyOutcomeStatus alert={alert} location={location} />
          {recovery?.errorCode ? <p className="microcopy">Recovery status: {recovery.errorCode}</p> : null}
          {canEnterCode ? (
            <form onSubmit={submit}>
              <SecurityField label="Eight-digit recovery code" hint="Enter the code received by the eligible Trusted Circle contact. The code is single-use and only unlocks this emergency lock state.">
                <input autoFocus required inputMode="numeric" pattern="[0-9]{8}" maxLength="8" autoComplete="off" type="password" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 8))} disabled={busy} />
              </SecurityField>
              {error ? <div className="notice error" role="alert">{error}</div> : null}
              <button className="button" disabled={busy || code.length !== 8} type="submit">{busy ? "Checking…" : "Recover this lock state"}</button>
            </form>
          ) : null}
          {!canEnterCode && status !== "success" ? <p className="microcopy">{status === "no_eligible_recovery_contact" ? "No eligible recovery contact is configured. You can use the normal app PIN after the emergency lockout period, then add a linked Trusted Circle contact if you want this recovery option." : "The normal app PIN remains the safe fallback after the emergency lockout period. Delivery failures do not unlock the app automatically."}</p> : null}
          {onRetry && recovery?.retryable ? <button className="button secondary" type="button" onClick={onRetry} disabled={busy}>{busy ? "Requesting…" : "Try recovery delivery again"}</button> : null}
        </div>
      </div>
    </div>
  );
}

export function ProfilePersonalInformation({ canOperate = false, initialProfile = null, onProfileChanged }) {
  const [profile, setProfile] = useState(initialProfile);
  const [phoneInput, setPhoneInput] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [state, setState] = useState({ status: "idle", error: null, message: "" });
  const [busy, setBusy] = useState(false);

  async function load(reveal = false) {
    if (!canOperate) return;
    setBusy(true);
    setState({ status: "loading", error: null, message: "" });
    try {
      const next = await getProfile({ reveal });
      setProfile(next);
      setRevealed(next?.revealed === true);
      setState({ status: "ready", error: null, message: "" });
    } catch (error) {
      setState({ status: "error", error: error?.message || "Profile information could not be loaded.", message: "" });
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!canOperate) {
      setProfile(initialProfile || null);
      setRevealed(false);
      setState({ status: "idle", error: null, message: "" });
      return;
    }
    void load(false);
    // The profile is intentionally refreshed only when the authenticated,
    // unlocked account changes; reveal remains an explicit user action.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canOperate]);

  async function save(event) {
    event.preventDefault();
    if (!canOperate || busy) return;
    setBusy(true);
    setState({ status: "saving", error: null, message: "" });
    try {
      const next = await updateProfilePhone(phoneInput);
      setProfile(next);
      setPhoneInput("");
      setRevealed(false);
      setState({ status: "ready", error: null, message: phoneInput.trim() ? "Your phone number was saved as unverified profile information." : "Your saved phone number was removed." });
      onProfileChanged?.(next);
    } catch (error) {
      setState({ status: "error", error: error?.message || "The profile phone number could not be saved.", message: "" });
    } finally {
      setBusy(false);
    }
  }

  const phoneStatus = profile?.phoneStatus === "verified" ? "Verified" : profile?.phoneStatus === "unverified" ? "Unverified" : "Not added";
  const displayedPhone = revealed ? profile?.phone : profile?.maskedPhone || profile?.phone;

  return (
    <section className="panel pad" id="profile-personal-information">
      <div className="panel-header">
        <div>
          <p className="eyebrow">PROFILE / PERSONAL INFORMATION</p>
          <h2>Your phone number</h2>
          <div className="panel-subtitle">This number belongs only to your signed-in profile. Saving a number does not verify ownership.</div>
        </div>
        <span className={`status ${phoneStatus === "Verified" ? "green" : phoneStatus === "Unverified" ? "amber" : "neutral"}`}>{phoneStatus}</span>
      </div>
      {!canOperate ? <div className="empty-state">Unlock the app to view or update personal information.</div> : profile?.phoneFieldsAvailable === false ? (
        <div className="notice warning" role="alert">Phone profile storage is not available in this deployment yet. Apply migration <code>202610250015_emergency_recovery.sql</code> before saving a number.</div>
      ) : (
        <>
          <div className="settings-row">
            <div>
              <strong>{displayedPhone || "No phone number saved"}</strong>
              <p>{phoneStatus === "Not added" ? "No number is associated with this profile." : phoneStatus === "Verified" ? "Phone ownership was verified by a supported verification flow." : "Saved as profile information; ownership has not been verified."}</p>
            </div>
            {profile?.phone ? <button className="button secondary small" type="button" onClick={() => void load(!revealed)} disabled={busy}>{revealed ? "Hide number" : "Reveal number"}</button> : null}
          </div>
          {state.error ? <div className="notice error" role="alert">{state.error}</div> : null}
          {state.message ? <div className="notice success" role="status">{state.message}</div> : null}
          <form onSubmit={save}>
            <SecurityField label="Add or update phone number" hint="Use international format such as +919876543210. Leave blank to remove the saved number.">
              <input inputMode="tel" autoComplete="tel" value={phoneInput} onChange={(event) => { setPhoneInput(event.target.value); setState((current) => ({ ...current, error: null, message: "" })); }} disabled={busy} placeholder="+919876543210" />
            </SecurityField>
            <button className="button" type="submit" disabled={busy}>{busy ? "Saving…" : "Save phone number"}</button>
          </form>
        </>
      )}
    </section>
  );
}

export function IncomingTrustedRequestsPanel({ requests = [], busy = false, onAccept, onDecline }) {
  if (!requests.length) return null;
  return (
    <section className="panel pad" style={{ marginTop: 15 }}>
      <div className="panel-header">
        <div>
          <p className="eyebrow">INCOMING REQUESTS</p>
          <h2>Trusted Circle requests for your account</h2>
          <div className="panel-subtitle">Explicitly accept a request while signed in to your own CaseSaathi account to receive event-specific in-app emergency notifications. Accepting never exposes your private workspace.</div>
        </div>
      </div>
      <div className="security-contact-list">
        {requests.map((request) => (
          <div className="settings-row" key={request.id}>
            <div>
              <strong>{request.name || "Trusted Circle contact"}</strong>
              <p>{request.relationship || "Trusted Circle request"} · {request.recipientLinked ? "Active and linked to your account" : "Awaiting your explicit acceptance"}</p>
            </div>
            <div className="admin-row-actions">
              <span className={`status ${request.recipientLinked ? "green" : "amber"}`}>{request.recipientLinked ? "Linked" : "Pending"}</span>
              {!request.recipientLinked && onAccept ? (
                <button className="button small" type="button" disabled={busy} onClick={() => onAccept(request.id)}>Accept</button>
              ) : null}
              {onDecline ? (
                <button className="button danger small" type="button" disabled={busy} onClick={() => onDecline(request.id)}>{request.recipientLinked ? "Leave" : "Decline"}</button>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function SecuritySetupGate({ security, busy, error, onSetupPin, onAcceptRequest, onDeclineRequest }) {
  const [pin, setPin] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [phone, setPhone] = useState("");
  const [locationConsent, setLocationConsent] = useState(false);
  const [notice, setNotice] = useState(null);
  const [formBusy, setFormBusy] = useState(false);

  async function setup(event) {
    event.preventDefault();
    if (!/^\d{6}$/.test(pin) || !/^\d{6}$/.test(confirmation)) {
      setNotice({ type: "error", message: "Use exactly six numeric digits for the PIN and confirmation." });
      return;
    }
    if (pin !== confirmation) {
      setNotice({ type: "error", message: "PIN confirmation does not match." });
      return;
    }
    setFormBusy(true);
    setNotice(null);
    await onSetupPin({ pin, confirmation, phone, locationConsent });
    setFormBusy(false);
    setPin("");
    setConfirmation("");
    setPhone("");
  }

  return (
    <div className="lock-screen">
      <div className="neutral-page security-setup-page">
        <div className="brand" aria-label="CaseSaathi"><span className="brand-mark" aria-hidden="true"><span /><span /><span /></span><span className="brand-name">CaseSaathi</span></div>
        <div className="page-heading">
          <div>
            <p className="eyebrow">PRIVATE WORKSPACE / APP LOCK SETUP</p>
            <h1>Configure your six-digit app PIN.</h1>
            <p className="lede">Your six-digit app PIN protects your private workspace. Trusted Circle contacts are optional and can be configured later in Settings → Security → Trusted Circle.</p>
          </div>
        </div>
        {error ? <div className="notice error" role="alert">{error}</div> : null}
        {notice ? <div className={`notice ${notice.type}`} role={notice.type === "error" ? "alert" : "status"}>{notice.message}</div> : null}
        <section className="panel pad">
          <div className="panel-header">
            <div>
              <p className="eyebrow">APP LOCK</p>
              <h2>Create your six-digit PIN</h2>
              <div className="panel-subtitle">This PIN is separate from your passwordless Supabase sign-in session. Once saved, your normal workspace unlocks immediately without requiring a Trusted Circle invitation.</div>
            </div>
          </div>
          <form onSubmit={setup}>
            <div className="grid two">
              <SecurityField label="Six-digit PIN">
                <input required inputMode="numeric" pattern="[0-9]{6}" maxLength="6" autoComplete="new-password" type="password" value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, "").slice(0, 6))} disabled={busy || formBusy} />
              </SecurityField>
              <SecurityField label="Confirm PIN">
                <input required inputMode="numeric" pattern="[0-9]{6}" maxLength="6" autoComplete="new-password" type="password" value={confirmation} onChange={(event) => setConfirmation(event.target.value.replace(/\D/g, "").slice(0, 6))} disabled={busy || formBusy} />
              </SecurityField>
            </div>
            <SecurityField label="Phone number (optional registration profile)" hint="Use an international number such as +919876543210. It is saved as unverified contact information unless a separate verification flow succeeds. You can skip this field.">
              <input inputMode="tel" autoComplete="tel" value={phone} onChange={(event) => setPhone(event.target.value)} disabled={busy || formBusy} placeholder="+919876543210 (optional)" />
            </SecurityField>
            <label className="consent-line">
              <input type="checkbox" checked={locationConsent} onChange={(event) => setLocationConsent(event.target.checked)} disabled={busy || formBusy} />
              <span>
                <strong>Allow a one-time location request if an app-lock emergency occurs.</strong>
                <small>No continuous tracking is used. A location is requested only at the emergency moment and is marked unavailable when no fix or permission exists.</small>
              </span>
            </label>
            <button className="button" disabled={busy || formBusy || pin.length !== 6 || confirmation.length !== 6} type="submit">{busy || formBusy ? "Saving…" : "Save PIN and open workspace"}</button>
          </form>
        </section>
        <IncomingTrustedRequestsPanel
          requests={security?.incomingRequests || []}
          busy={busy || formBusy}
          onAccept={onAcceptRequest}
          onDecline={onDeclineRequest}
        />
      </div>
    </div>
  );
}

export function TrustedCircleView({
  security,
  busy,
  onInvite,
  onRevoke,
  onAcceptRequest,
  onDeclineRequest,
  onSetLocationConsent,
  onSetDiscoveryPreferences,
  onRefresh,
  embedded = false,
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [relationship, setRelationship] = useState("");
  const [discoveryPhone, setDiscoveryPhone] = useState("");
  const [notice, setNotice] = useState(null);
  const [formBusy, setFormBusy] = useState(false);
  const [invitationUrl, setInvitationUrl] = useState("");

  const contacts = security?.contacts || [];
  const incomingRequests = security?.incomingRequests || [];
  const eligible = contacts.filter((contact) => contact.status === "accepted" && contact.recipientLinked === true);
  const emailDelivery = security?.emailDelivery || { available: false, reason: "email_provider_not_configured" };
  const discovery = security?.discoveryPreferences || {
    discoverableByEmail: true,
    discoverableByPhone: false,
    discoveryPhone: null,
  };

  async function invite(event) {
    event.preventDefault();
    if (!name.trim() || (!email.trim() && !phone.trim())) {
      setNotice({ type: "error", message: "Enter a display name and an email address (or an international phone number to check for a discoverable account)." });
      return;
    }
    setFormBusy(true);
    setNotice(null);
    setInvitationUrl("");
    const result = await onInvite({
      name: name.trim(),
      email: email.trim(),
      phone: phone.trim(),
      relationship: relationship.trim(),
    });
    setFormBusy(false);
    if (!result) return;

    if (result.status === "error") {
      setNotice({ type: "error", message: result.message || "The Trusted Circle contact could not be saved." });
      return;
    }

    if (result.status === "email_fallback_required") {
      setNotice({
        type: "warning",
        message: result.message || "No matching discoverable CaseSaathi account was found for that phone number. Enter an email address to send an invitation email instead. No SMS was sent.",
      });
      return;
    }

    if (result.status === "in_app_request_created") {
      setNotice({
        type: "success",
        message: result.message || "Pending in-app Trusted Circle request created. The recipient must sign in and explicitly accept the request before notifications are enabled.",
      });
      setName("");
      setEmail("");
      setPhone("");
      setRelationship("");
      return;
    }

    if (result.invitationUrl) {
      setInvitationUrl(result.invitationUrl);
    }

    if (result.delivery?.status === "sent") {
      setNotice({
        type: "success",
        message: result.message || "Trusted Circle invitation email sent. The contact becomes eligible only after they authenticate and accept.",
      });
      setName("");
      setEmail("");
      setPhone("");
      setRelationship("");
    } else {
      setNotice({
        type: "warning",
        message: result.message || result.delivery?.message || "The invitation was recorded, but email delivery is not configured on the server. No email was sent.",
      });
      setName("");
      setEmail("");
      setPhone("");
      setRelationship("");
    }
  }

  async function savePhoneDiscovery(event) {
    event.preventDefault();
    if (!onSetDiscoveryPreferences) return;
    setFormBusy(true);
    setNotice(null);
    const result = await onSetDiscoveryPreferences({
      discoverableByEmail: discovery.discoverableByEmail,
      discoverableByPhone: Boolean(discoveryPhone.trim()),
      discoveryPhone: discoveryPhone.trim(),
    });
    setFormBusy(false);
    if (result?.status !== "error") setDiscoveryPhone("");
    setNotice(result?.status === "error"
      ? { type: "error", message: result.message || "Discovery preferences could not be saved." }
      : { type: "success", message: "Discovery preferences updated. Phone numbers remain unverified contact information." });
  }

  return (
    <>
      {!embedded ? (
        <section className="page-heading">
          <div>
            <p className="eyebrow">SETTINGS / SECURITY</p>
            <h1>Trusted Circle (Optional)</h1>
            <p className="lede">Trusted Circle is optional. When configured, eligible linked CaseSaathi accounts receive event-specific in-app notifications if an app-lock or manual emergency occurs. Contacts never receive access to your account, cases, incidents, timeline, or Evidence Vault.</p>
          </div>
          <div className="heading-actions">
            <button className="button secondary" type="button" onClick={onRefresh} disabled={busy || formBusy}>Refresh status</button>
          </div>
        </section>
      ) : (
        <section className="panel pad" id="trusted-circle-settings" style={{ marginTop: 15 }}>
          <div className="panel-header">
            <div>
              <p className="eyebrow">SECURITY / TRUSTED CIRCLE (OPTIONAL)</p>
              <h2>Trusted Circle</h2>
              <div className="panel-subtitle">Trusted Circle is optional—you can use CaseSaathi with only your six-digit app PIN. If you choose to add contacts, linked recipients receive event-specific in-app emergency notifications in their own CaseSaathi inbox without any access to your private records.</div>
            </div>
            <button className="button secondary small" type="button" onClick={onRefresh} disabled={busy || formBusy}>Refresh</button>
          </div>
          <p className="microcopy">
            {eligible.length
              ? `${eligible.length} linked contact${eligible.length === 1 ? " is" : "s are"} currently active for in-app emergency notifications.`
              : "No linked contacts are active. If an emergency occurs without a linked contact, CaseSaathi records the event honestly on the server and locks the app without claiming any recipient was notified."}
          </p>
        </section>
      )}
      {notice ? <div className={`notice ${notice.type}`} role={notice.type === "error" ? "alert" : "status"}>{notice.message}</div> : null}
      <div className="grid two" style={{ marginTop: embedded ? 15 : 0 }}>
        <section className="panel pad">
          <div className="panel-header">
            <div>
              <p className="eyebrow">CONTACTS</p>
              <h2>Trusted Circle contacts</h2>
              <div className="panel-subtitle">Each contact shows its relationship status (Linked, Pending request, Invited, or Revoked) and phone verification state separately.</div>
            </div>
          </div>
          {contacts.length ? (
            <div className="security-contact-list">
              {contacts.map((contact) => {
                const badge = contactStatusBadge(contact);
                return (
                  <div className="settings-row" key={contact.id}>
                    <div>
                      <strong>{contact.name}</strong>
                      <p>
                        {contact.relationship || "Trusted contact"}
                        {contact.email ? ` · ${contact.email}` : ""}
                        {` · ${contactPhoneCopy(contact)}`}
                      </p>
                      <TrustedContactChannelSummary contact={contact} />
                    </div>
                    <div className="admin-row-actions">
                      <span className={`status ${badge.className}`}>{badge.label}</span>
                      {contact.status !== "revoked" ? (
                        <button
                          className="button danger small"
                          type="button"
                          disabled={busy || formBusy}
                          onClick={async () => {
                            if (window.confirm(`Revoke ${contact.name} from your Trusted Circle?`)) {
                              await onRevoke(contact.id);
                            }
                          }}
                        >
                          Revoke
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="microcopy">No Trusted Circle contacts added yet. Your workspace remains fully usable without any contacts.</p>
          )}
        </section>
        <section className="panel pad">
          <div className="panel-header">
            <div>
              <p className="eyebrow">ADD CONTACT</p>
              <h2>Add a Trusted Circle contact</h2>
              <div className="panel-subtitle">If the email or discoverable phone matches an eligible CaseSaathi account, CaseSaathi creates a pending in-app request that the recipient must accept. Otherwise, CaseSaathi sends an invitation email when email delivery is configured.</div>
            </div>
          </div>
          <form onSubmit={invite}>
            <div className="grid two">
              <SecurityField label="Display name">
                <input required maxLength="120" value={name} onChange={(event) => setName(event.target.value)} disabled={busy || formBusy} placeholder="Someone you trust" />
              </SecurityField>
              <SecurityField label="Relationship (optional)">
                <input maxLength="120" value={relationship} onChange={(event) => setRelationship(event.target.value)} disabled={busy || formBusy} placeholder="Friend, family, advocate" />
              </SecurityField>
            </div>
            <SecurityField label="Email address" hint="Primary identity and invitation channel. Required to send an email invitation when no discoverable account matches.">
              <input type="email" maxLength="254" value={email} onChange={(event) => setEmail(event.target.value)} disabled={busy || formBusy} placeholder="contact@example.com" />
            </SecurityField>
            <SecurityField label="Phone number (optional, saved as unverified)" hint="Normalized international format (e.g. +919876543210). Stored as unverified contact info; no SMS or OTP is sent in this phase.">
              <input inputMode="tel" value={phone} onChange={(event) => setPhone(event.target.value)} disabled={busy || formBusy} placeholder="+919876543210 (optional)" />
            </SecurityField>
            <button className="button" disabled={busy || formBusy || !name.trim() || (!email.trim() && !phone.trim())} type="submit">
              {formBusy ? "Saving…" : "Send request or invitation"}
            </button>
          </form>
          {!emailDelivery.available ? (
            <p className="microcopy" style={{ marginTop: 10 }}>
              Email provider status: not configured ({emailDelivery.reason || "email_provider_not_configured"}). Existing CaseSaathi accounts still receive in-app requests immediately; for non-users, CaseSaathi will generate an expiring invitation link without claiming an email was sent.
            </p>
          ) : null}
          {invitationUrl ? (
            <div className="invitation-link-panel">
              <strong>Expiring invitation link</strong>
              <p>Only the intended recipient email can accept this invitation after authenticating in CaseSaathi. It never grants access to your private records.</p>
              <div className="copy-row">
                <input aria-label="Private invitation link" readOnly value={invitationUrl} />
                <button
                  className="button secondary small"
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(invitationUrl);
                    setNotice({ type: "success", message: "Invitation link copied." });
                  }}
                >
                  Copy
                </button>
              </div>
            </div>
          ) : null}
        </section>
      </div>
      <IncomingTrustedRequestsPanel
        requests={incomingRequests}
        busy={busy || formBusy}
        onAccept={onAcceptRequest}
        onDecline={onDeclineRequest}
      />
      <div className="grid two" style={{ marginTop: 15 }}>
        <section className="panel pad">
          <div className="panel-header">
            <div>
              <p className="eyebrow">DISCOVERY OPT-IN</p>
              <h2>Account matching preferences</h2>
              <div className="panel-subtitle">Control whether other authenticated CaseSaathi users can send you a pending in-app Trusted Circle request when they enter your email or unverified phone number.</div>
            </div>
          </div>
          <div className="settings-row">
            <div>
              <strong>Allow in-app requests by verified email</strong>
              <p>{discovery.discoverableByEmail ? "Enabled. Other CaseSaathi users who enter your email can create a pending in-app request for you to review." : "Disabled. Other users cannot match your account by email."}</p>
            </div>
            <button
              className="switch"
              role="switch"
              aria-checked={discovery.discoverableByEmail === true}
              onClick={() => onSetDiscoveryPreferences?.({ discoverableByEmail: !discovery.discoverableByEmail })}
              disabled={busy || formBusy || !onSetDiscoveryPreferences}
              aria-label="Toggle email discovery opt-in"
            >
              <span />
            </button>
          </div>
          <form onSubmit={savePhoneDiscovery} style={{ marginTop: 12 }}>
            <SecurityField
              label="Optional discovery phone (unverified)"
              hint={discovery.discoveryPhone ? `Current unverified discovery phone: ${discovery.discoveryPhone} (${discovery.discoverableByPhone ? "opt-in enabled" : "disabled"}). Matching never verifies phone ownership.` : "Enter an international phone number if you want to opt into in-app request matching by phone. Saved as unverified."}
            >
              <input inputMode="tel" value={discoveryPhone} onChange={(event) => setDiscoveryPhone(event.target.value)} disabled={busy || formBusy || !onSetDiscoveryPreferences} placeholder="+919876543210 (leave blank to clear)" />
            </SecurityField>
            {onSetDiscoveryPreferences ? (
              <button className="button secondary small" type="submit" disabled={busy || formBusy}>Save phone discovery preference</button>
            ) : null}
          </form>
        </section>
        <section className="panel pad">
          <div className="panel-header">
            <div>
              <p className="eyebrow">LOCATION CONSENT &amp; DELIVERY</p>
              <h2>One-time emergency location</h2>
              <div className="panel-subtitle">Controls whether CaseSaathi may request one location snapshot after an emergency lockout or manual emergency. No SMS, WhatsApp, or push delivery is used in this phase.</div>
            </div>
          </div>
          <div className="settings-row">
            <div>
              <strong>Allow a location request at emergency time</strong>
              <p>{security?.locationConsent ? "Enabled. A location is requested only at the emergency moment and marked unavailable when no fix or permission exists." : "Disabled. Emergency events will not request a location."}</p>
            </div>
            <button
              className="switch"
              role="switch"
              aria-checked={security?.locationConsent === true}
              onClick={() => onSetLocationConsent?.(security?.locationConsent !== true)}
              disabled={busy || formBusy}
              aria-label="Toggle emergency location consent"
            >
              <span />
            </button>
          </div>
          <p className="microcopy" style={{ marginTop: 10 }}>
            {eligible.length
              ? `${eligible.length} linked recipient${eligible.length === 1 ? " is" : "s are"} eligible for future in-app emergency notifications.`
              : "No linked recipients are configured. Emergency events are still recorded for your account without notifying any recipient."}
          </p>
        </section>
      </div>
    </>
  );
}

export function TrustedInvitationAcceptView() {
  const [token] = useState(() => getInvitationTokenFromLocation());
  const [session, setSession] = useState(null);
  const [email, setEmail] = useState("");
  const [state, setState] = useState({ status: "idle", message: "" });

  useEffect(() => {
    if (!supabase) return undefined;
    let mounted = true;
    void supabase.auth.getSession().then(({ data }) => {
      if (mounted) setSession(data.session);
    });
    const subscription = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (mounted) setSession(nextSession);
    });
    return () => {
      mounted = false;
      subscription.data.subscription.unsubscribe();
    };
  }, [token]);

  async function signIn(event) {
    event.preventDefault();
    if (!supabase || !email.trim()) return;
    setState({ status: "requesting", message: "" });
    try {
      const emailRedirectTo = typeof window !== "undefined" ? window.location.href : undefined;
      const { error } = await supabase.auth.signInWithOtp({
        email: email.trim(),
        options: emailRedirectTo ? { emailRedirectTo } : undefined,
      });
      if (error) throw error;
      setState({
        status: "code_requested",
        message: "Check your email for the passwordless CaseSaathi sign-in link. Opening that link will return you here so you can accept this Trusted Circle invitation.",
      });
    } catch (error) {
      setState({ status: "error", message: error.message || "The sign-in link could not be requested." });
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (!token || !session) return;
    setState({ status: "loading", message: "" });
    try {
      const result = await acceptTrustedInvitation({ token });
      scrubInvitationUrl();
      setState({ status: "success", message: result.message || "Your CaseSaathi account is now linked to this invitation." });
    } catch (error) {
      setState({ status: "error", message: error.message || "The invitation could not be verified." });
    }
  }

  return (
    <div className="lock-screen">
      <div className="neutral-page">
        <div className="brand" aria-label="CaseSaathi"><span className="brand-mark" aria-hidden="true"><span /><span /><span /></span><span className="brand-name">CaseSaathi</span></div>
        <section className="panel pad">
          <p className="eyebrow">TRUSTED CIRCLE INVITATION</p>
          <h1>Link your CaseSaathi account</h1>
          <p className="lede">This invitation links your authenticated CaseSaathi account to a Trusted Circle contact for event-specific in-app emergency notifications. Acceptance is bound to your verified email identity and never grants access to the owner's case records or Evidence Vault.</p>
          {!token ? (
            <div className="notice error" role="alert">This invitation link is missing its one-time token.</div>
          ) : state.status === "success" ? (
            <div className="notice success" role="status">{state.message}</div>
          ) : !session ? (
            <form onSubmit={signIn}>
              <SecurityField label="Your invited email address" hint="Sign in or create your passwordless CaseSaathi account using the exact email address that received this invitation.">
                <input required type="email" value={email} onChange={(event) => setEmail(event.target.value)} disabled={!supabaseConfigured || state.status === "requesting"} placeholder="you@example.com" />
              </SecurityField>
              {state.status === "error" ? <div className="notice error" role="alert">{state.message}</div> : null}
              {state.status === "code_requested" ? <div className="notice info" role="status">{state.message}</div> : null}
              <button className="button" disabled={!supabaseConfigured || state.status === "requesting" || !email.trim()} type="submit">
                {state.status === "requesting" ? "Sending magic link…" : "Send sign-in / sign-up link"}
              </button>
            </form>
          ) : (
            <form onSubmit={submit}>
              <p className="microcopy" style={{ marginBottom: 12 }}>
                Signed in as <strong>{session.user?.email || "authenticated account"}</strong>. Forwarded invitations cannot be linked to a different email address.
              </p>
              {state.status === "error" ? <div className="notice error" role="alert">{state.message}</div> : null}
              <div className="action-row">
                <button className="button" disabled={state.status === "loading"} type="submit">{state.status === "loading" ? "Linking…" : "Accept invitation"}</button>
                <button className="button secondary" type="button" disabled={state.status === "loading"} onClick={() => void supabase?.auth.signOut()}>Use a different email</button>
              </div>
            </form>
          )}
        </section>
      </div>
    </div>
  );
}
