import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import React from "react";
import {
  describeEmergencyAlert,
  describeLocationOutcome,
  googleMapsUrl,
  isFreshFix,
  LOCATION_FAILURE,
  locationFailureServerStatus,
  requestBrowserLocation,
} from "../src/lib/emergencyLocation.js";
import { EmergencyLocationPreview, EmergencyOutcomeStatus } from "../src/emergencyLocationViews.jsx";

const NOW = new Date("2026-10-26T10:00:00Z");
const fix = { latitude: 18.52043, longitude: 73.856743, accuracyMeters: 12.4, capturedAt: NOW.toISOString(), stale: false };

function fakeGeolocation({ position = null, error = null } = {}) {
  const calls: unknown[] = [];
  return {
    calls,
    getCurrentPosition(success: (p: unknown) => void, failure: (e: unknown) => void, options: unknown) {
      calls.push(options);
      if (position) success(position);
      else failure(error);
    },
  };
}

test("googleMapsUrl builds a link from the actual coordinates", () => {
  assert.equal(googleMapsUrl(18.52043, 73.856743), "https://www.google.com/maps?q=18.520430,73.856743");
  assert.equal(googleMapsUrl(-33.8688, 151.2093), "https://www.google.com/maps?q=-33.868800,151.209300");
});

test("googleMapsUrl rejects missing, non-numeric and out-of-range coordinates", () => {
  for (const [lat, lng] of [[null, 1], [1, undefined], ["18.5", 73.8], [Number.NaN, 0], [91, 0], [0, -181]]) {
    assert.equal(googleMapsUrl(lat, lng), null, `${lat},${lng}`);
  }
});

test("browser lookup returns the coordinates reported by the device", async () => {
  const geolocation = fakeGeolocation({ position: { coords: { latitude: 18.52043, longitude: 73.856743, accuracy: 12.4 } } });
  const result = await requestBrowserLocation({ geolocation, permissions: { query: async () => ({ state: "granted" }) }, now: () => NOW });
  assert.deepEqual(result, { fix });
  assert.equal(geolocation.calls.length, 1);
});

test("a denied permission is reported without requesting a position", async () => {
  const geolocation = fakeGeolocation({ position: { coords: { latitude: 1, longitude: 2, accuracy: 3 } } });
  const result = await requestBrowserLocation({ geolocation, permissions: { query: async () => ({ state: "denied" }) } });
  assert.deepEqual(result, { failure: LOCATION_FAILURE.permissionDenied });
  assert.equal(geolocation.calls.length, 0);
});

test("browser geolocation errors map to distinct failures", async () => {
  const cases: Array<[number, string]> = [[1, LOCATION_FAILURE.permissionDenied], [2, LOCATION_FAILURE.unavailable], [3, LOCATION_FAILURE.timedOut], [99, LOCATION_FAILURE.error]];
  for (const [code, failure] of cases) {
    const result = await requestBrowserLocation({ geolocation: fakeGeolocation({ error: { code } }) });
    assert.deepEqual(result, { failure });
  }
  assert.deepEqual(await requestBrowserLocation({ geolocation: undefined }), { failure: LOCATION_FAILURE.unsupported });
});

test("permission failures are recorded as permission_denied, others as unavailable", () => {
  assert.equal(locationFailureServerStatus(LOCATION_FAILURE.consentOff), "permission_denied");
  assert.equal(locationFailureServerStatus(LOCATION_FAILURE.permissionDenied), "permission_denied");
  assert.equal(locationFailureServerStatus(LOCATION_FAILURE.timedOut), "unavailable");
  assert.equal(locationFailureServerStatus(LOCATION_FAILURE.unavailable), "unavailable");
});

test("fix freshness follows the 15 minute server window", () => {
  assert.equal(isFreshFix(fix, NOW.getTime() + 14 * 60_000), true);
  assert.equal(isFreshFix(fix, NOW.getTime() + 16 * 60_000), false);
  assert.equal(isFreshFix({ capturedAt: "bad" }, NOW.getTime()), false);
});

test("only a server-confirmed location is described as shared", () => {
  const shared = describeLocationOutcome({ serverStatus: "available", fix, recipientCount: 2 });
  assert.equal(shared.state, "shared");
  assert.equal(shared.mapsUrl, "https://www.google.com/maps?q=18.520430,73.856743");
  assert.match(shared.message, /cannot confirm it has been seen/);

  assert.match(describeLocationOutcome({ serverStatus: "available", fix, recipientCount: 0 }).message, /no linked Trusted Circle account received an alert/);
  assert.match(describeLocationOutcome({ serverStatus: "available", fix: { ...fix, stale: true } }).message, /not live/);

  for (const serverStatus of ["", undefined, "expired"]) {
    const outcome = describeLocationOutcome({ serverStatus, fix });
    assert.equal(outcome.state, "not_attached");
    assert.equal(outcome.mapsUrl, null);
  }
  assert.equal(describeLocationOutcome({ serverStatus: "permission_denied", fix }).state, "unavailable");
});

test("location failures say the emergency continued without coordinates", () => {
  for (const failure of Object.values(LOCATION_FAILURE)) {
    const outcome = describeLocationOutcome({ failure });
    assert.equal(outcome.state, "unavailable");
    assert.equal(outcome.mapsUrl, null);
    assert.match(outcome.message, /No coordinates were attached/);
  }
});

test("alert status distinguishes sent, none and unknown without claiming delivery", () => {
  const sent = describeEmergencyAlert(1);
  assert.equal(sent.state, "sent");
  assert.match(sent.message, /1 linked Trusted Circle account;/);
  assert.match(sent.message, /cannot confirm they have been seen/);
  assert.equal(describeEmergencyAlert(0).state, "none");
  assert.equal(describeEmergencyAlert(null).state, "unknown");
});

test("confirmation preview shows the location and link before sharing", () => {
  const html = renderToStaticMarkup(React.createElement(EmergencyLocationPreview, { preview: { status: "ready", result: { fix } } }));
  assert.match(html, /This location will be attached/);
  assert.match(html, /18\.52043, 73\.85674 \(±12 m\)/);
  assert.match(html, /href="https:\/\/www\.google\.com\/maps\?q=18\.520430,73\.856743"/);
  assert.match(html, /rel="noopener noreferrer"/);
});

test("confirmation preview explains a denied permission and offers no link", () => {
  const html = renderToStaticMarkup(React.createElement(EmergencyLocationPreview, { preview: { status: "ready", result: { failure: LOCATION_FAILURE.permissionDenied } } }));
  assert.match(html, /continue without coordinates/);
  assert.match(html, /allow location access/);
  assert.doesNotMatch(html, /google\.com\/maps/);
  assert.match(renderToStaticMarkup(React.createElement(EmergencyLocationPreview, { preview: { status: "locating" } })), /Finding your current location/);
});

test("outcome status keeps alert and location results separate", () => {
  const html = renderToStaticMarkup(React.createElement(EmergencyOutcomeStatus, {
    alert: { state: "failed", message: "No Trusted Circle alert was created." },
    location: describeLocationOutcome({ failure: LOCATION_FAILURE.timedOut }),
  }));
  assert.match(html, /notice error[^>]*><strong>Trusted Circle alert: <\/strong>No Trusted Circle alert was created/);
  assert.match(html, /notice warning[^>]*><strong>Location: <\/strong>Your location could not be found within 10 seconds/);
  assert.doesNotMatch(html, /google\.com\/maps/);
});
