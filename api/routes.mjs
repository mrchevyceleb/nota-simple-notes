import { ApiError, assertUuid } from './errors.mjs';
import { restRequest, restSelectAll, restCount } from './supabase.mjs';
import {
  PAPER_STYLES,
  PAPER_COLORS,
  FONT_SIZES,
  textToRichHtml,
  markdownToRichHtml,
  sanitizeHtml,
  makeCanvasTextBlock,
  validateStrokes,
  validateRawContentBlocks,
  applyTextUpdateToBlocks,
  appendStrokesToBlocks,
  clearDrawingsFromBlocks,
  formatNoteResponse,
} from './content.mjs';

// Matches `FOLDER_COLORS_DATA` in constants.tsx (0=blue, 1=yellow, 2=green, 3=pink).
const MAX_FOLDER_COLOR_INDEX = 3;
const MAX_CAS_RETRIES = 3;

function parseFolderName(value) {
  if (typeof value !== 'string') {
    throw new ApiError(400, 'invalid_name', 'Folder name must be a string.');
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new ApiError(400, 'invalid_name', 'Folder name cannot be empty.');
  }
  if (trimmed.length > 120) {
    throw new ApiError(400, 'invalid_name', 'Folder name must be 120 characters or fewer.');
  }
  return trimmed;
}

function parseColorIndex(value) {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_FOLDER_COLOR_INDEX) {
    throw new ApiError(
      400,
      'invalid_color_index',
      `color_index must be an integer from 0 to ${MAX_FOLDER_COLOR_INDEX} (0=blue, 1=yellow, 2=green, 3=pink), or null.`
    );
  }
  return value;
}

function parseNoteTitle(value) {
  if (typeof value !== 'string') {
    throw new ApiError(400, 'invalid_title', 'title must be a string.');
  }
  if (value.length > 500) {
    throw new ApiError(400, 'invalid_title', 'title must be 500 characters or fewer.');
  }
  return value;
}

function parsePaperStyle(value) {
  if (typeof value !== 'string' || !PAPER_STYLES.has(value)) {
    throw new ApiError(400, 'invalid_paper_style', `paper_style must be one of: ${Array.from(PAPER_STYLES).join(', ')}.`);
  }
  return value;
}

function parsePaperColor(value) {
  if (typeof value !== 'string' || !PAPER_COLORS.has(value)) {
    throw new ApiError(400, 'invalid_paper_color', `paper_color must be one of: ${Array.from(PAPER_COLORS).join(', ')}.`);
  }
  return value;
}

function parseFontSize(value) {
  if (typeof value !== 'string' || !FONT_SIZES.has(value)) {
    throw new ApiError(400, 'invalid_font_size', `font_size must be one of: ${Array.from(FONT_SIZES).join(', ')}.`);
  }
  return value;
}

function parseBoolean(value, fieldName) {
  if (typeof value !== 'boolean') {
    throw new ApiError(400, `invalid_${fieldName}`, `${fieldName} must be a boolean.`);
  }
  return value;
}

function sortFolders(folders) {
  return [...folders].sort((a, b) => {
    const t = String(a.created_at || '').localeCompare(String(b.created_at || ''));
    return t !== 0 ? t : String(a.id).localeCompare(String(b.id));
  });
}

function sortNotes(notes) {
  return [...notes].sort((a, b) => {
    const pinDiff = Number(Boolean(b.is_pinned)) - Number(Boolean(a.is_pinned));
    if (pinDiff !== 0) return pinDiff;
    const t = String(b.updated_at || '').localeCompare(String(a.updated_at || ''));
    return t !== 0 ? t : String(a.id).localeCompare(String(b.id));
  });
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

async function listUserFolders(config, auth) {
  const rows = await restSelectAll(config, {
    path: 'folders?select=id,name,color_index,created_at',
    bearer: auth.userJwt,
  });
  return sortFolders(rows);
}

function findFolderByName(folders, rawName) {
  const rawExact = folders.find(f => f.name === rawName);
  if (rawExact) return rawExact;

  const trimmed = rawName.trim();
  const trimmedMatches = folders.filter(f => f.name.trim() === trimmed);
  if (trimmedMatches.length === 1) return trimmedMatches[0];
  if (trimmedMatches.length > 1) {
    const labels = trimmedMatches.map(f => `"${f.name}" (${f.id})`).join(', ');
    throw new ApiError(
      409,
      'ambiguous_folder_name',
      `Multiple folders match "${trimmed}" (${labels}). Pass exact name or folder_id.`
    );
  }

  const lower = trimmed.toLowerCase();
  const matches = folders.filter(f => f.name.trim().toLowerCase() === lower);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    const labels = matches.map(f => `"${f.name}" (${f.id})`).join(', ');
    throw new ApiError(
      409,
      'ambiguous_folder_name',
      `Multiple folders match "${trimmed}" case-insensitively (${labels}). Pass exact casing or folder_id.`
    );
  }
  return null;
}

