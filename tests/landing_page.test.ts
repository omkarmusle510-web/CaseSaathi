import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import LandingPage from "../src/LandingPage.jsx";

test("LandingPage renders CaseSaathi reference design sections, Dashboard CTA, and feature links", () => {
  const markup = renderToStaticMarkup(React.createElement(LandingPage));

  assert.match(markup, /CaseSaath.*i/);
  assert.match(markup, /Your Privacy-First Safety &amp; Legal Companion/);
  assert.match(markup, /href="#dashboard"[^>]*><span>Dashboard<\/span>/);
  assert.doesNotMatch(markup, /Get Started/);

  // Feature pills navigate to existing routes
  assert.match(markup, /href="#evidence"[^>]*>[\s\S]*Evidence Vault/);
  assert.match(markup, /href="#safepath"[^>]*>[\s\S]*SafePath Guidance/);
  assert.match(markup, /href="#complaint"[^>]*>[\s\S]*Complaint Builder/);

  // Smartphone preview shows real feature names and sample preview label
  assert.match(markup, /Sample Preview/);
  assert.match(markup, /Evidence Vault/);
  assert.match(markup, /Incident Timeline/);
  assert.match(markup, /SafePath Legal Navigator/);
  assert.match(markup, /Complaint Builder/);
  assert.match(markup, /Sample preview/);

  // No embedded reference PNG image asset
  assert.doesNotMatch(markup, /casesaathi-landing\.png/);
  assert.doesNotMatch(markup, /<img\b/i);
});
