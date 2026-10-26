import React from "react";
import { formatCoordinates, googleMapsUrl, LOCATION_FAILURE, locationFailureReason } from "./lib/emergencyLocation.js";

const STACK = { display: "grid", gap: 4, margin: "12px 0" };
const URL_TEXT = { overflowWrap: "anywhere", fontSize: 11 };

export function MapsLink({ url }) {
  if (!url) return null;
  return <span className="emergency-maps-link" style={{ display: "grid", gap: 2 }}><a href={url} target="_blank" rel="noopener noreferrer">Open in Google Maps</a><code style={URL_TEXT}>{url}</code></span>;
}

/** Location preview shown in the emergency confirmation before anything is shared. */
export function EmergencyLocationPreview({ preview }) {
  if (!preview || preview.status === "locating") {
    return <div className="emergency-location-preview" role="status" style={STACK}>Finding your current location…</div>;
  }
  const { fix, failure } = preview.result || {};
  if (!fix) {
    const permissionIssue = failure === LOCATION_FAILURE.consentOff || failure === LOCATION_FAILURE.permissionDenied;
    return (
      <div className="emergency-location-preview unavailable" role="status" style={STACK}>
        <strong>{locationFailureReason(failure)} The emergency will continue without coordinates.</strong>
        {permissionIssue ? <small>To include location next time, turn on emergency location sharing in Settings → Security and allow location access for this site.</small> : null}
      </div>
    );
  }
  return (
    <div className="emergency-location-preview found" role="status" style={STACK}>
      <strong>{fix.stale ? "This recent (not live) location will be attached:" : "This location will be attached:"}</strong>
      <span>{formatCoordinates(fix)}</span>
      <MapsLink url={googleMapsUrl(fix.latitude, fix.longitude)} />
    </div>
  );
}

/** Post-trigger alert and location results, kept separate so neither implies the other. */
export function EmergencyOutcomeStatus({ alert, location }) {
  if (!alert && !location) return null;
  return (
    <div className="emergency-outcome" style={STACK}>
      {alert ? <div className={`notice ${alert.state === "sent" ? "success" : alert.state === "failed" ? "error" : "warning"}`} role="status"><strong>Trusted Circle alert: </strong>{alert.message}</div> : null}
      {location ? (
        <div className={`notice ${location.state === "shared" ? "success" : location.state === "locating" ? "info" : "warning"}`} role="status">
          <strong>Location: </strong>{location.message}
          {location.fix ? <div className="microcopy">{formatCoordinates(location.fix)}</div> : null}
          <MapsLink url={location.mapsUrl} />
        </div>
      ) : null}
    </div>
  );
}