async function resolveTargetFolder(config, auth, { folder_id, folder, allowDefault = false }) {
  if (folder_id !== undefined && folder !== undefined) {
    throw new ApiError(400, 'ambiguous_folder', 'Provide either folder_id or folder (name), not both.');
  }

  const folders = await listUserFolders(config, auth);

  if (folder_id !== undefined) {
    const id = assertUuid(folder_id, 'folder_id');
    const found = folders.find(f => f.id === id);
    if (!found) {
      throw new ApiError(404, 'folder_not_found', `Folder ${id} was not found.`);
    }
    return { folder: found, folders };
  }

  if (folder !== undefined) {
    const name = parseFolderName(folder);
    const found = findFolderByName(folders, name);
    if (!found) {
      throw new ApiError(404, 'folder_not_found', `Folder "${name}" was not found.`);
    }
    return { folder: found, folders };
  }

  if (!allowDefault) {
    throw new ApiError(400, 'missing_folder', 'Provide folder_id or folder (name).');
  }

  // Always default to "Quick Notes" (matching docs/API.md), creating it if absent.
  const quick = folders.find(f => f.name.trim().toLowerCase() === 'quick notes');
  if (quick) return { folder: quick, folders };

  try {
    const created = await restRequest(config, {
      method: 'POST',
      path: 'folders',
      bearer: auth.userJwt,
      prefer: 'return=representation',
      body: { name: 'Quick Notes', color_index: 1 },
    });
    const row = Array.isArray(created) ? created[0] : created;
    return { folder: row, folders: [...folders, row] };
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      const refreshed = await listUserFolders(config, auth);
      const retryQuick = refreshed.find(f => f.name.trim().toLowerCase() === 'quick notes');
      if (retryQuick) return { folder: retryQuick, folders: refreshed };
    }
    throw err;
  }
}

function buildFolderNameMap(folders) {
  return new Map(folders.map(f => [f.id, f.name]));
}

export function handleIndex() {
  return {
    status: 200,
    body: {
      service: 'nota-api',
      version: 'v1',
      https_only: true,
      auth: 'Authorization: Bearer <NOTA_API_KEY>',
      endpoints: [
        'GET /health',
        'GET /v1/me',
        'GET /v1/folders',
        'POST /v1/folders',
        'GET /v1/folders/:id',
        'PATCH /v1/folders/:id',
        'DELETE /v1/folders/:id',
        'GET /v1/notes?q=&folder_id=&folder=&pinned=&limit=&offset=',
        'POST /v1/notes',
        'GET /v1/notes/:id',
        'PATCH /v1/notes/:id',
        'POST /v1/notes/:id/move',
        'DELETE /v1/notes/:id',
      ],
    },
  };
}

export function handleHealth() {
  return {
    status: 200,
    body: { ok: true, service: 'nota-api' },
  };
}

export async function handleMe(config, auth) {
  const [folderCount, noteCount] = await Promise.all([
    restCount(config, { path: 'folders?select=id', bearer: auth.userJwt }),
    restCount(config, { path: 'notes?select=id', bearer: auth.userJwt }),
  ]);
  return {
    status: 200,
    body: {
      user_id: auth.userId,
      folder_count: folderCount,
      note_count: noteCount,
    },
  };
}

