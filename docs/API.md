# Nota Agent REST API

The API is a standalone Node.js service. Copy `api/.env.example` to `api/.env`
and supply the database settings for your Supabase project. Set
`NOTA_API_ALLOWED_ORIGINS` to the comma-separated web app origins that can call it.

```bash
node --env-file=api/.env api/server.mjs
```

For remote use, serve the API over HTTPS. Set `VITE_NOTA_API_URL` to the same
origin when building the web app. The examples below use `NOTA_API_URL` set
to your API origin and `NOTA_API_KEY` set to a key from **Security & 2FA →
Agent API Keys**.

Every write goes through Nota's Postgres + Row Level Security as the key's owner, so changes appear **live** in open Nota tabs via Supabase Realtime.

---

## Authentication

Pass your API key in the `Authorization` header (query-string tokens are rejected):

```bash
curl -H "Authorization: Bearer $NOTA_API_KEY" "$NOTA_API_URL/v1/me"
```

Each key is scoped to its owner under Postgres Row Level Security. The database
stores a hash of the key. Use **Security & 2FA → Agent API Keys** to create or
revoke keys. The default authenticated limit is 60 requests per minute.
Requests over the limit receive HTTP 429 with a `Retry-After` header.

---

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health` | Health check (no auth) |
| `GET` | `/v1/me` | Verify auth + get `user_id`, `folder_count`, `note_count` |
| `GET` | `/v1/folders` | List folders (`?include_notes=true` to embed notes) |
| `POST` | `/v1/folders` | Create folder (`name`, optional `color_index` `0..3`) |
| `GET` | `/v1/folders/:id` | Get one folder with its notes |
| `PATCH` | `/v1/folders/:id` | Rename (`name`) or recolor (`color_index`: `0..3` or `null`) |
| `DELETE` | `/v1/folders/:id` | Delete folder and its notes |
| `GET` | `/v1/notes` | List/search notes (`q`, `folder_id`, `folder`, `pinned`, `limit`, `offset`) |
| `POST` | `/v1/notes` | Create note (`title`, `markdown` / `text` / `html` / `content`, `folder_id` or `folder`, paper/pin options) |
| `GET` | `/v1/notes/:id` | Read one note (includes `text`, `html`, `content`, `has_drawings`, `stroke_count`) |
| `PATCH` | `/v1/notes/:id` | Edit title, body (`markdown` / `append_markdown` / `text` / `append_text` / `html` / `append_html` / `content`), pin, paper options, folder, or drawings (`add_strokes`, `clear_drawings`) |
| `POST` | `/v1/notes/:id/move` | Move note to another folder (`folder_id` or `folder`) |
| `DELETE` | `/v1/notes/:id` | Delete one note |
| `GET` | `/v1/dictation` | Check voice dictation availability (Supabase user JWT, CORS) |
| `POST` | `/v1/dictation/chunks` | Transcribe a 16kHz WAV chunk via server-side Groq (`GROQ_API_KEY`, Supabase user JWT, CORS) |

---

## Quick Examples

### 1. List folders
```bash
curl -sS -H "Authorization: Bearer $NOTA_API_KEY" \
  "$NOTA_API_URL/v1/folders"
```

### 2. Create a folder
```bash
curl -sS -X POST "$NOTA_API_URL/v1/folders" \
  -H "Authorization: Bearer $NOTA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"Trip Ideas","color_index":0}'
```

### 3. Create a note (by folder name or `folder_id`; omit both for Quick Notes)
```bash
curl -sS -X POST "$NOTA_API_URL/v1/notes" \
  -H "Authorization: Bearer $NOTA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "folder": "Trip Ideas",
    "title": "Big Sur Weekend",
    "markdown": "## Route\n\n- Stop at **Bixby Bridge**\n- Coffee in [Carmel-by-the-Sea](https://www.carmelcalifornia.com)\n\n| Stop | Drive Time | Notes |\n|---|---|---|\n| Bixby Bridge | 25 min | Best light near sunset |\n| Carmel | 15 min | Park near Ocean Ave |",
    "paper_color": "yellow",
    "paper_style": "wide",
    "is_pinned": true
  }'
