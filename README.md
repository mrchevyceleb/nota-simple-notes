<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://github.com/user-attachments/assets/0aa67016-6eaf-458a-adb2-6e31a0763ed6" />
</div>

# Nota - Simple Notes

A clean, minimal note-taking PWA with folders, infinite-canvas drawing, and real-time sync powered by self-hosted Supabase.

## Architecture

- **Frontend:** React + TypeScript + Vite PWA deployed on the Stone Labs Vercel team (`https://notes.example.com`).
- **Backend / Database:** Dedicated self-hosted Supabase stack (`notadb`) on self-hosted, exposed over HTTPS at `https://supabase.example.com` via the `self-hosted-apps` Cloudflare tunnel. See [`deploy/self-hosted/notadb/README.md`](deploy/self-hosted/notadb/README.md).
- **Agent REST API:** Reboot-persistent Node service (`nota-api.service`) on self-hosted, exposed over HTTPS at `https://api.example.com` via the `self-hosted-apps` tunnel. See [`docs/API.md`](docs/API.md) for endpoints and usage.
- **Secrets:** Stored in secret-store on self-hosted (`NOTADB_SUPABASE_*`, `NOTA_API_KEY`, `NOTA_API_OWNER_EMAIL`). Only the public `VITE_SB_URL` and `VITE_SB_ANON_KEY` are placed in Vercel environment variables.

## Run Locally

**Prerequisites:** Node.js

1. Clone the repository and install dependencies:
   ```bash
   npm install
   ```
2. Configure `.env.local` for **local or staging** development (do not point local dev at the live production backend, and if secret-store already populated `.env.local` on your machine, keep it as-is):
   ```bash
   # Only if .env.local does not already exist:
   cp -n .env.example .env.local
   ```
   Fill `VITE_SB_URL` and `VITE_SB_ANON_KEY` with your local/dev Supabase URL and anon key.
3. Start the development server:
   ```bash
   npm run dev
   ```
4. Build for production:
   ```bash
   npm run build
   ```
