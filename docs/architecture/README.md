# Architecture diagrams

These editable Mermaid diagrams describe the supported React/Vite, Flutter, and
Supabase paths. They are based on source files, migrations, and manifests in
this repository. The Python foundation and SafePath are not expanded into
separate runtime systems because the supported README identifies them as
preserved or product-level UI paths rather than the active backend.

- [System context](./system-context.mmd): clients, Auth, Edge Functions,
  persistence, storage, and external boundaries.
- [Application architecture](./application-architecture.mmd): web/mobile
  layers and shared backend contracts.
- [Evidence lifecycle](./evidence-lifecycle.mmd): upload, verification,
  metadata, retrieval, deletion, and optional external routing.
- [Emergency location flow](./emergency-location-flow.mmd): permission,
  recent location snapshot, emergency event, and in-app notification.
- [Deployment and release](./deployment-and-release.mmd): local development,
  Supabase operations, Vercel hosting, and Flutter build steps.
- [Authentication and authorization](./authentication-and-authorization.mmd):
  session, app unlock, ownership, administrator, and recipient boundaries.

The diagrams intentionally do not claim live tracking, external emergency
delivery, a verified APK release, or a production deployment.