```

### 4. Search notes
```bash
curl -sS -H "Authorization: Bearer $NOTA_API_KEY" \
  "$NOTA_API_URL/v1/notes?q=Big+Sur&limit=20"
```

### 5. Append markdown or text (preserves existing content and drawings!)
```bash
curl -sS -X PATCH "$NOTA_API_URL/v1/notes/$NOTE_ID" \
  -H "Authorization: Bearer $NOTA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "append_markdown": "### Packing\n\n- [ ] Light jacket for sunset\n- [ ] Camera charger",
    "is_pinned": true
  }'
```

### 6. Move a note to another folder
```bash
curl -sS -X POST "$NOTA_API_URL/v1/notes/$NOTE_ID/move" \
  -H "Authorization: Bearer $NOTA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"folder":"Quick Notes"}'
```

### 7. Delete a note or folder
```bash
curl -sS -X DELETE -H "Authorization: Bearer $NOTA_API_KEY" \
  "$NOTA_API_URL/v1/notes/$NOTE_ID"
```

---

## Field Reference

- **Note body fields (mutually exclusive):**
  - `markdown` — converts Markdown into sanitized Nota rich text (headings `#`–`######`, bold, italic, strikethrough, bullet/numbered/task lists, clickable links, inline code, fenced code blocks, blockquotes, horizontal rules, and GFM pipe tables). Preserves drawings on `PATCH`.
  - `append_markdown` (`PATCH` only) — converts Markdown to sanitized Nota rich text and appends it to the note's text block while preserving existing content and drawings.
  - `text` — plain text (`\n\n` becomes paragraphs, `\n` becomes line breaks). If Markdown syntax is detected (headings, lists, links, bold/italic, code, blockquotes, pipe tables), it is automatically converted to sanitized rich text so agents never leave raw Markdown behind. Plain text without Markdown stays untouched and safely HTML-escaped. Preserves drawings on `PATCH`.
  - `append_text` (`PATCH` only) — appends plain text (or auto-converted Markdown when detected) while preserving existing content and drawings.
  - `html` / `append_html` — sanitized HTML subset (`p`, `br`, `div`, `span`, `b`, `strong`, `i`, `em`, `u`, `s`, `del`, `sub`, `sup`, `ul`, `ol`, `li`, `h1`–`h6`, `a`, `img`, `code`, `pre`, `blockquote`, `hr`, `table`, `thead`, `tbody`, `tfoot`, `tr`, `th`, `td`, `caption`, `colgroup`, `col`).
  - `content` — full Nota `CanvasBlock[]` array (`canvas-text`, `canvas-drawing`, `canvas-image`, `audio`).
- **Drawings:** `add_strokes` accepts `[{ points: [{ x, y }, ...], color?: "#1E293B", strokeWidth?: 4, tool?: "pen" | "highlighter" }]`; `clear_drawings: true` clears drawing blocks without touching text.
- **Paper & styling:** `paper_style` (`blank` | `wide` | `college` | `grid` | `dotted`), `paper_color` (`white` | `yellow`), `font_size` (`small` | `medium` | `large`), `is_pinned` (`boolean`), folder `color_index` (`0` = blue, `1` = yellow, `2` = green, `3` = pink, or `null`).
- **Errors:** JSON `{ "error": "<code>", "message": "<human explanation>" }` with standard HTTP codes (`400`, `401`, `403`, `404`, `405`, `409`, `413`, `426`, `429`, `502`, `503`). A `409` with `"error": "concurrent_modification"` means another tab or agent updated the note at the same instant and is safe to retry. A `429` includes a `Retry-After` header in seconds.
