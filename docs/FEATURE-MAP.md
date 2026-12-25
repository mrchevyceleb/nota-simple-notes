# Nota Feature Map

Plain-English map of every real customer screen, route, and API endpoint in Nota. Every link points to the source file that owns it and is checked automatically by [`scripts/slop-guard.mjs`](../scripts/slop-guard.mjs).

---

## Customer Web App Screens & Routes

Served as a React + TypeScript PWA ([`index.tsx`](../index.tsx), [`App.tsx`](../App.tsx), [`vite.config.ts`](../vite.config.ts)).

| Screen / Route | What the customer sees and does | Primary files |
|---|---|---|
| **Sign-In & Account Entry** (`/`, signed out) | Sign in with email and password, request a password reset when SMTP is enabled, or sign up if open signups are turned on. Expired invite/recovery hash links (`#error_code=otp_expired`) clear cleanly with a helpful toast. | [`components/Auth.tsx`](../components/Auth.tsx), [`App.tsx`](../App.tsx) |
| **Two-Factor Challenge & Recovery Unlock** (`/`, signed in at `aal1` with verified MFA) | Enter a 6-digit authenticator TOTP code or unlock with a single-use recovery code. Fails closed if live 2FA status cannot be confirmed. | [`components/MfaChallenge.tsx`](../components/MfaChallenge.tsx), [`services/securityApi.ts`](../services/securityApi.ts), [`App.tsx`](../App.tsx) |
| **Invite & Recovery Password Setup** (`/` from `#type=invite` or `#type=recovery`) | Choose a password after clicking an invite or password-reset email link (shown after MFA if enabled, persisted across reload for that session only). | [`supabaseClient.ts`](../supabaseClient.ts), [`components/PasswordForm.tsx`](../components/PasswordForm.tsx), [`App.tsx`](../App.tsx) |
| **Notebook Stream & Folder Sidebar** (`/`, signed in) | Browse All Notes or filter by color-coded folder, live search (`Cmd/Ctrl+K`), toggle grid/list view, pin or delete notes, drag notes onto folders, and create/rename/recolor/reorder/delete folders with live Supabase Realtime sync. | [`components/NoteStream.tsx`](../components/NoteStream.tsx), [`components/Sidebar.tsx`](../components/Sidebar.tsx), [`components/NoteCard.tsx`](../components/NoteCard.tsx), [`components/EmptyNotebookState.tsx`](../components/EmptyNotebookState.tsx), [`hooks/useNoteTaker.ts`](../hooks/useNoteTaker.ts) |
| **Quick-Capture PWA Shortcut** (`/?action=new`) | Home-screen shortcut that immediately creates a new note in the active or Quick Notes folder, opens the editor, and strips `?action=new` so refreshing never duplicates notes. | [`public/manifest.json`](../public/manifest.json), [`App.tsx`](../App.tsx) |
| **Note Editor & Infinite Canvas** (`/#/note/:id`) | Edit rich text (click-anywhere desktop text boxes, sanitized HTML, tables, checklists), draw with pen/highlighter/eraser, customize paper style/color/font size, export `.rtf` or `.txt`, and recover unsaved local drafts. Isolated inside a per-note error boundary. | [`components/NoteEditor.tsx`](../components/NoteEditor.tsx), [`components/NoteCanvas.tsx`](../components/NoteCanvas.tsx), [`components/DrawingCanvas.tsx`](../components/DrawingCanvas.tsx), [`components/editor/EditableTextBlock.tsx`](../components/editor/EditableTextBlock.tsx), [`components/editor/EditorToolbar.tsx`](../components/editor/EditorToolbar.tsx), [`components/editor/DrawingPopover.tsx`](../components/editor/DrawingPopover.tsx), [`components/editor/TextColorPopover.tsx`](../components/editor/TextColorPopover.tsx), [`components/editor/PaperOptionsPopover.tsx`](../components/editor/PaperOptionsPopover.tsx), [`components/editor/ExportPopover.tsx`](../components/editor/ExportPopover.tsx), [`utils/sanitize.ts`](../utils/sanitize.ts), [`utils/noteExport.ts`](../utils/noteExport.ts), [`components/ErrorBoundary.tsx`](../components/ErrorBoundary.tsx) |
| **Voice Dictation Bar** (inside Note Editor) | Record speech from the browser microphone as 16 kHz WAV via AudioWorklet, send chunks to `POST /v1/dictation`, and insert cleaned text at the cursor. | [`components/editor/DictationBar.tsx`](../components/editor/DictationBar.tsx), [`hooks/useDictation.ts`](../hooks/useDictation.ts), [`utils/dictation/capture.ts`](../utils/dictation/capture.ts), [`utils/dictation/insertText.ts`](../utils/dictation/insertText.ts), [`utils/dictation/pcm-worklet.js`](../utils/dictation/pcm-worklet.js) |
| **Theme Studio Sheet** (opened from Sidebar, Stream, or Editor) | Pick curated looks, fonts, scenic/animated backdrops, light/dark mode, and accent/surface tweaks, synced across devices via `public.user_preferences`. | [`components/theme-studio/ThemeStudioSheet.tsx`](../components/theme-studio/ThemeStudioSheet.tsx), [`components/theme-studio/LookMiniCard.tsx`](../components/theme-studio/LookMiniCard.tsx), [`components/theme-studio/FontsTab.tsx`](../components/theme-studio/FontsTab.tsx), [`components/theme-studio/BackgroundsTab.tsx`](../components/theme-studio/BackgroundsTab.tsx), [`components/theme-studio/TuneTab.tsx`](../components/theme-studio/TuneTab.tsx), [`components/ThemeBackdrop.tsx`](../components/ThemeBackdrop.tsx), [`hooks/useThemeStudio.tsx`](../hooks/useThemeStudio.tsx), [`services/themeSync.ts`](../services/themeSync.ts) |
| **Security & 2FA Modal** (opened from Sidebar or post-recovery banner) | Enroll or remove TOTP authenticator apps, generate/download single-use recovery codes, change account password, and create or revoke Agent API keys. | [`components/SecurityModal.tsx`](../components/SecurityModal.tsx), [`components/PasswordForm.tsx`](../components/PasswordForm.tsx), [`services/securityApi.ts`](../services/securityApi.ts) |
| **Background PWA Auto-Update** (automatic) | Silently reloads open tabs after a new service worker takes control once the tab is hidden and the editor is idle; clears any legacy `supabase-api` cache on activation. | [`utils/appUpdate.ts`](../utils/appUpdate.ts), [`public/sw-purge-api-cache.js`](../public/sw-purge-api-cache.js), [`vite.config.ts`](../vite.config.ts) |