export async function handleListFolders(config, auth, url) {
  const includeNotes = url.searchParams.get('include_notes') === 'true';
  const folders = await listUserFolders(config, auth);

  if (!includeNotes) {
    // O(1) exact count per folder so GET /v1/folders works cleanly regardless of total note count.
    const counts = await mapWithConcurrency(folders, 8, f =>
      restCount(config, {
        path: `notes?select=id&folder_id=eq.${encodeURIComponent(f.id)}`,
        bearer: auth.userJwt,
      })
    );
    return {
      status: 200,
      body: {
        folders: folders.map((f, i) => ({
          id: f.id,
          name: f.name,
          color_index: f.color_index,
          created_at: f.created_at,
          note_count: counts[i] || 0,
        })),
      },
    };
  }

  const noteRows = sortNotes(await restSelectAll(config, {
    path: 'notes?select=id,folder_id,title,content,paper_style,paper_color,font_size,is_pinned,created_at,updated_at',
    bearer: auth.userJwt,
  }));

  const folderNameMap = buildFolderNameMap(folders);
  const byFolder = new Map();
  for (const n of noteRows) {
    const list = byFolder.get(n.folder_id) || [];
    list.push(formatNoteResponse(n, folderNameMap));
    byFolder.set(n.folder_id, list);
  }

  return {
    status: 200,
    body: {
      folders: folders.map(f => {
        const folderNotes = byFolder.get(f.id) || [];
        return {
          id: f.id,
          name: f.name,
          color_index: f.color_index,
          created_at: f.created_at,
          note_count: folderNotes.length,
          notes: folderNotes,
        };
      }),
    },
  };
}

export async function handleCreateFolder(config, auth, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'invalid_body', 'Request body must be a JSON object.');
  }
  const name = parseFolderName(body.name);
  const payload = { name };
  if (body.color_index !== undefined) {
    payload.color_index = parseColorIndex(body.color_index);
  }

  let created;
  try {
    created = await restRequest(config, {
      method: 'POST',
      path: 'folders',
      bearer: auth.userJwt,
      prefer: 'return=representation',
      body: payload,
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      throw new ApiError(409, 'folder_exists', `A folder named "${name}" already exists.`);
    }
    throw err;
  }

  const row = Array.isArray(created) ? created[0] : created;
  return {
    status: 201,
    body: {
      folder: {
        id: row.id,
        name: row.name,
        color_index: row.color_index,
        created_at: row.created_at,
        note_count: 0,
      },
    },
  };
}

export async function handleGetFolder(config, auth, folderId) {
  const id = assertUuid(folderId, 'folder_id');
  const [folders, notes] = await Promise.all([
    restRequest(config, {
      method: 'GET',
      path: `folders?select=id,name,color_index,created_at&id=eq.${encodeURIComponent(id)}&limit=1`,
      bearer: auth.userJwt,
    }),
    restSelectAll(config, {
      path: `notes?select=id,folder_id,title,content,paper_style,paper_color,font_size,is_pinned,created_at,updated_at&folder_id=eq.${encodeURIComponent(id)}`,
      bearer: auth.userJwt,
    }),
  ]);

  if (!Array.isArray(folders) || folders.length === 0) {
    throw new ApiError(404, 'folder_not_found', `Folder ${id} was not found.`);
  }
  const folder = folders[0];
  const folderNameMap = new Map([[folder.id, folder.name]]);
  const formattedNotes = sortNotes(notes).map(n => formatNoteResponse(n, folderNameMap));
  return {
    status: 200,
    body: {
      folder: {
        id: folder.id,
        name: folder.name,
        color_index: folder.color_index,
        created_at: folder.created_at,
        note_count: formattedNotes.length,
        notes: formattedNotes,
      },
    },
  };
}

export async function handleUpdateFolder(config, auth, folderId, body) {
  const id = assertUuid(folderId, 'folder_id');
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'invalid_body', 'Request body must be a JSON object.');
  }
  const updates = {};
  if (body.name !== undefined) {
    updates.name = parseFolderName(body.name);
  }
  if (body.color_index !== undefined) {
    updates.color_index = parseColorIndex(body.color_index);
  }
  if (Object.keys(updates).length === 0) {
    throw new ApiError(400, 'empty_update', 'Provide at least one field to update: name or color_index.');
  }

  let updated;
  try {
    updated = await restRequest(config, {
      method: 'PATCH',
      path: `folders?id=eq.${encodeURIComponent(id)}&select=id,name,color_index,created_at`,
      bearer: auth.userJwt,
      prefer: 'return=representation',
      body: updates,
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 409 && updates.name) {
      throw new ApiError(409, 'folder_exists', `A folder named "${updates.name}" already exists.`);
    }
    throw err;
  }

  if (!Array.isArray(updated) || updated.length === 0) {
    throw new ApiError(404, 'folder_not_found', `Folder ${id} was not found.`);
  }
  return {
    status: 200,
    body: { folder: updated[0] },
  };
}

