<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://github.com/user-attachments/assets/0aa67016-6eaf-458a-adb2-6e31a0763ed6" />
</div>

# Nota - Simple Notes

A clean, minimal note-taking PWA with folders, infinite-canvas drawing, and real-time sync powered by self-hosted Supabase.

## Run locally

1. Install Node.js and run `npm ci`.
2. Set up a Supabase project and apply `supabase/schema.sql` followed by the SQL in `supabase/migrations/` in order.
3. Copy `.env.example` to `.env.local`. Set `VITE_SB_URL` and
   `VITE_SB_ANON_KEY` to your project's URL and public anon key.
4. For recovery codes and agent keys, run the [Nota API](docs/API.md) and
   set `VITE_NOTA_API_URL` to its origin.
5. Run `npm run dev`. Use `npm run build` to build the static frontend for deployment.

Supply the same Vite variables to your hosting provider at build time.
