# Contributing

## Before changing code

- Read the relevant source, migration, test, and documentation paths.
- Do not modify SafePath or unrelated legacy foundation code to simplify
  documentation.
- Preserve unrelated worktree changes.
- Never add `.env` files, credentials, private keys, service-role keys,
  provider tokens, private incident data, APK outputs, or caches.

## Validation

For web or Edge Function changes:

```text
npm test
npm run build
git diff --check
```

For mobile changes, run the commands in
[mobile testing](./docs/development/testing.md).

Documentation must describe verified behavior, identify planned or unverified
features, and keep Mermaid sources readable. Do not invent deployment status,
release assets, security certifications, or provider integrations.

## Pull requests

Use a focused branch and explain behavior changes, migrations, configuration,
and validation results. Include documentation updates for user-visible or
operational changes. Do not commit or push secrets.
