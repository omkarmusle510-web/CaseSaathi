# Astra Handoff — Zenom UI Implementation

## Goal
Use the included standalone Zenom prototype as the visual source of truth when implementing Zenom in the existing application. Preserve its visual identity and rebuild its experience in the existing stack; do not simply link to or ship this standalone demo as the production app.

## Files in this handoff
- `index.html` — runnable prototype shell and screen structure.
- `styles.css` — design tokens, typography, spacing, colors, components, responsive behavior.
- `app.js` — prototype navigation and demonstration interactions.
- `README.md` — how to run the prototype and important limitations.
- `ZENOM_DESIGN_BRIEF.txt` — full product/design brief and required safety UX.

## Required workflow: do this in stages

### Stage 1 — Inspect before editing
1. Inspect the existing repository, framework, routing, authentication, API/data model, evidence storage, RLS/access controls, OAuth, and test setup.
2. Identify the current desktop entry points and whether a mobile app already exists (and its framework).
3. Read every file in this handoff. Run the prototype locally and inspect every screen/state.
4. Before changing code, report a concise implementation plan, likely affected files, risks, and how visual parity will be checked.
5. Do not overwrite the existing app or replace the current architecture with a new demo.

### Stage 2 — Implement desktop first
Implement the design in the existing application and preserve the prototype's identity: warm ivory/porcelain surfaces, forest-sage accents, deep ink text, restrained borders, typography hierarchy, whitespace, calm microcopy, and low visual noise. Match the reference as closely as the existing app allows.

The five primary destinations must stay in this exact order:
1. Dashboard
2. Evidence Vault
3. 02 — Incident Timeline
4. Zenom SafePath
5. Complaint Builder

Also implement Settings & Privacy and a separate administrator-only Storage Administration experience. Admin controls must remain separate from ordinary user screens and must be protected by actual server-side authorization.

Use shared design tokens and reusable components instead of styling every page independently. Keep existing routes, API contracts, authentication, data model, storage code, RLS, OAuth, encryption, and security-sensitive logic intact unless a change is explicitly necessary and approved. Never weaken access controls to make the UI work.

Do not replace existing real flows with fake behavior or synthetic data. Where a backend capability does not exist yet, render an honest unavailable/not-connected state and document the missing integration. Never claim “Stored and verified” unless the backend verifies both object integrity and canonical metadata.

### Stage 3 — Verify desktop parity
After implementation:
- Start the app and inspect all five pages, Settings & Privacy, and the admin-only screen.
- Compare browser screenshots with the prototype at 1440px and 1024px wide, correcting layout, spacing, type, colors, active navigation, content density, and component differences.
- Test realistic states: empty/populated dashboard; empty/selected/uploading/failed/unverified/verified evidence; populated timeline and unlinked evidence; SafePath answer and unavailable state; complaint editing, review, and export; discreet mode, lock, and admin authorization-required/connected states.
- “Verified,” “connected,” lock, delete, and export states must reflect actual app/backend results, not just button clicks.
- Run the existing tests, add or update UI tests where practical, and report what was actually tested versus not tested.

### Stage 4 — Build the mobile experience after desktop is approved
Use the same design system, not a second visual design. Reuse the color tokens, type scale, spacing, component language, icon style, microcopy, and page hierarchy. Adapt layout and interactions to mobile instead of forcing the desktop grid onto a narrow screen.

First determine the real mobile target from the existing repository. If a native or cross-platform mobile app already exists, implement the experience in its existing framework. If there is no mobile app yet, do not silently choose a stack; recommend the best fit based on the current architecture and explain the trade-offs before scaffolding it.

Mobile requirements:
- Test at 390px and 360px widths (and on a real device/emulator if available).
- Use a compact header and clear five-destination navigation; bottom navigation is acceptable when it fits the existing app conventions.
- Stack content naturally; no horizontal overflow or clipped text.
- File picker, evidence review, incident filters/details, editable complaint, document preview, and confirmation flows must be comfortable on a phone.
- Use accessible touch targets, keyboard behavior, safe-area insets, visible focus, and reduced-motion support.
- Keep the desktop and mobile information architecture consistent. Do not hide a critical capability only on mobile without a documented product reason.
- If delivering a native app, use native platform conventions where needed but keep the same Zenom brand and component styling.

### Stage 5 — Final verification and handoff
Provide:
1. A list of files changed and why.
2. Screenshots of desktop and mobile pages/states.
3. Test commands run and exact results.
4. Any backend/security integrations still missing.
5. Clear run/build instructions for desktop and mobile.

## Non-negotiable safety and product constraints
- Use synthetic sample data only in demos and screenshots.
- Do not expose sensitive evidence in public URLs, logs, analytics, or notifications.
- Do not describe cosmetic concealment as a security lock or guaranteed quick-exit protection.
- Do not expose secrets, refresh tokens, service-role credentials, or developer storage-provider selectors to ordinary users.
- Legal/safety information must be source-grounded. Never fabricate legal citations, emergency contact details, backend status, or successful operations.
- The user retains control over evidence selection, complaint editing, export, and sharing. Never auto-submit a complaint.
- Target WCAG 2.2 AA where feasible; use semantic controls, accessible labels, sufficient contrast, and clear error recovery.

## Important clarification about “exact same”
The design identity and experience should remain consistent across desktop and mobile. Pixel-identical layouts are impossible across different screen sizes and native UI conventions; mobile must be an intentional adaptation of the same design system, not a separate redesign.

## Suggested first instruction to Astra
“Start with Stage 1 only. Inspect this handoff and my existing repository; do not edit files yet. Tell me the current stack, the existing security-sensitive flows you found, the exact implementation plan, and how you will compare the desktop UI against this reference. Then wait for my approval before implementing.”
