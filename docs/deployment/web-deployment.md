# Web deployment

The Vite client can be hosted by a static web host such as Vercel:

1. Build with `npm run build`.
2. Configure the host to run the repository build command.
3. Publish the generated `dist/` directory.
4. Configure `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` as public
   project values in the host dashboard.
5. Configure the matching web origin and redirect URLs in Supabase.

The repository does not contain a Vercel project configuration, CI workflow, or
verified deployment receipt. The website URL in the README is a product link
provided by the project brief, not a deployment verification claim.

Do not configure service-role keys, OAuth client secrets, provider tokens, or
email/model credentials as `VITE_*` values. Those belong in Supabase Edge
Function secrets.
