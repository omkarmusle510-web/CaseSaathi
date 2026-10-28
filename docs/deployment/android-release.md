# Android release

The Flutter app is under [`mobile/`](../../mobile/). Before a release:

1. Run `flutter pub get`, `flutter analyze`, and `flutter test`.
2. Supply only the public Supabase URL and anon key with `--dart-define`.
3. Set the version name and version code in `mobile/pubspec.yaml`.
4. Configure a real Android application identity and signing credentials
   outside the repository.
5. Build a properly signed release APK, for example:

```text
cd mobile
flutter build apk --release --dart-define=SUPABASE_URL=https://YOUR_PROJECT.supabase.co --dart-define=SUPABASE_ANON_KEY=YOUR_PUBLIC_ANON_KEY
```

6. Test the signed artifact on supported devices.
7. Publish the verified APK as a GitHub Release asset.
8. Only then set the web client's `VITE_ZENOM_APK_URL` to that exact public
   release URL, if the client configuration supports it.

This checkout does not contain a verified public GitHub Release asset, signing
key, or release automation. A debug APK must not be presented as a download.
