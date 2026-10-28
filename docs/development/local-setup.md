# Local setup

## Web

Install Node.js 20 or newer and the repository dependencies:

```text
npm install
```

Create `.env.local` with public values only:

```text
VITE_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR_PUBLIC_ANON_KEY
```

Start the Vite client:

```text
npm run dev
```

Vite listens on `127.0.0.1:5173` by default. Without the two public values,
the client shows an explicit unconfigured state and does not create local mock
case or evidence records.

## Mobile

Install the Flutter SDK compatible with `mobile/pubspec.yaml`, then:

```text
cd mobile
flutter pub get
flutter run --dart-define=SUPABASE_URL=https://YOUR_PROJECT.supabase.co --dart-define=SUPABASE_ANON_KEY=YOUR_PUBLIC_ANON_KEY
```

Register `zenom://auth/callback` in Supabase Auth redirect URLs. Android and iOS
already declare the placeholder `zenom` scheme in their native manifests.

## Backend

Use an authorized Supabase CLI/session to apply migrations and deploy the
functions. Do not put service-role, OAuth, email, or model credentials in
browser or mobile configuration. See the [database guide](./database-and-supabase.md)
and [environment variable reference](./environment-variables.md).