export async function handleDeleteFolder(config, auth, folderId) {
  const id = assertUuid(folderId, 'folder_id');
  const deleted = await restRequest(config, {
    method: 'DELETE',
    path: `folders?id=eq.${encodeURIComponent(id)}&select=id`,
    bearer: auth.userJwt,
    prefer: 'return=representation',
  });

  if (!Array.isArray(deleted) || deleted.length === 0) {
    throw new ApiError(404, 'folder_not_found', `Folder ${id} was not found.`);
  }
  return {
    status: 200,
    body: { deleted: true, id },
  };
}

export async function handleListNotes(config, auth, url) {
  const q = (url.searchParams.get('q') || '').trim().toLowerCase();
  const folderIdParam = url.searchParams.get('folder_id');
  const folderNameParam = url.searchParams.get('folder');
  const pinnedParam = url.searchParams.get('pinned');
  const limitRaw = url.searchParams.get('limit');
  const offsetRaw = url.searchParams.get('offset');

  let limit = 50;
  if (limitRaw !== null && limitRaw !== '') {
    limit = Number(limitRaw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new ApiError(400, 'invalid_limit', 'limit must be an integer between 1 and 200.');
    }
  }
  let offset = 0;
  if (offsetRaw !== null && offsetRaw !== '') {
    offset = Number(offsetRaw);
    if (!Number.isInteger(offset) || offset < 0) {
      throw new ApiError(400, 'invalid_offset', 'offset must be a non-negative integer.');
    }
  }

  let pinnedFilter = null;
  if (pinnedParam !== null && pinnedParam !== '') {
    if (pinnedParam === 'true') pinnedFilter = true;
    else if (pinnedParam === 'false') pinnedFilter = false;
    else throw new ApiError(400, 'invalid_pinned', 'pinned must be "true" or "false".');
  }

  const folders = await listUserFolders(config, auth);
  const folderNameMap = buildFolderNameMap(folders);

  let resolvedFolderId = null;
  if (folderIdParam) {
    resolvedFolderId = assertUuid(folderIdParam, 'folder_id');
  } else if (folderNameParam) {
    const match = findFolderByName(folders, folderNameParam);
    if (!match) {
      return { status: 200, body: { notes: [], total: 0, limit, offset } };
    }
    resolvedFolderId = match.id;
  }

  const filters = [
    'select=id,folder_id,title,content,paper_style,paper_color,font_size,is_pinned,created_at,updated_at',
    'order=is_pinned.desc,updated_at.desc,id.asc',
  ];
  if (resolvedFolderId) {
    filters.push(`folder_id=eq.${encodeURIComponent(resolvedFolderId)}`);
  }
  if (pinnedFilter !== null) {
    filters.push(`is_pinned=eq.${pinnedFilter}`);
  }

  // Fast server-side slice when no text search query `q` is provided.
  if (!q) {
    const { data, contentRange } = await restRequest(config, {
      method: 'GET',
      path: `notes?${filters.join('&')}`,
      bearer: auth.userJwt,
      prefer: 'count=exact',
      extraHeaders: {
        'Range-Unit': 'items',
        Range: `${offset}-${offset + limit - 1}`,
      },
      returnMeta: true,
    });
    const rows = Array.isArray(data) ? data : [];
    const totalMatch = contentRange ? contentRange.match(/\/(\d+)$/) : null;
    const total = totalMatch ? Number(totalMatch[1]) : rows.length;
    return {
      status: 200,
      body: {
        notes: rows.map(n => formatNoteResponse(n, folderNameMap)),
        total,
        limit,
        offset,
      },
    };
  }

  // Full keyset-paginated scan when filtering by extracted plain text / title / folder name.
  const scanFilters = [
    'select=id,folder_id,title,content,paper_style,paper_color,font_size,is_pinned,created_at,updated_at',
  ];
  if (resolvedFolderId) {
    scanFilters.push(`folder_id=eq.${encodeURIComponent(resolvedFolderId)}`);
  }
  if (pinnedFilter !== null) {
    scanFilters.push(`is_pinned=eq.${pinnedFilter}`);
  }
  const rawNotes = sortNotes(await restSelectAll(config, {
    path: `notes?${scanFilters.join('&')}`,
    bearer: auth.userJwt,
  }));

  const formatted = rawNotes
    .map(n => formatNoteResponse(n, folderNameMap))
    .filter(n =>
      (n.title || '').toLowerCase().includes(q)
      || (n.text || '').toLowerCase().includes(q)
      || (n.folder_name || '').toLowerCase().includes(q)
    );

  const total = formatted.length;
  const page = formatted.slice(offset, offset + limit);
  return {
    status: 200,
    body: { notes: page, total, limit, offset },
  };
}