---

## Standalone Static Web Host

| Route | Purpose | Files |
|---|---|---|
| `GET /*` | Serves the built `dist/` SPA with security headers (`nosniff`, `X-Frame-Options: DENY`, HSTS) and falls back non-asset paths to `index.html`. | [`server.js`](../server.js), [`vercel.json`](../vercel.json) |

---

## Standalone Nota API Endpoints

Zero-framework Node HTTP service ([`api/server.mjs`](../api/server.mjs), full reference in [`docs/API.md`](API.md)). Enforces HTTPS on all non-loopback traffic, rejects query-string tokens, and applies isolated per-IP / per-key / per-user rate limits ([`api/rate-limit.mjs`](../api/rate-limit.mjs)).

### Public / Operator Health Endpoints (No Auth)

| Method & Path | Purpose | Files |
|---|---|---|
| `GET` / `HEAD /` | Service banner and supported v1 endpoint summary. | [`api/server.mjs`](../api/server.mjs), [`api/routes.mjs`](../api/routes.mjs) |
| `GET` / `HEAD /health` | Liveness check (`{ ok: true, service: "nota-api" }`). | [`api/server.mjs`](../api/server.mjs), [`api/routes.mjs`](../api/routes.mjs) |

### Browser Security & Dictation Endpoints (Live Supabase User JWT + CORS Allowlist)

Authenticated via HS256 JWT + live GoTrue `/auth/v1/user` + live Postgres `get_live_session_state` ([`api/auth.mjs`](../api/auth.mjs)).

| Method & Path | Purpose | Files |
|---|---|---|
| `GET /v1/auth/mfa/recovery-codes/status` | Return whether verified MFA is active and how many recovery codes remain (requires AAL2 if MFA is enabled). | [`api/server.mjs`](../api/server.mjs), [`api/mfa-routes.mjs`](../api/mfa-routes.mjs) |
| `POST /v1/auth/mfa/recovery-codes` | Atomically generate and store 8 scrypt-hashed single-use recovery codes bound to the active factor (requires live AAL2). | [`api/server.mjs`](../api/server.mjs), [`api/mfa-routes.mjs`](../api/mfa-routes.mjs) |
| `POST /v1/auth/mfa/recover` | Verify and consume one recovery code, revoke all other sessions, and remove existing MFA factors (allowed at AAL1; rate-limited per user and IP). | [`api/server.mjs`](../api/server.mjs), [`api/mfa-routes.mjs`](../api/mfa-routes.mjs) |
| `GET /v1/auth/keys` | List the signed-in user's Agent API keys under Postgres RLS. | [`api/server.mjs`](../api/server.mjs), [`api/mfa-routes.mjs`](../api/mfa-routes.mjs) |
| `POST /v1/auth/keys` | Create a SHA-256-hashed `nota_*` Agent API key and return the plaintext secret once. | [`api/server.mjs`](../api/server.mjs), [`api/mfa-routes.mjs`](../api/mfa-routes.mjs) |
| `DELETE /v1/auth/keys/:id` | Revoke an active Agent API key. | [`api/server.mjs`](../api/server.mjs), [`api/mfa-routes.mjs`](../api/mfa-routes.mjs) |
| `POST /v1/dictation` | Transcribe a 16 kHz WAV audio body with server-side Groq STT and lightly clean punctuation/fillers (requires AAL2 if MFA is enabled). | [`api/server.mjs`](../api/server.mjs), [`api/dictation.mjs`](../api/dictation.mjs) |

