# Nota development and hosting

The [frontend](../package.json) uses React 19, TypeScript, Vite 6, and Supabase JS 2.44.

## How a note moves through the app

[`App.tsx`](../App.tsx) handles routing and sign-in. In `components/`, `Sidebar`
selects a folder, `NoteStream` lists its notes, and `NoteEditor` opens a note.
`NoteCanvas` combines rich text and `DrawingCanvas` strokes. Editor controls
live in `components/editor/`. Use [DOMPurify via `sanitizeHtml`](../utils/sanitize.ts)
for rich text. See the [feature map](FEATURE-MAP.md) for individual controls,
security settings, and API endpoints.

[`useNoteTaker`](../hooks/useNoteTaker.ts) reads, saves, and syncs notes through
the shared [Supabase client](../supabaseClient.ts). Supabase provides Auth,
Postgres, Storage, and Realtime. The [schema](../supabase/schema.sql) and
[migrations](../supabase/migrations/) define row-level security (RLS).
The modules in `services/` handle browser API calls, theme sync, and
[legacy canvas conversion](../MIGRATION_NOTES.md). Shared types live in
`types.ts` and icons in `constants.tsx`.

The separate [Node API](../api/server.mjs) handles browser recovery codes,
agent key management, and dictation. For agent requests it checks the bearer
key against `public.api_keys` and issues a short-lived user JWT. Postgres
applies the owner's RLS policies and Realtime delivers edits to open tabs.

## Run locally

1. Follow the [README](../README.md) to install with `npm ci` and initialize a development database. Use the public project URL and anon key in `VITE_SB_URL` and `VITE_SB_ANON_KEY`.
2. For API features, follow the [API guide](API.md). Allow the web origin in `NOTA_API_ALLOWED_ORIGINS` and set `VITE_NOTA_API_URL` to the API origin. Start the service with `node --env-file=api/.env api/server.mjs` and check `GET /health`. Keep service credentials in the server environment.
3. Run `npm run dev` (port 3001). The sign-up button follows Supabase Auth settings unless `VITE_SIGNUP_ENABLED` overrides its visibility. Configure SMTP before enabling password reset.

## Build and serve

[`vite.config.ts`](../vite.config.ts) configures React and `vite-plugin-pwa`.
Tailwind v4 runs through PostCSS. Edit the `@theme` block and typography
plugin in [`index.css`](../index.css). The [icon generator](../scripts/generate-icons.js)
uses Sharp.

Set public Vite variables before running `npm run build`. Preview `dist/`
with `npm run preview` or serve it with Express using `npm start`
([`server.js`](../server.js), default port 8081).

On Vercel, [`vercel.json`](../vercel.json) serves `dist/` directly, sets security
headers, and rewrites non-asset routes to `index.html`. Git deployments are
disabled. Deploy explicitly from `main` with the Vercel CLI. Host the API
separately over HTTPS. For self-hosted Supabase, expose only the REST, Auth,
Storage, and Realtime routes through the public gateway. Keep Studio and
Postgres private.
