export const EMERGENCY_LOCATION_TIMEOUT_MS = 10_000;
export const EMERGENCY_LOCATION_FRESHNESS_MS = 15 * 60 * 1000;

export function googleMapsUrl(latitude, longitude) {
  if (typeof latitude !== "number" || typeof longitude !== "number") return null;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  return `https://www.google.com/maps?q=${latitude.toFixed(6)},${longitude.toFixed(6)}`;
}

export function formatCoordinates(fix) {
  const base = `${fix.latitude.toFixed(5)}, ${fix.longitude.toFixed(5)}`;
  return Number.isFinite(fix.accuracyMeters) ? `${base} (±${Math.round(fix.accuracyMeters)} m)` : base;
}

export function isFreshFix(fix, now = Date.now()) {
  const capturedAt = Date.parse(fix?.capturedAt);
  return Number.isFinite(capturedAt) && now - capturedAt <= EMERGENCY_LOCATION_FRESHNESS_MS;
}

export const LOCATION_FAILURE = Object.freeze({
  consentOff: "consentOff",
  unsupported: "unsupported",
  permissionDenied: "permissionDenied",
  unavailable: "unavailable",
  timedOut: "timedOut",
  error: "error",
});

export function locationFailureReason(failure) {
  switch (failure) {
    case LOCATION_FAILURE.consentOff: return "Emergency location sharing is off in Settings → Security.";
    case LOCATION_FAILURE.unsupported: return "This browser does not support location.";
    case LOCATION_FAILURE.permissionDenied: return "Location permission is not granted for this site.";
    case LOCATION_FAILURE.unavailable: return "This device could not determine a position (GPS or network location unavailable).";
    case LOCATION_FAILURE.timedOut: return `Your location could not be found within ${EMERGENCY_LOCATION_TIMEOUT_MS / 1000} seconds.`;
    default: return "Your location could not be determined.";
  }
}

export function locationFailureServerStatus(failure) {
  return failure === LOCATION_FAILURE.consentOff || failure === LOCATION_FAILURE.permissionDenied ? "permission_denied" : "unavailable";
}

/** One-shot browser lookup. Resolves to `{ fix }` or `{ failure }`; never rejects. */
export async function requestBrowserLocation({ geolocation, permissions, timeoutMs = EMERGENCY_LOCATION_TIMEOUT_MS, now = () => new Date() } = {}) {
  if (!geolocation?.getCurrentPosition) return { failure: LOCATION_FAILURE.unsupported };
  try {
    const state = permissions?.query ? (await permissions.query({ name: "geolocation" }))?.state : null;
    if (state === "denied") return { failure: LOCATION_FAILURE.permissionDenied };
  } catch {
    // Permissions API support varies; getCurrentPosition still reports denial.
  }
  return new Promise((resolve) => {
    try {
      geolocation.getCurrentPosition(
        (position) => resolve({
          fix: {
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
            accuracyMeters: Number.isFinite(position.coords.accuracy) ? position.coords.accuracy : null,
            capturedAt: now().toISOString(),
            stale: false,
          },
        }),
        (error) => resolve({
          failure: error?.code === 1 ? LOCATION_FAILURE.permissionDenied
            : error?.code === 2 ? LOCATION_FAILURE.unavailable
            : error?.code === 3 ? LOCATION_FAILURE.timedOut
            : LOCATION_FAILURE.error,
        }),
        { enableHighAccuracy: true, maximumAge: 0, timeout: timeoutMs },
      );
    } catch {
      resolve({ failure: LOCATION_FAILURE.error });
    }
  });
}

/** Sender-facing outcome. Only a server "available" response counts as shared. */
export function describeLocationOutcome({ serverStatus, fix = null, failure = null, recipientCount = null }) {
  if (!fix) {
    return { state: "unavailable", mapsUrl: null, fix: null, message: `${locationFailureReason(failure)} No coordinates were attached to the emergency event.` };
  }
  if (serverStatus === "available") {
    const staleNote = fix.stale ? " This is a recent, not live, fix." : "";
    const message = recipientCount === 0
      ? "The server confirmed your location was recorded with the emergency event, but no linked Trusted Circle account received an alert."
      : recipientCount > 0
      ? "The server confirmed your location was recorded with the emergency event. Linked Trusted Circle accounts see it as a Google Maps link in their in-app alert; CaseSaathi cannot confirm it has been seen."
      : "The server confirmed your location was recorded with the emergency event.";
    return { state: "shared", mapsUrl: googleMapsUrl(fix.latitude, fix.longitude), fix, message: message + staleNote };
  }
  if (serverStatus === "permission_denied") return describeLocationOutcome({ failure: LOCATION_FAILURE.consentOff });
  return {
    state: "not_attached",
    mapsUrl: null,
    fix: null,
    message: serverStatus === "expired"
      ? "The emergency event expired before your location could be attached."
      : "Your location was found, but the server did not confirm it was attached to the alert.",
  };
}

export function describeEmergencyAlert(recipientCount) {
  if (!Number.isFinite(recipientCount)) return { state: "unknown", message: "The emergency was recorded, but alert status was not returned. CaseSaathi cannot confirm any Trusted Circle account was alerted." };
  if (recipientCount > 0) {
    return { state: "sent", message: `In-app alerts were created for ${recipientCount} linked Trusted Circle account${recipientCount === 1 ? "" : "s"}; CaseSaathi cannot confirm they have been seen. Emergency services were not contacted.` };
  }
  return { state: "none", message: "No linked Trusted Circle account was available, so no alert was created. Emergency services were not contacted." };
}