### Agent REST API Endpoints (Hashed `nota_*` Bearer Key → Minted User RLS JWT)

Every data query runs through PostgREST ([`api/supabase.mjs`](../api/supabase.mjs)) as a short-lived minted per-user JWT so Postgres RLS enforces ownership and live key revocation ([`api/auth.mjs`](../api/auth.mjs)).

| Method & Path | Purpose | Files |
|---|---|---|
| `GET /v1/me` | Verify API key and return owner `user_id`, `folder_count`, and `note_count`. | [`api/routes.mjs`](../api/routes.mjs) |
| `GET /v1/folders` | List folders with exact note counts (pass `?include_notes=true` to embed notes). | [`api/routes.mjs`](../api/routes.mjs) |
| `POST /v1/folders` | Create a folder (`name`, optional `color_index` `0..3`). | [`api/routes.mjs`](../api/routes.mjs) |
| `GET /v1/folders/:id` | Fetch one folder with all of its notes. | [`api/routes.mjs`](../api/routes.mjs) |
| `PATCH /v1/folders/:id` | Rename or recolor a folder. | [`api/routes.mjs`](../api/routes.mjs) |
| `DELETE /v1/folders/:id` | Delete a folder and its notes. | [`api/routes.mjs`](../api/routes.mjs) |
| `GET /v1/notes` | List or search notes (`q`, `folder_id`, `folder`, `pinned`, `limit`, `offset`). | [`api/routes.mjs`](../api/routes.mjs) |
| `POST /v1/notes` | Create a note from `markdown`, `text`, `html`, or `content`, plus optional `add_strokes` and paper/pin settings. | [`api/routes.mjs`](../api/routes.mjs), [`api/content.mjs`](../api/content.mjs), [`api/markdown.mjs`](../api/markdown.mjs) |
| `GET /v1/notes/:id` | Read one note with extracted plain `text`, sanitized `html`, raw `content`, and drawing stats. | [`api/routes.mjs`](../api/routes.mjs), [`api/content.mjs`](../api/content.mjs) |
| `PATCH /v1/notes/:id` | Update title/metadata, replace or append rich text, or add/clear drawings using optimistic CAS on `updated_at`. | [`api/routes.mjs`](../api/routes.mjs), [`api/content.mjs`](../api/content.mjs) |
| `POST /v1/notes/:id/move` | Move a note into another folder by `folder_id` or `folder` name. | [`api/routes.mjs`](../api/routes.mjs) |
| `DELETE /v1/notes/:id` | Delete one note. | [`api/routes.mjs`](../api/routes.mjs) |

---

## Operator Database, Hosting & Tooling

| Surface | Purpose | Files |
|---|---|---|
| **Supabase Schema, RLS & Realtime** | Defines `folders`, `notes`, `api_keys`, `mfa_recovery_codes`, `delete_events`, and `user_preferences`, all protected by RLS + `public.mfa_satisfied()`. | [`supabase/schema.sql`](../supabase/schema.sql), [`supabase/migrations`](../supabase/migrations), [`MIGRATION_NOTES.md`](../MIGRATION_NOTES.md) |
| **Icon Generator** | Regenerates PWA PNG icons from source SVGs. | [`scripts/generate-icons.js`](../scripts/generate-icons.js) |
| **Living Slop Guard & CI** | Checks for secrets, swallowed errors, oversized bug fixes, mock-heavy tests, broken Feature Map links, and Nota-specific issues. Blocks [`AGENTS.md`](../AGENTS.md) over 500 words or [`CLAUDE.md`](../CLAUDE.md) over 50. | [`scripts/slop-guard.mjs`](../scripts/slop-guard.mjs), [`.github/workflows/slop-guard.yml`](../.github/workflows/slop-guard.yml) |
