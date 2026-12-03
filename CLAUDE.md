# Nota - Simple Notes

Clean, minimal note-taking PWA with folders, canvas drawing, and real-time Supabase sync.

## Stack

- React 19 + TypeScript + Vite 6
- Tailwind CSS v4 (via `@tailwindcss/postcss`) + `@tailwindcss/typography`
- Supabase JS 2.44 (auth + realtime + storage), backed by self-hosted Supabase (`notadb`) on self-hosted
- `dompurify` for sanitizing rich text, `sharp` for image processing
- PWA via `vite-plugin-pwa`
- Express (`server.js`) for serving the production build (`npm start`)

## Layout

```
App.tsx               Root component, routing, auth gate
components/
  Auth.tsx            Login / signup
  Sidebar.tsx         Folder tree + nav
  NoteEditor.tsx      Rich text editor
  NoteStream.tsx      List view of notes
  NoteCanvas.tsx      Drawing canvas view
  DrawingCanvas.tsx   Canvas primitive
  editor/             Editor subcomponents
hooks/                useTheme, useNoteTaker, useAudioRecorder, etc.
services/contentMigration.ts   One-off content shape migrations
supabase/             Schema and SQL migrations
deploy/self-hosted/notadb/  Self-hosted Supabase stack kit for self-hosted
supabaseClient.ts     Supabase client singleton
constants.tsx         Default folders / icons / labels
types.ts              Shared TS types
server.js             Express static server for prod
vite.config.ts        Vite config (PWA, React)
vercel.json           Vercel config (SPA rewrites, security headers)
```

## Commands

```bash
npm install
npm run dev       # Vite dev server
npm run build     # Production build to dist/
npm run preview   # Preview built bundle
npm start         # Node/Express serve of dist/ (used when self-hosting)
```

## Env / Secrets

- Master secrets live in **secret-store on self-hosted** (`NOTADB_SUPABASE_*`, rendered to `0600` `~/.config/self-hosted-services/notadb.env` by `deploy/self-hosted/notadb/install.sh`). Never commit, print, or store secrets in GitHub.
- `.env.example` lists `VITE_SB_URL` and `VITE_SB_ANON_KEY` (the `SB_` prefix dodges Vercel's `supabase` env filter). Both are public browser values; Postgres RLS enforces per-user access. Never put private secrets (such as `NOTADB_SUPABASE_SERVICE_ROLE_KEY`) in a `VITE_` variable or Vercel env.
- Local development uses a local/dev `.env.local` (never overwrite a secret-store-managed `.env.local` and avoid pointing local dev at production).

## Backend (Self-Hosted Supabase on self-hosted)

- Dedicated `notadb` Docker Compose stack in `~/.local/share/notadb` (managed via `deploy/self-hosted/notadb/install.sh` and `deploy/self-hosted/notadb/dc`), isolated on subnet `192.0.2.0/24`, gateway `127.0.0.1:3000`, Postgres `127.0.0.1:3000`.
- Exposed over public HTTPS at `https://supabase.example.com` via the `self-hosted-apps` Cloudflare tunnel (API paths `/rest/v1/`, `/auth/v1/`, `/storage/v1/`, `/realtime/v1/` only; Studio is not publicly exposed).
- Email/password signups are open with `ENABLE_EMAIL_AUTOCONFIRM=true` so signup works without outbound SMTP.

## Deploy

- Hosted on the **Stone Labs** Vercel team (`team: "personal"` in assistant-mcp `vercel` router), live at `https://notes.example.com`.
- `vercel.json` builds with Vite (`dist/`), configures SPA rewrites for non-`/assets/` paths, and sets `git.deploymentEnabled: false` so pushes do not trigger unintended Git builds; deploy from `main` via assistant-mcp `vercel` (`deploy_repo`) or Vercel CLI.

## Quirks

- Tailwind v4 means config lives in CSS (`index.css`) via `@theme`, not `tailwind.config.js`.
- `server.js` exists for non-Vercel hosting paths; not used in normal Vercel deploys.
- `MIGRATION_NOTES.md` documents schema/content migrations. Read before touching `services/contentMigration.ts`.
