# Nota

Nota is a React and TypeScript PWA. Supabase manages auth, data, storage, and
Realtime. The standalone Node API in `api/` exposes notes and folders for
agents and handles recovery codes and agent-key management for the web app.

- `components/` contains the editor, drawing canvas, and security settings.
- `services/` contains the client-side API and data services.
- `supabase/` contains the database schema, migrations, and RLS policies.

Use `npm run dev` for the Vite development server and `npm run build` to
verify the frontend. Follow the [README](README.md) for environment variables
and the [API guide](docs/API.md) to run the API.
