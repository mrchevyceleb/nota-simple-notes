# Living Slop Guard, Feature Map, and CI check

## Focus
Add a lean, zero-dependency living Slop Guard, a plain-English Feature Map, and a GitHub Actions CI workflow to catch repeatable Nota bugs and code bloat in under a second without false alarms.

## What changed
- Added `scripts/slop-guard.mjs` (286 lines, zero dependencies, diff and `--full` modes) and wired `"guard": "node scripts/slop-guard.mjs"` in `package.json`.
  - Universal checks: hardcoded secrets (API tokens, JWTs, server secret literals, Postgres URLs), swallowed critical errors (empty or comment-only catch blocks wrapping critical DB/auth/save ops, and statement-scoped `.catch(() => {})`), oversized bug-fix diffs (>150 net lines), mock test dumps, and broken Feature Map links.
  - Three Nota-specific scar checks: `unsanitized-html` (forbids `dangerouslySetInnerHTML` and raw `.innerHTML =` without `sanitizeHtml()`), `rls-and-secret-boundary` (forbids server secret names including `VITE_`-prefixed ones in frontend code and `serviceRoleKey` inside `api/routes.mjs`), and `supabase-rls-and-anon-lock` (requires `ENABLE ROW LEVEL SECURITY` on new tables, forbids `DISABLE ROW LEVEL SECURITY`, and forbids `GRANT ... TO anon`).
- Added `docs/FEATURE-MAP.md` documenting every real customer screen, PWA shortcut route, static server route, standalone API endpoint, and operator surface with verified relative repo links.
- Added `.github/workflows/slop-guard.yml` running diff mode (on PRs against `origin/<base_ref>` and on pushes to `main` against `github.event.before`) plus `--full` mode with `fetch-depth: 0` and zero npm install overhead.

## Bugs found and root causes
- Initial `walkRepo()` scanned disk directly and false-alarmed on gitignored `.env.local` and `api/.env`. Fixed by switching `--full` to `git ls-files --cached --others --exclude-standard`.
- Initial `rls-and-secret-boundary` regex used a leading word boundary that missed `VITE_SUPABASE_SERVICE_ROLE_KEY` and `VITE_GROQ_API_KEY`. Fixed to allow an optional `VITE_` prefix.
- Initial SQL check missed `DISABLE ROW LEVEL SECURITY` and unprefixed `CREATE TABLE` statements. Fixed to catch both.
- Initial `isBugfixChange` check did not pass `--no-merges` to `git log`, allowing GitHub's synthetic PR merge commit to bypass the all-`fix:` commit check. Fixed by adding `--no-merges`.
- Check 2 Checker A found that `components/NoteEditor.tsx:342` calls `onUpdateNoteRef.current(...)`, which slipped past `onUpdateNote(`. Fixed by updating the matcher to `onUpdateNote(?:Ref\.current)?\(` and verifying locally against a mutated copy of `components/NoteEditor.tsx`.

## Gotchas for future agents
- Local `main` in this worktree may lag behind `origin/main`; `scripts/slop-guard.mjs` checks `origin/main` before local `main` when no `--base` ref is provided.
- `scripts/slop-guard.mjs` requires zero `node_modules` and finishes in ~30-90ms. Keep new rules lean and proven against real scars only.

## Open items
- Check 2 Checker B (Sonnet 5.5) passed all 5 flows; Check 2 Checker A (GPT-6.2 Sol) failed on `onUpdateNoteRef.current(...)` in `components/NoteEditor.tsx:342`. That final 1-line regex fix is applied and verified locally (`fixed, not re-checked`), so the PR is left open unmerged per `/no-crap-allowed` rules.
- No backend, database, or hosting deployment is needed (tooling, docs, and CI workflow only).

## How to verify
- Run `npm run guard` and `npm run guard -- --full` and confirm both exit 0 in under 1 second.
- Check GitHub Actions `Slop Guard` workflow run on the open PR.
- Optionally test `components/NoteEditor.tsx:343` by replacing its catch body with a comment in a scratch clone and confirming `node scripts/slop-guard.mjs` exits 1 with `[swallowed-critical-error]`.

## Anything else
No existing app UI, navigation, routes, or runtime behavior were changed.
