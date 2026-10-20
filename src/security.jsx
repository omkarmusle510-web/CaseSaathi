import { useState } from "react";
import { acceptTrustedInvitation } from "./lib/api.js";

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
    if (result?.delivery?.status === "sent") {
      setNotice({ type: "success", message: "Invitation sent. The workspace opens after this contact accepts and verifies the invitation." });
      setName("");
      setRelationship("");
      setPhone("");
    } else if (result?.delivery?.status === "failed") {
      setNotice({ type: "warning", message: "The invitation was recorded, but SMS delivery was not confirmed. No sent status was claimed." });
    } else if (result) {
      setNotice({ type: "error", message: "The invitation could not be delivered. Review the contact and server delivery configuration." });
    }
  }

  const contacts = security?.contacts || [];
  const canUseWorkspace = security?.trustedContactCount > 0;
  return (
    <div className="lock-screen">
      <div className="neutral-page security-setup-page">
        <div className="brand" aria-label="Zenom"><span className="brand-mark" aria-hidden="true"><span /><span /><span /></span><span className="brand-name">zenom</span></div>
        <div className="page-heading"><div><p className="eyebrow">PRIVATE WORKSPACE / REQUIRED SETUP</p><h1>Set up your safety boundary.</h1><p className="lede">Before private records can load, create a six-digit app PIN and invite at least one trusted contact who accepts and verifies their phone number.</p></div></div>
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
            <div className="panel-header"><div><p className="eyebrow">02 / TRUSTED CIRCLE</p><h2>Invite at least one trusted contact</h2><div className="panel-subtitle">Only accepted, phone-verified contacts can receive a check-in alert. They never receive account or Evidence Vault access.</div></div><button className="button secondary small" type="button" onClick={onRefresh} disabled={formBusy}>Refresh</button></div>
            <form onSubmit={invite}>
              <div className="grid two"><SecurityField label="Name"><input required maxLength="120" value={name} onChange={(event) => setName(event.target.value)} disabled={formBusy} placeholder="Someone you trust" /></SecurityField><SecurityField label="Relationship (optional)"><input maxLength="120" value={relationship} onChange={(event) => setRelationship(event.target.value)} disabled={formBusy} placeholder="Friend, family, advocate" /></SecurityField></div>
              <SecurityField label="Phone number" hint="Use the full international format, for example +919876543210."><input required inputMode="tel" value={phone} onChange={(event) => setPhone(event.target.value)} disabled={formBusy} placeholder="+91…" /></SecurityField>
              <button className="button" disabled={formBusy || !name.trim() || !phone.trim()} type="submit">{formBusy ? "Sending…" : "Send invitation"}</button>
            </form>
            <div className="security-contact-list">{contacts.map((contact) => <div className="settings-row" key={contact.id}><div><strong>{contact.name}</strong><p>{contact.relationship || "Trusted contact"} · {contact.phone} · {contact.phoneVerified ? "Phone verified" : "Waiting for acceptance"}</p></div><span className={`status ${contact.status === "accepted" && contact.phoneVerified ? "green" : "amber"}`}>{contact.status === "accepted" && contact.phoneVerified ? "Accepted" : contact.invitation?.deliveryStatus === "sent" ? "Invited" : "Pending"}</span></div>)}</div>
            {canUseWorkspace ? <div className="notice success" role="status">Trusted Circle setup is complete. Your private workspace will be available after the app PIN is verified.</div> : <p className="microcopy">The private workspace remains unavailable until one invitation is accepted and phone verified.</p>}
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
  const [selectedContacts, setSelectedContacts] = useState([]);
  const [confirmed, setConfirmed] = useState(false);
  const [notice, setNotice] = useState(null);
  const [formBusy, setFormBusy] = useState(false);
  const contacts = security?.contacts || [];
  const eligible = contacts.filter((contact) => contact.status === "accepted" && contact.phoneVerified);

  async function invite(event) {
    event.preventDefault();
    setFormBusy(true);
    setNotice(null);
    const result = await onInvite({ name, relationship, phone });
    setFormBusy(false);
    if (result?.delivery?.status === "sent") {
      setNotice({ type: "success", message: "Invitation sent. Delivery status is server-reported." });
      setName(""); setRelationship(""); setPhone("");
    } else if (result?.delivery?.status === "failed") setNotice({ type: "warning", message: "The invitation was recorded, but SMS delivery was not confirmed." });
    else if (result) setNotice({ type: "error", message: "The invitation could not be delivered." });
  }

  async function support(event) {
    event.preventDefault();
    setFormBusy(true);
    setNotice(null);
    const result = await onSupport({ message, contactIds: selectedContacts, confirmed });
    setFormBusy(false);
    if (result) {
      setNotice({ type: result.status === "sent" ? "success" : "warning", message: result.status === "sent" ? "Support request sent to the selected trusted contacts." : "The request was recorded, but not every delivery was confirmed." });
      setMessage(""); setConfirmed(false);
    }
  }

  function toggleContact(id) {
    setSelectedContacts((current) => {
      if (!current.length) return eligible.map((contact) => contact.id).filter((contactId) => contactId !== id);
      return current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
    });
  }

  return (
    <>
      <section className="page-heading"><div><p className="eyebrow">PRIVATE WORKSPACE / SAFETY</p><h1>Trusted Circle</h1><p className="lede">Choose who can receive a narrow emergency check-in. Contacts never receive account, case, incident, timeline, or Evidence Vault access.</p></div><div className="heading-actions"><button className="button secondary" type="button" onClick={onRefresh} disabled={busy || formBusy}>Refresh status</button></div></section>
      {notice ? <div className={`notice ${notice.type}`} role={notice.type === "error" ? "alert" : "status"}>{notice.message}</div> : null}
      <div className="grid two">
        <section className="panel pad"><div className="panel-header"><div><p className="eyebrow">CONTACTS</p><h2>Accepted contacts</h2><div className="panel-subtitle">Only accepted and phone-verified contacts are eligible for emergency delivery.</div></div></div>{contacts.length ? <div className="security-contact-list">{contacts.map((contact) => <div className="settings-row" key={contact.id}><div><strong>{contact.name}</strong><p>{contact.relationship || "Trusted contact"} · {contact.phone}</p></div><div className="admin-row-actions"><span className={`status ${contact.status === "accepted" && contact.phoneVerified ? "green" : contact.status === "revoked" ? "neutral" : "amber"}`}>{contact.status === "accepted" && contact.phoneVerified ? "Accepted" : contact.status === "revoked" ? "Revoked" : contact.invitation?.deliveryStatus === "sent" ? "Invited" : "Pending"}</span>{contact.status !== "revoked" ? <button className="button danger small" type="button" disabled={busy || formBusy} onClick={async () => { if (window.confirm(`Revoke ${contact.name} from the Trusted Circle?`)) await onRevoke(contact.id); }}>Revoke</button> : null}</div></div>)}</div> : <p className="microcopy">No trusted contacts have been invited.</p>}</section>
        <section className="panel pad"><div className="panel-header"><div><p className="eyebrow">INVITATION</p><h2>Add a trusted contact</h2><div className="panel-subtitle">The server sends a one-time invitation and verification code through the configured SMS provider.</div></div></div><form onSubmit={invite}><SecurityField label="Name"><input required maxLength="120" value={name} onChange={(event) => setName(event.target.value)} disabled={busy || formBusy} /></SecurityField><SecurityField label="Relationship (optional)"><input maxLength="120" value={relationship} onChange={(event) => setRelationship(event.target.value)} disabled={busy || formBusy} /></SecurityField><SecurityField label="Phone number"><input required inputMode="tel" value={phone} onChange={(event) => setPhone(event.target.value)} disabled={busy || formBusy} placeholder="+919876543210" /></SecurityField><button className="button" disabled={busy || formBusy || !name.trim() || !phone.trim()} type="submit">{formBusy ? "Sending…" : "Send invitation"}</button></form></section>
      </div>
      <section className="panel pad" style={{ marginTop: 15 }}><div className="panel-header"><div><p className="eyebrow">ASK FOR SUPPORT</p><h2>Send an explicit check-in request</h2><div className="panel-subtitle">This is not an emergency alert. It sends only the message you write, with no evidence or location included.</div></div></div>{eligible.length ? <form onSubmit={support}><SecurityField label="Message"><textarea required maxLength="1000" rows="4" value={message} onChange={(event) => setMessage(event.target.value)} disabled={busy || formBusy} placeholder="Could you check in with me when you can?" /></SecurityField><div className="security-recipient-list"><strong>Recipients</strong>{eligible.map((contact) => <label key={contact.id}><input type="checkbox" checked={!selectedContacts.length || selectedContacts.includes(contact.id)} onChange={() => toggleContact(contact.id)} disabled={busy || formBusy} />{contact.name} · {contact.phone}</label>)}</div><label className="consent-line"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} disabled={busy || formBusy} /><span><strong>I confirm this request is intentional.</strong><small>Only accepted, phone-verified contacts selected above will receive it.</small></span></label><button className="button secondary" disabled={busy || formBusy || !message.trim() || !confirmed} type="submit">{formBusy ? "Sending…" : "Send support request"}</button></form> : <p className="microcopy">No accepted, phone-verified contacts are available yet.</p>}</section>
      <section className="panel pad" style={{ marginTop: 15 }}><div className="panel-header"><div><p className="eyebrow">LOCATION CONSENT</p><h2>One-time emergency location</h2><div className="panel-subtitle">This choice controls whether the app may request one location snapshot after the server records a PIN lockout. It never enables continuous tracking.</div></div></div><div className="settings-row"><div><strong>Allow a location request at emergency time</strong><p>{security?.locationConsent ? "Enabled. A location is requested only after an emergency lockout and is marked unavailable when no fix or permission exists." : "Disabled. Emergency alerts will not request a location."}</p></div><button className="switch" role="switch" aria-checked={security?.locationConsent === true} onClick={() => onSetLocationConsent?.(security?.locationConsent !== true)} disabled={busy || formBusy} aria-label="Toggle emergency location consent"><span /></button></div></section>
    </>
  );
}