export async function handleCreateNote(config, auth, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'invalid_body', 'Request body must be a JSON object.');
  }

  // Validate ALL note fields BEFORE resolving/auto-creating any folder so invalid 400s have zero side effects.
  const createBodyKeys = ['content', 'text', 'markdown', 'html'].filter(k => body[k] !== undefined);
  if (createBodyKeys.length > 1) {
    throw new ApiError(
      400,
      'conflicting_content',
      `Provide at most one of: text, markdown, html, or content (got: ${createBodyKeys.join(', ')}).`
    );
  }

  const title = body.title !== undefined ? parseNoteTitle(body.title) : 'Untitled Note';
  const paper_style = body.paper_style !== undefined ? parsePaperStyle(body.paper_style) : 'blank';
  const paper_color = body.paper_color !== undefined ? parsePaperColor(body.paper_color) : 'white';
  const font_size = body.font_size !== undefined ? parseFontSize(body.font_size) : 'medium';
  const is_pinned = body.is_pinned !== undefined ? parseBoolean(body.is_pinned, 'is_pinned') : false;

  let blocks;
  if (body.content !== undefined) {
    blocks = validateRawContentBlocks(body.content);
  } else if (body.html !== undefined) {
    blocks = [makeCanvasTextBlock(sanitizeHtml(body.html))];
  } else if (body.markdown !== undefined) {
    blocks = [makeCanvasTextBlock(markdownToRichHtml(body.markdown, 'markdown'))];
  } else if (body.text !== undefined) {
    blocks = [makeCanvasTextBlock(textToRichHtml(body.text, 'text'))];
  } else {
    blocks = [makeCanvasTextBlock('')];
  }

  if (body.add_strokes !== undefined) {
    blocks = appendStrokesToBlocks(blocks, validateStrokes(body.add_strokes));
  }

  const { folder, folders } = await resolveTargetFolder(config, auth, {
    folder_id: body.folder_id,
    folder: body.folder,
    allowDefault: true,
  });

  const created = await restRequest(config, {
    method: 'POST',
    path: 'notes?select=id,folder_id,title,content,paper_style,paper_color,font_size,is_pinned,created_at,updated_at',
    bearer: auth.userJwt,
    prefer: 'return=representation',
    body: {
      folder_id: folder.id,
      title,
      content: blocks,
      paper_style,
      paper_color,
      font_size,
      is_pinned,
    },
  });

  const row = Array.isArray(created) ? created[0] : created;
  return {
    status: 201,
    body: { note: formatNoteResponse(row, buildFolderNameMap(folders)) },
  };
}

export async function handleGetNote(config, auth, noteId) {
  const id = assertUuid(noteId, 'note_id');
  const [notes, folders] = await Promise.all([
    restRequest(config, {
      method: 'GET',
      path: `notes?select=id,folder_id,title,content,paper_style,paper_color,font_size,is_pinned,created_at,updated_at&id=eq.${encodeURIComponent(id)}&limit=1`,
      bearer: auth.userJwt,
    }),
    listUserFolders(config, auth),
  ]);

  if (!Array.isArray(notes) || notes.length === 0) {
    throw new ApiError(404, 'note_not_found', `Note ${id} was not found.`);
  }
  return {
    status: 200,
    body: { note: formatNoteResponse(notes[0], buildFolderNameMap(folders)) },
  };
}

