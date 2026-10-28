# Security

## Reporting

This repository does not declare a verified private security mailbox or
security policy endpoint. For a vulnerability in the public repository, use
the repository's GitHub security/contact mechanisms available to the project
maintainers. Do not include private incident records, credentials, tokens, or
exploit details in a public issue.

## Safe handling

- Keep `.env` and `.env.local` untracked.
- Keep service-role keys, OAuth client secrets, refresh tokens, email/model
  provider keys, and signing keys in provider secret stores.
- Do not place secrets in `VITE_*` variables, mobile `--dart-define` values,
  database rows, logs, screenshots, fixtures, or documentation.
- Treat evidence and location data as sensitive personal data.
- Verify ownership, app-unlock, administrator, recipient, and storage policy
  checks on the server; client visibility is not an authorization boundary.

Zenom does not claim end-to-end encryption, anonymity, legal admissibility,
regulatory compliance, guaranteed emergency response, or protection against a
compromised browser, device, operating system, or provider account.
