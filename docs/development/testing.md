# Testing

## Web and server modules

The supported TypeScript command is defined in `package.json`:

```text
npm test
```

It runs deterministic tests for storage routing, Google Drive OAuth, Legal
Navigator research, app lock, LLM configuration, notification jobs/UI,
emergency recovery, and emergency location behavior.

Build the web client with:

```text
npm run build
```

The Python tests under `tests/` cover the preserved foundation and are not the
supported product integration suite.

## Flutter

From `mobile/`:

```text
flutter pub get
dart format lib
flutter analyze
flutter test
```

Mobile tests cover models, widgets, authentication/app-lock contracts,
evidence upload, emergency flow/location permissions, and notifications.

No coverage percentage or live-provider integration result is claimed here.
Tests using provider adapters use synthetic fixtures/mocks; live Supabase,
Drive, email, model, and research credentials are not required by the
deterministic test command.