export async function handleUpdateNote(config, auth, noteId, body) {
  const id = assertUuid(noteId, 'note_id');
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'invalid_body', 'Request body must be a JSON object.');
  }

  const textMutationKeys = ['content', 'text', 'append_text', 'markdown', 'append_markdown', 'html', 'append_html'].filter(k => body[k] !== undefined);
  if (textMutationKeys.length > 1) {
    throw new ApiError(
      400,
      'conflicting_content',
      `Provide at most one of: content, text, append_text, markdown, append_markdown, html, append_html (got: ${textMutationKeys.join(', ')}).`
    );
  }
  if (body.clear_drawings !== undefined && typeof body.clear_drawings !== 'boolean') {
    throw new ApiError(400, 'invalid_clear_drawings', 'clear_drawings must be a boolean.');
  }
  if (body.clear_drawings === true && body.add_strokes !== undefined) {
    throw new ApiError(400, 'conflicting_drawings', 'Cannot pass both clear_drawings: true and add_strokes.');
  }

  const baseUpdates = {};
  if (body.title !== undefined) baseUpdates.title = parseNoteTitle(body.title);
  if (body.paper_style !== undefined) baseUpdates.paper_style = parsePaperStyle(body.paper_style);
  if (body.paper_color !== undefined) baseUpdates.paper_color = parsePaperColor(body.paper_color);
  if (body.font_size !== undefined) baseUpdates.font_size = parseFontSize(body.font_size);
  if (body.is_pinned !== undefined) baseUpdates.is_pinned = parseBoolean(body.is_pinned, 'is_pinned');

  // Pre-validate all content payloads before reading or writing.
  const validatedTextHtml = body.text !== undefined ? textToRichHtml(body.text, 'text') : null;
  const validatedAppendTextHtml = body.append_text !== undefined ? textToRichHtml(body.append_text, 'append_text') : null;
  const validatedMarkdownHtml = body.markdown !== undefined ? markdownToRichHtml(body.markdown, 'markdown') : null;
  const validatedAppendMarkdownHtml = body.append_markdown !== undefined ? markdownToRichHtml(body.append_markdown, 'append_markdown') : null;
  const validatedHtml = body.html !== undefined ? sanitizeHtml(body.html) : null;
  const validatedAppendHtml = body.append_html !== undefined ? sanitizeHtml(body.append_html) : null;
  const validatedStrokes = body.add_strokes !== undefined ? validateStrokes(body.add_strokes) : null;
  let explicitContent = null;
  if (body.content !== undefined) {
    explicitContent = validateRawContentBlocks(body.content);
    if (body.clear_drawings === true) {
      explicitContent = clearDrawingsFromBlocks(explicitContent);
    } else if (validatedStrokes !== null) {
      explicitContent = appendStrokesToBlocks(explicitContent, validatedStrokes);
    }
  }

  const needsReadModifyWrite =
    explicitContent === null
    && (
      validatedTextHtml !== null
      || validatedAppendTextHtml !== null
      || validatedMarkdownHtml !== null
      || validatedAppendMarkdownHtml !== null
      || validatedHtml !== null
      || validatedAppendHtml !== null
      || validatedStrokes !== null
      || body.clear_drawings === true
    );

  // Fetch folder list BEFORE writing so a committed write is never failed by a metadata lookup.
  let folders;
  if (body.folder_id !== undefined || body.folder !== undefined) {
    const resolved = await resolveTargetFolder(config, auth, {
      folder_id: body.folder_id,
      folder: body.folder,
      allowDefault: false,
    });
    baseUpdates.folder_id = resolved.folder.id;
    folders = resolved.folders;
  } else {
    folders = await listUserFolders(config, auth);
  }
  const folderNameMap = buildFolderNameMap(folders);

  if (!needsReadModifyWrite) {
    const updates = explicitContent !== null ? { ...baseUpdates, content: explicitContent } : baseUpdates;
    if (Object.keys(updates).length === 0) {
      throw new ApiError(
        400,
        'empty_update',
        'Provide at least one field to update (title, text, append_text, markdown, append_markdown, html, append_html, content, folder_id, folder, is_pinned, paper_style, paper_color, font_size, add_strokes, clear_drawings).'
      );
    }

    const updated = await restRequest(config, {
      method: 'PATCH',
      path: `notes?id=eq.${encodeURIComponent(id)}&select=id,folder_id,title,content,paper_style,paper_color,font_size,is_pinned,created_at,updated_at`,
      bearer: auth.userJwt,
      prefer: 'return=representation',
      body: updates,
    });
    if (!Array.isArray(updated) || updated.length === 0) {
      throw new ApiError(404, 'note_not_found', `Note ${id} was not found.`);
    }
    return {
      status: 200,
      body: { note: formatNoteResponse(updated[0], folderNameMap) },
    };
  }

  // Optimistic CAS retry loop using monotonic server `updated_at` so concurrent edits never clobber each other.
  for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt++) {
    const existingRows = await restRequest(config, {
      method: 'GET',
      path: `notes?select=id,content,updated_at&id=eq.${encodeURIComponent(id)}&limit=1`,
      bearer: auth.userJwt,
    });
    if (!Array.isArray(existingRows) || existingRows.length === 0) {
      throw new ApiError(404, 'note_not_found', `Note ${id} was not found.`);
    }

    const expectedUpdatedAt = existingRows[0].updated_at;
    let nextBlocks = Array.isArray(existingRows[0].content) ? existingRows[0].content : [];

    if (validatedTextHtml !== null) {
      nextBlocks = applyTextUpdateToBlocks(nextBlocks, { mode: 'replace', html: validatedTextHtml });
    } else if (validatedAppendTextHtml !== null) {
      nextBlocks = applyTextUpdateToBlocks(nextBlocks, { mode: 'append', html: validatedAppendTextHtml });
    } else if (validatedMarkdownHtml !== null) {
      nextBlocks = applyTextUpdateToBlocks(nextBlocks, { mode: 'replace', html: validatedMarkdownHtml });
    } else if (validatedAppendMarkdownHtml !== null) {
      nextBlocks = applyTextUpdateToBlocks(nextBlocks, { mode: 'append', html: validatedAppendMarkdownHtml });
    } else if (validatedHtml !== null) {
      nextBlocks = applyTextUpdateToBlocks(nextBlocks, { mode: 'replace', html: validatedHtml });
    } else if (validatedAppendHtml !== null) {
      nextBlocks = applyTextUpdateToBlocks(nextBlocks, { mode: 'append', html: validatedAppendHtml });
    }

    if (body.clear_drawings === true) {
      nextBlocks = clearDrawingsFromBlocks(nextBlocks);
    } else if (validatedStrokes !== null) {
      nextBlocks = appendStrokesToBlocks(nextBlocks, validatedStrokes);
    }

    const updated = await restRequest(config, {
      method: 'PATCH',
      path: `notes?id=eq.${encodeURIComponent(id)}&updated_at=eq.${encodeURIComponent(expectedUpdatedAt)}&select=id,folder_id,title,content,paper_style,paper_color,font_size,is_pinned,created_at,updated_at`,
      bearer: auth.userJwt,
      prefer: 'return=representation',
      body: { ...baseUpdates, content: nextBlocks },
    });

    if (Array.isArray(updated) && updated.length > 0) {
      return {
        status: 200,
        body: { note: formatNoteResponse(updated[0], folderNameMap) },
      };
    }
    // 0 rows matched: either the note was deleted or updated concurrently; loop re-reads and retries.
  }

  throw new ApiError(409, 'concurrent_modification', 'This note was modified concurrently. Please retry your update.');
}