export function TrustedInvitationAcceptView() {
  const params = typeof window === "undefined" ? new URLSearchParams() : new URLSearchParams(window.location.search);
  const token = params.get("token") || "";
  const [code, setCode] = useState("");
  const [state, setState] = useState({ status: "idle", message: "" });

  async function submit(event) {
    event.preventDefault();
    setState({ status: "loading", message: "" });
    try {
      const result = await acceptTrustedInvitation({ token, code });
      if (typeof window !== "undefined") window.history.replaceState(null, "", window.location.pathname);
      setState({ status: "success", message: result.message || "Your phone number is verified." });
    } catch (error) {
      setState({ status: "error", message: error.message || "The invitation could not be verified." });
    }
  }

  return (
    <div className="lock-screen"><div className="neutral-page"><div className="brand" aria-label="Zenom"><span className="brand-mark" aria-hidden="true"><span /><span /><span /></span><span className="brand-name">zenom</span></div><section className="panel pad"><p className="eyebrow">TRUSTED CIRCLE</p><h1>Confirm your invitation</h1><p className="lede">This verifies the phone number invited by a Zenom user. It does not create an account or provide access to any account, case, incident, timeline, or evidence.</p>{!token ? <div className="notice error" role="alert">This invitation link is missing its one-time token.</div> : state.status === "success" ? <div className="notice success" role="status">{state.message}</div> : <form onSubmit={submit}><SecurityField label="One-time verification code" hint="Use the code sent to the invited phone number."><input required inputMode="numeric" pattern="[0-9]{6}" maxLength="6" value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} disabled={state.status === "loading"} /></SecurityField>{state.status === "error" ? <div className="notice error" role="alert">{state.message}</div> : null}<button className="button" disabled={state.status === "loading" || code.length !== 6} type="submit">{state.status === "loading" ? "Checking…" : "Verify phone"}</button></form>}</section></div></div>
  );
}
