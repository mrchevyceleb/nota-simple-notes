# Nota password setup

## Focus
Let invited and returning users choose a password and get straight to their notebook.

## What changed
- `supabaseClient.ts` captures the invite or recovery session ID before Supabase clears the fragment.
- `App.tsx` shows setup after MFA, confirms success, and explains expired links.
- `components/PasswordForm.tsx` also handles password changes inside `components/SecurityModal.tsx`.

## Bugs found and root causes
Invites arrive as ordinary sign-ins. By the time the app reads the session, the link type is gone. A session-specific marker keeps setup available across reloads and MFA without prompting unrelated logins.

## Gotchas for future agents
Use local Supabase with HS256 signing to test the standalone Nota API. The default CLI stack uses ES256. Vercel Git deployment is disabled in `vercel.json`.

## Open items
No schema, API, sign-up or mail changes required.

## How to verify
Build with `npm run build` and run `npx tsc --noEmit`. On local Supabase, open generated invite and recovery links at 1440 and 390 px in both themes. Check a reload, mismatch, save, sign-in, and a change in Security & 2FA. Verify the authenticator challenge precedes setup and a second account cannot see the first account's notes, keys or recovery codes.

## Anything else
The local MFA account retained its note, eight unused recovery codes and one agent key after both password updates.
