# Working on Nota

Nota is a React and TypeScript note-taking PWA with Supabase sync.

- Follow the [README](README.md) for local setup. Use a development project and preserve any existing `.env.local`. Never commit secrets or put them in `VITE_*` variables.
- Use the [development guide](docs/DEVELOPMENT.md) for architecture and hosting, the [feature map](docs/FEATURE-MAP.md) to find code by screen or endpoint, and the [API guide](docs/API.md) to run the Node service.
- Read the [migration notes](MIGRATION_NOTES.md) before changing `services/contentMigration.ts`. Preserve existing notes and drawings.
- Run `npm run dev` for local development and `npm run build` to verify frontend changes.
- Run `npm run guard` for the diff and `npm run guard -- --full` for the whole repository.

Keep this file within 500 words and `CLAUDE.md` within 50. Put detailed references in `docs/`.
