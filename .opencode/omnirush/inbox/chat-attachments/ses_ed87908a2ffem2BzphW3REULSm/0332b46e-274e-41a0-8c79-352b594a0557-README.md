# Zenom — Interactive UI Prototype

A self-contained, responsive front-end prototype based on the provided Zenom design brief. It runs directly in a modern browser and does not need npm, a build step, or internet access.

## Run

Open `index.html` in a modern browser. For the most consistent local file handling, you can also start a static server from this folder:

```bash
python -m http.server 8000
```

Then open `http://localhost:8000`.

## Included views

1. Dashboard
2. Evidence Vault
3. 02 — Incident Timeline
4. Zenom SafePath
5. Complaint Builder
6. Settings & privacy
7. Separate storage administration preview

Interactions include navigation, case creation, local file selection/drop, evidence-case association, timeline filtering and notes, sample and unavailable SafePath states, an editable complaint preview, print-to-PDF export after review confirmation, discreet display mode, quick-exit screen, simulated workspace lock, simulated admin connection controls, and a prototype state gallery for empty/loading/failure/unresolved views.

## Important limitations

- This is a visual/interaction prototype, not a production safety product.
- All initial case data is synthetic. Do not enter real personal or incident information.
- Selecting files only reads their names and sizes in the browser UI; no file bytes are uploaded, securely stored, or integrity-verified.
- “Connected”, “verified”, lock, quick-exit, and preferences shown in the prototype do not correspond to real backend or security controls.
- SafePath's response is a layout demo. It does not retrieve current law, provide verified legal citations, or replace professional guidance. The sample source labels are explicitly placeholders.
- Authentication, access control, encryption, RLS, audit logging, OAuth, deletion guarantees, object integrity verification, and canonical metadata checks are not implemented.
- The admin screen's separation is for information architecture only; production authorization must be enforced server-side.

## Files

- `index.html` — application shell
- `styles.css` — design tokens, components, responsive states
- `app.js` — route rendering and demo interactions
