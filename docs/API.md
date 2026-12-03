# Nota Agent REST API

Public base URL: **`https://api.example.com`**

Every write goes through Nota's Postgres + Row Level Security as the key's owner, so changes appear **live** in open Nota tabs (`https://notes.example.com`) via Supabase Realtime.

---

## Authentication

Pass your API key in the `Authorization` header (query-string tokens are rejected):

```bash
NOTA_API_KEY="$(< ~/.config/self-hosted-services/secret-store/values/NOTA_API_KEY)"
curl -H "Authorization: Bearer $NOTA_API_KEY" https://api.example.com/v1/me
```

- **Credential location (self-hosted secret-store):** `NOTA_API_KEY` (`~/.config/self-hosted-services/secret-store/values/NOTA_API_KEY`, mode `0600`). Never print, log, or commit it.
- **Scoping:** `NOTA_API_KEY` is bound to Matt's Nota account (`NOTA_API_OWNER_EMAIL` in secret-store). Per-user keys in `public.api_keys` are bound to a single `user_id`. All data queries run with a minted `authenticated` JWT enforced by Postgres RLS — an agent can never read or modify another user's notes or folders.
- **Re-binding owner email (self-hosted admin):** `deploy/self-hosted/nota-api/bind-owner.sh <email>`.
- **Minting an additional per-user key (self-hosted admin):** `deploy/self-hosted/nota-api/mint-key.sh <email> "Key Name" /path/to/0600/file`.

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
| `POST` | `/v1/notes` | Create note (`title`, `text` / `html` / `content`, `folder_id` or `folder`, paper/pin options) |
| `GET` | `/v1/notes/:id` | Read one note (includes `text`, `html`, `content`, `has_drawings`, `stroke_count`) |
| `PATCH` | `/v1/notes/:id` | Edit title, text (`text` / `append_text` / `html` / `append_html` / `content`), pin, paper options, folder, or drawings (`add_strokes`, `clear_drawings`) |
| `POST` | `/v1/notes/:id/move` | Move note to another folder (`folder_id` or `folder`) |
| `DELETE` | `/v1/notes/:id` | Delete one note |

---

## Quick Examples

### 1. List folders
```bash
curl -sS -H "Authorization: Bearer $NOTA_API_KEY" \
  https://api.example.com/v1/folders
```

### 2. Create a folder
```bash
curl -sS -X POST https://api.example.com/v1/folders \
  -H "Authorization: Bearer $NOTA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"Trip Ideas","color_index":0}'
```

### 3. Create a note (by folder name or `folder_id`; omit both for Quick Notes)
```bash
curl -sS -X POST https://api.example.com/v1/notes \
  -H "Authorization: Bearer $NOTA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "folder": "Trip Ideas",
    "title": "Big Sur Weekend",
    "text": "Stop at Bixby Bridge\n\nCoffee in Carmel-by-the-Sea",
    "paper_color": "yellow",
    "paper_style": "wide",
    "is_pinned": true
  }'
```

### 4. Search notes
```bash
curl -sS -H "Authorization: Bearer $NOTA_API_KEY" \
  "https://api.example.com/v1/notes?q=Big+Sur&limit=20"
```

### 5. Append text or edit a note (preserves existing drawings!)
```bash
curl -sS -X PATCH "https://api.example.com/v1/notes/$NOTE_ID" \
  -H "Authorization: Bearer $NOTA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "append_text": "Pack a light jacket for sunset.",
    "is_pinned": true
  }'
```

### 6. Move a note to another folder
```bash
curl -sS -X POST "https://api.example.com/v1/notes/$NOTE_ID/move" \
  -H "Authorization: Bearer $NOTA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"folder":"Quick Notes"}'
```

### 7. Delete a note or folder
```bash
curl -sS -X DELETE -H "Authorization: Bearer $NOTA_API_KEY" \
  "https://api.example.com/v1/notes/$NOTE_ID"
```

---

## Field Reference

- **Note body fields (mutually exclusive):**
  - `text` — plain text (`\n\n` becomes paragraphs, `\n` becomes line breaks). Safely HTML-escaped. Preserves drawings on `PATCH`.
  - `append_text` (`PATCH` only) — appends plain text to the note's text block while preserving existing text and drawings.
  - `html` / `append_html` — sanitized HTML subset (`p`, `br`, `b`, `i`, `u`, `s`, `ul`, `ol`, `li`, `h1`–`h6`, `a`, `img`, `code`, `pre`, `blockquote`).
  - `content` — full Nota `CanvasBlock[]` array (`canvas-text`, `canvas-drawing`, `canvas-image`, `audio`).
- **Drawings:** `add_strokes` accepts `[{ points: [{ x, y }, ...], color?: "#1E293B", strokeWidth?: 4, tool?: "pen" | "highlighter" }]`; `clear_drawings: true` clears drawing blocks without touching text.
- **Paper & styling:** `paper_style` (`blank` | `wide` | `college` | `grid` | `dotted`), `paper_color` (`white` | `yellow`), `font_size` (`small` | `medium` | `large`), `is_pinned` (`boolean`), folder `color_index` (`0` = blue, `1` = yellow, `2` = green, `3` = pink, or `null`).
- **Errors:** JSON `{ "error": "<code>", "message": "<human explanation>" }` with standard HTTP codes (`400`, `401`, `404`, `405`, `409`, `413`, `502`, `503`). A `409` with `"error": "concurrent_modification"` means another tab or agent updated the note at the same instant and is safe to retry.
