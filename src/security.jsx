import { useEffect, useState } from "react";
import { acceptTrustedInvitation } from "./lib/api.js";
import { supabase, supabaseConfigured } from "./lib/supabase.js";
import { getInvitationTokenFromLocation, scrubInvitationUrl, TrustedContactChannelSummary } from "./notifications.jsx";

function SecurityField({ label, children, hint }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint ? <small>{hint}</small> : null}
    </label>
  );
}

export function SecurityLoadingScreen() {
  return (
    <div className="lock-screen">
      <div className="neutral-page">
        <div className="brand" aria-label="Zenom"><span className="brand-mark" aria-hidden="true"><span /><span /><span /></span><span className="brand-name">zenom</span></div>
        <div className="panel pad"><p className="eyebrow">PRIVATE WORKSPACE</p><h1>Checking security setup…</h1><p className="lede">Private records remain unavailable until the server confirms the app lock and Trusted Circle state.</p></div>
      </div>
    </div>
  );
}

export function SecurityErrorScreen({ message, onRetry }) {
  return (
    <div className="lock-screen">
      <div className="neutral-page">
        <div className="brand" aria-label="Zenom"><span className="brand-mark" aria-hidden="true"><span /><span /><span /></span><span className="brand-name">zenom</span></div>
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
        <div className="brand" aria-label="Zenom"><span className="brand-mark" aria-hidden="true"><span /><span /><span /></span><span className="brand-name">zenom</span></div>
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

export function SecuritySetupGate({ security, busy, error, onSetupPin, onInvite, onRefresh }) {
  const [pin, setPin] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [locationConsent, setLocationConsent] = useState(false);
  const [name, setName] = useState("");
  const [relationship, setRelationship] = useState("");
  const [phone, setPhone] = useState("");
  const [notice, setNotice] = useState(null);
  const [formBusy, setFormBusy] = useState(false);
  const [invitationUrl, setInvitationUrl] = useState("");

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
    await onSetupPin({ pin, confirmation, locationConsent });
    setFormBusy(false);
    setPin("");
    setConfirmation("");
  }

  async function invite(event) {
    event.preventDefault();
    setFormBusy(true);
    setNotice(null);
    const result = await onInvite({ name, relationship, phone });
    setFormBusy(false);
    if (result?.invitationUrl) {
      setInvitationUrl(result.invitationUrl);
      setNotice({ type: "success", message: "Invitation created. Share the private link directly with this contact. No automatic message was sent." });
      setName("");
      setRelationship("");
      setPhone("");
    } else if (result?.delivery?.errorCode === "manual_share_required" || result?.delivery?.status === "queued") {
      setNotice({ type: "success", message: "Invitation created. Share the private link shown by your security service directly with this contact." });
    } else if (result) {
      setNotice({ type: "warning", message: "The invitation was recorded, but no delivery was claimed. Share the invitation link from your security service if available." });
    }
  }

  const contacts = security?.contacts || [];
  const canUseWorkspace = security?.trustedContactCount > 0;
  return (
    <div className="lock-screen">
      <div className="neutral-page security-setup-page">
        <div className="brand" aria-label="Zenom"><span className="brand-mark" aria-hidden="true"><span /><span /><span /></span><span className="brand-name">zenom</span></div>
         <div className="page-heading"><div><p className="eyebrow">PRIVATE WORKSPACE / REQUIRED SETUP</p><h1>Set up your safety boundary.</h1><p className="lede">Before private records can load, create a six-digit app PIN and link at least one Trusted Circle member to their own authenticated Zenom account.</p></div></div>
        {error ? <div className="notice error" role="alert">{error}</div> : null}
        {notice ? <div className={`notice ${notice.type}`} role={notice.type === "error" ? "alert" : "status"}>{notice.message}</div> : null}
        {!security?.pinConfigured ? (
          <section className="panel pad">
            <div className="panel-header"><div><p className="eyebrow">01 / APP LOCK</p><h2>Create your six-digit PIN</h2><div className="panel-subtitle">This is separate from your Supabase sign-in session. The PIN verifier is stored server-side as a salted, deliberately expensive hash.</div></div></div>
            <form onSubmit={setup}>
              <div className="grid two"><SecurityField label="Six-digit PIN"><input required inputMode="numeric" pattern="[0-9]{6}" maxLength="6" autoComplete="new-password" type="password" value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, "").slice(0, 6))} disabled={formBusy} /></SecurityField><SecurityField label="Confirm PIN"><input required inputMode="numeric" pattern="[0-9]{6}" maxLength="6" autoComplete="new-password" type="password" value={confirmation} onChange={(event) => setConfirmation(event.target.value.replace(/\D/g, "").slice(0, 6))} disabled={formBusy} /></SecurityField></div>
              <label className="consent-line"><input type="checkbox" checked={locationConsent} onChange={(event) => setLocationConsent(event.target.checked)} disabled={formBusy} /><span><strong>Allow a one-time location request if an app-lock emergency occurs.</strong><small>No continuous tracking is used. A location is requested only at the emergency moment and is marked unavailable when no fix or permission exists.</small></span></label>
              <button className="button" disabled={formBusy || pin.length !== 6 || confirmation.length !== 6} type="submit">{formBusy ? "Saving…" : "Save PIN and continue"}</button>
            </form>
          </section>
        ) : (
          <section className="panel pad">
             <div className="panel-header"><div><p className="eyebrow">02 / TRUSTED CIRCLE</p><h2>Invite at least one trusted contact</h2><div className="panel-subtitle">A contact must authenticate their own Zenom account and accept the private invitation. They never receive account or Evidence Vault access.</div></div><button className="button secondary small" type="button" onClick={onRefresh} disabled={formBusy}>Refresh</button></div>
            <form onSubmit={invite}>
              <div className="grid two"><SecurityField label="Name"><input required maxLength="120" value={name} onChange={(event) => setName(event.target.value)} disabled={formBusy} placeholder="Someone you trust" /></SecurityField><SecurityField label="Relationship (optional)"><input maxLength="120" value={relationship} onChange={(event) => setRelationship(event.target.value)} disabled={formBusy} placeholder="Friend, family, advocate" /></SecurityField></div>
              <SecurityField label="Phone number" hint="Use the full international format, for example +919876543210."><input required inputMode="tel" value={phone} onChange={(event) => setPhone(event.target.value)} disabled={formBusy} placeholder="+91…" /></SecurityField>
               <button className="button" disabled={formBusy || !name.trim() || !phone.trim()} type="submit">{formBusy ? "Creating…" : "Create invitation"}</button>
            </form>
            {invitationUrl ? <div className="invitation-link-panel"><strong>Private invitation link</strong><p>Share this one-time link yourself. It does not grant account or Evidence Vault access.</p><div className="copy-row"><input aria-label="Private invitation link" readOnly value={invitationUrl} /><button className="button secondary small" type="button" onClick={() => { void navigator.clipboard?.writeText(invitationUrl); setNotice({ type: "success", message: "Private invitation link copied." }); }}>Copy</button></div></div> : null}
             <div className="security-contact-list">{contacts.map((contact) => <div className="settings-row" key={contact.id}><div><strong>{contact.name}</strong><p>{contact.relationship || "Trusted contact"} · {contact.phone} · {contact.recipientLinked ? "Zenom account linked" : "Waiting for account acceptance"}</p></div><span className={`status ${contact.recipientLinked ? "green" : "amber"}`}>{contact.recipientLinked ? "Linked" : contact.invitation?.deliveryStatus === "queued" ? "Share link" : "Pending"}</span></div>)}</div>
             {canUseWorkspace ? <div className="notice success" role="status">Trusted Circle setup is complete. Your private workspace will be available after the app PIN is verified.</div> : <p className="microcopy">The private workspace remains unavailable until one invitation is accepted by an authenticated Zenom account.</p>}
          </section>
        )}
      </div>
    </div>
  );
}