export async function handleMoveNote(config, auth, noteId, body) {
  const id = assertUuid(noteId, 'note_id');
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'invalid_body', 'Request body must be a JSON object with folder_id or folder.');
  }
  const { folder, folders } = await resolveTargetFolder(config, auth, {
    folder_id: body.folder_id,
    folder: body.folder,
    allowDefault: false,
  });

  const updated = await restRequest(config, {
    method: 'PATCH',
    path: `notes?id=eq.${encodeURIComponent(id)}&select=id,folder_id,title,content,paper_style,paper_color,font_size,is_pinned,created_at,updated_at`,
    bearer: auth.userJwt,
    prefer: 'return=representation',
    body: { folder_id: folder.id },
  });

  if (!Array.isArray(updated) || updated.length === 0) {
    throw new ApiError(404, 'note_not_found', `Note ${id} was not found.`);
  }
  return {
    status: 200,
    body: { note: formatNoteResponse(updated[0], buildFolderNameMap(folders)) },
  };
}

export async function handleDeleteNote(config, auth, noteId) {
  const id = assertUuid(noteId, 'note_id');
  const deleted = await restRequest(config, {
    method: 'DELETE',
    path: `notes?id=eq.${encodeURIComponent(id)}&select=id`,
    bearer: auth.userJwt,
    prefer: 'return=representation',
  });

  if (!Array.isArray(deleted) || deleted.length === 0) {
    throw new ApiError(404, 'note_not_found', `Note ${id} was not found.`);
  }
  return {
    status: 200,
    body: { deleted: true, id },
  };
}