export function TrustedCircleView({ security, busy, onInvite, onRevoke, onSupport, onSetLocationConsent, onRefresh }) {
  const [name, setName] = useState("");
  const [relationship, setRelationship] = useState("");
  const [phone, setPhone] = useState("");
  const [message, setMessage] = useState("");
  const [selectedContacts, setSelectedContacts] = useState(null);
  const [confirmed, setConfirmed] = useState(false);
  const [notice, setNotice] = useState(null);
  const [formBusy, setFormBusy] = useState(false);
  const [invitationUrl, setInvitationUrl] = useState("");
  const contacts = security?.contacts || [];
  const eligible = contacts.filter((contact) => contact.status === "accepted" && contact.recipientLinked === true);

  async function invite(event) {
    event.preventDefault();
    setFormBusy(true);
    setNotice(null);
    const result = await onInvite({ name, relationship, phone });
    setFormBusy(false);
    if (result?.invitationUrl) {
      setInvitationUrl(result.invitationUrl);
      setNotice({ type: "success", message: "Invitation created. Share the private link directly with this contact. No automatic message was sent." });
      setName(""); setRelationship(""); setPhone("");
    } else if (result?.delivery?.errorCode === "manual_share_required" || result?.delivery?.status === "queued") setNotice({ type: "success", message: "Invitation created. Share the private link directly with this contact." });
    else if (result) setNotice({ type: "warning", message: "The invitation was recorded, but no delivery was claimed." });
  }

  async function support(event) {
    event.preventDefault();
    setFormBusy(true);
    setNotice(null);
    const result = await onSupport({ message, contactIds: selectedContacts ?? eligible.map((contact) => contact.id), confirmed });
    setFormBusy(false);
    if (result) {
      setNotice({ type: result.status === "sent" ? "success" : "warning", message: result.status === "sent" ? "Support request sent to the selected trusted contacts." : "The request was recorded, but not every delivery was confirmed." });
       setMessage(""); setConfirmed(false); setSelectedContacts(null);
    }
  }

  function toggleContact(id) {
    setSelectedContacts((current) => {
      const all = eligible.map((contact) => contact.id);
      const selected = current === null ? all : current;
      const next = selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id];
      return next.length === all.length ? null : next;
    });
  }

  return (
    <>
       <section className="page-heading"><div><p className="eyebrow">PRIVATE WORKSPACE / SAFETY</p><h1>Trusted Circle</h1><p className="lede">Link authenticated Zenom accounts for event-specific in-app emergency notifications. Contacts never receive account, case, incident, timeline, or Evidence Vault access.</p></div><div className="heading-actions"><button className="button secondary" type="button" onClick={onRefresh} disabled={busy || formBusy}>Refresh status</button></div></section>
      {notice ? <div className={`notice ${notice.type}`} role={notice.type === "error" ? "alert" : "status"}>{notice.message}</div> : null}
      <div className="grid two">
         <section className="panel pad"><div className="panel-header"><div><p className="eyebrow">CONTACTS</p><h2>Linked contacts</h2><div className="panel-subtitle">Emergency eligibility requires an accepted invitation linked to the recipient's authenticated Zenom account.</div></div></div>{contacts.length ? <div className="security-contact-list">{contacts.map((contact) => <div className="settings-row" key={contact.id}><div><strong>{contact.name}</strong><p>{contact.relationship || "Trusted contact"} · {contact.phone}</p><TrustedContactChannelSummary contact={contact} /></div><div className="admin-row-actions"><span className={`status ${contact.recipientLinked ? "green" : contact.status === "revoked" ? "neutral" : "amber"}`}>{contact.recipientLinked ? "Linked" : contact.status === "revoked" ? "Revoked" : "Awaiting acceptance"}</span>{contact.status !== "revoked" ? <button className="button danger small" type="button" disabled={busy || formBusy} onClick={async () => { if (window.confirm(`Revoke ${contact.name} from the Trusted Circle?`)) await onRevoke(contact.id); }}>Revoke</button> : null}</div></div>)}</div> : <p className="microcopy">No trusted contacts have been invited.</p>}</section>
         <section className="panel pad"><div className="panel-header"><div><p className="eyebrow">INVITATION</p><h2>Add a trusted contact</h2><div className="panel-subtitle">Create a private invitation link and share it yourself. The recipient chooses whether to request a verification code.</div></div></div><form onSubmit={invite}><SecurityField label="Name"><input required maxLength="120" value={name} onChange={(event) => setName(event.target.value)} disabled={busy || formBusy} /></SecurityField><SecurityField label="Relationship (optional)"><input maxLength="120" value={relationship} onChange={(event) => setRelationship(event.target.value)} disabled={busy || formBusy} /></SecurityField><SecurityField label="Phone number"><input required inputMode="tel" value={phone} onChange={(event) => setPhone(event.target.value)} disabled={busy || formBusy} placeholder="+919876543210" /></SecurityField><button className="button" disabled={busy || formBusy || !name.trim() || !phone.trim()} type="submit">{formBusy ? "Creating…" : "Create invitation"}</button></form>{invitationUrl ? <div className="invitation-link-panel"><strong>Private invitation link</strong><p>Share this one-time link directly with the intended contact. It does not grant account or Evidence Vault access.</p><div className="copy-row"><input aria-label="Private invitation link" readOnly value={invitationUrl} /><button className="button secondary small" type="button" onClick={() => { void navigator.clipboard?.writeText(invitationUrl); setNotice({ type: "success", message: "Private invitation link copied." }); }}>Copy</button></div></div> : null}</section>
       </div>
       <section className="panel pad" style={{ marginTop: 15 }}><div className="panel-header"><div><p className="eyebrow">IN-APP DELIVERY</p><h2>Emergency alerts stay inside Zenom</h2><div className="panel-subtitle">No SMS, WhatsApp, email, or push message is sent. Linked recipients review the event in their authenticated Zenom inbox.</div></div></div><p className="microcopy">{eligible.length ? `${eligible.length} linked recipient${eligible.length === 1 ? " is" : "s are"} eligible for future emergency events.` : "No linked recipients are eligible yet."}</p></section>
      <section className="panel pad" style={{ marginTop: 15 }}><div className="panel-header"><div><p className="eyebrow">LOCATION CONSENT</p><h2>One-time emergency location</h2><div className="panel-subtitle">This choice controls whether the app may request one location snapshot after the server records a PIN lockout. It never enables continuous tracking.</div></div></div><div className="settings-row"><div><strong>Allow a location request at emergency time</strong><p>{security?.locationConsent ? "Enabled. A location is requested only after an emergency lockout and is marked unavailable when no fix or permission exists." : "Disabled. Emergency alerts will not request a location."}</p></div><button className="switch" role="switch" aria-checked={security?.locationConsent === true} onClick={() => onSetLocationConsent?.(security?.locationConsent !== true)} disabled={busy || formBusy} aria-label="Toggle emergency location consent"><span /></button></div></section>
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
      const { error } = await supabase.auth.signInWithOtp({ email: email.trim() });
      if (error) throw error;
      setState({ status: "code_requested", message: "Check your email for the Zenom sign-in link, then return here to link your account." });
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
      setState({ status: "success", message: result.message || "Your Zenom account is now linked to this invitation." });
    } catch (error) {
      setState({ status: "error", message: error.message || "The invitation could not be verified." });
    }
  }

  return (
    <div className="lock-screen"><div className="neutral-page"><div className="brand" aria-label="Zenom"><span className="brand-mark" aria-hidden="true"><span /><span /><span /></span><span className="brand-name">zenom</span></div><section className="panel pad"><p className="eyebrow">TRUSTED CIRCLE</p><h1>Link your Zenom account</h1><p className="lede">This invitation links your authenticated Zenom account to a Trusted Circle contact. It does not verify a phone number, create access to the owner's account, or expose case records.</p>{!token ? <div className="notice error" role="alert">This invitation link is missing its one-time token.</div> : state.status === "success" ? <div className="notice success" role="status">{state.message}</div> : !session ? <form onSubmit={signIn}><SecurityField label="Your Zenom email"><input required type="email" value={email} onChange={(event) => setEmail(event.target.value)} disabled={!supabaseConfigured || state.status === "requesting"} /></SecurityField>{state.status === "error" ? <div className="notice error" role="alert">{state.message}</div> : null}{state.status === "code_requested" ? <div className="notice info" role="status">{state.message}</div> : null}<button className="button" disabled={!supabaseConfigured || state.status === "requesting" || !email.trim()} type="submit">{state.status === "requesting" ? "Requesting…" : "Send sign-in link"}</button></form> : <form onSubmit={submit}>{state.status === "error" ? <div className="notice error" role="alert">{state.message}</div> : null}<button className="button" disabled={state.status === "loading"} type="submit">{state.status === "loading" ? "Linking…" : "Accept invitation"}</button></form>}</section></div></div>
  );
}
