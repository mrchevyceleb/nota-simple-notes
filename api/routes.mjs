import { ApiError, assertUuid } from './errors.mjs';
import { restRequest } from './supabase.mjs';
import {
  PAPER_STYLES,
  PAPER_COLORS,
  FONT_SIZES,
  textToHtml,
  sanitizeHtml,
  makeCanvasTextBlock,
  validateStrokes,
  validateRawContentBlocks,
  applyTextUpdateToBlocks,
  appendStrokesToBlocks,
  clearDrawingsFromBlocks,
  formatNoteResponse,
} from './content.mjs';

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
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 5) {
    throw new ApiError(400, 'invalid_color_index', 'color_index must be an integer from 0 to 5, or null.');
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

async function listUserFolders(config, auth) {
  const rows = await restRequest(config, {
    method: 'GET',
    path: 'folders?select=id,name,color_index,created_at&order=created_at.asc',
    bearer: auth.userJwt,
  });
  return Array.isArray(rows) ? rows : [];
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
    const needle = name.toLowerCase();
    const found = folders.find(f => f.name.trim().toLowerCase() === needle);
    if (!found) {
      throw new ApiError(404, 'folder_not_found', `Folder "${name}" was not found.`);
    }
    return { folder: found, folders };
  }

  if (!allowDefault) {
    throw new ApiError(400, 'missing_folder', 'Provide folder_id or folder (name).');
  }

  const quick = folders.find(f => f.name.trim().toLowerCase() === 'quick notes');
  if (quick) return { folder: quick, folders };
  if (folders.length > 0) return { folder: folders[0], folders };

  // Auto-create Quick Notes if the user has zero folders yet (matches app behavior).
  try {
    const created = await restRequest(config, {
      method: 'POST',
      path: 'folders',
      bearer: auth.userJwt,
      prefer: 'return=representation',
      body: { name: 'Quick Notes', color_index: 3 },
    });
    const row = Array.isArray(created) ? created[0] : created;
    return { folder: row, folders: [row] };
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      const refreshed = await listUserFolders(config, auth);
      const retryQuick = refreshed.find(f => f.name.trim().toLowerCase() === 'quick notes') || refreshed[0];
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
  const [folders, notes] = await Promise.all([
    listUserFolders(config, auth),
    restRequest(config, {
      method: 'GET',
      path: 'notes?select=id',
      bearer: auth.userJwt,
    }),
  ]);
  return {
    status: 200,
    body: {
      user_id: auth.userId,
      folder_count: folders.length,
      note_count: Array.isArray(notes) ? notes.length : 0,
    },
  };
}

export async function handleListFolders(config, auth, url) {
  const includeNotes = url.searchParams.get('include_notes') === 'true';
  const [folders, notes] = await Promise.all([
    listUserFolders(config, auth),
    restRequest(config, {
      method: 'GET',
      path: includeNotes
        ? 'notes?select=id,folder_id,title,content,paper_style,paper_color,font_size,is_pinned,created_at,updated_at&order=is_pinned.desc,updated_at.desc'
        : 'notes?select=id,folder_id',
      bearer: auth.userJwt,
    }),
  ]);

  const folderNameMap = buildFolderNameMap(folders);
  const noteRows = Array.isArray(notes) ? notes : [];
  const counts = new Map();
  const byFolder = new Map();

  for (const n of noteRows) {
    counts.set(n.folder_id, (counts.get(n.folder_id) || 0) + 1);
    if (includeNotes) {
      const list = byFolder.get(n.folder_id) || [];
      list.push(formatNoteResponse(n, folderNameMap));
      byFolder.set(n.folder_id, list);
    }
  }

  return {
    status: 200,
    body: {
      folders: folders.map(f => ({
        id: f.id,
        name: f.name,
        color_index: f.color_index,
        created_at: f.created_at,
        note_count: counts.get(f.id) || 0,
        ...(includeNotes ? { notes: byFolder.get(f.id) || [] } : {}),
      })),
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

  const created = await restRequest(config, {
    method: 'POST',
    path: 'folders',
    bearer: auth.userJwt,
    prefer: 'return=representation',
    body: payload,
  });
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
    restRequest(config, {
      method: 'GET',
      path: `notes?select=id,folder_id,title,content,paper_style,paper_color,font_size,is_pinned,created_at,updated_at&folder_id=eq.${encodeURIComponent(id)}&order=is_pinned.desc,updated_at.desc`,
      bearer: auth.userJwt,
    }),
  ]);

  if (!Array.isArray(folders) || folders.length === 0) {
    throw new ApiError(404, 'folder_not_found', `Folder ${id} was not found.`);
  }
  const folder = folders[0];
  const folderNameMap = new Map([[folder.id, folder.name]]);
  const formattedNotes = (Array.isArray(notes) ? notes : []).map(n => formatNoteResponse(n, folderNameMap));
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

  const updated = await restRequest(config, {
    method: 'PATCH',
    path: `folders?id=eq.${encodeURIComponent(id)}&select=id,name,color_index,created_at`,
    bearer: auth.userJwt,
    prefer: 'return=representation',
    body: updates,
  });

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
    const match = folders.find(f => f.name.trim().toLowerCase() === folderNameParam.trim().toLowerCase());
    if (!match) {
      return { status: 200, body: { notes: [], total: 0, limit, offset } };
    }
    resolvedFolderId = match.id;
  }

  const filters = [
    'select=id,folder_id,title,content,paper_style,paper_color,font_size,is_pinned,created_at,updated_at',
    'order=is_pinned.desc,updated_at.desc',
  ];
  if (resolvedFolderId) {
    filters.push(`folder_id=eq.${encodeURIComponent(resolvedFolderId)}`);
  }
  if (pinnedFilter !== null) {
    filters.push(`is_pinned=eq.${pinnedFilter}`);
  }

  const rawNotes = await restRequest(config, {
    method: 'GET',
    path: `notes?${filters.join('&')}`,
    bearer: auth.userJwt,
  });

  let formatted = (Array.isArray(rawNotes) ? rawNotes : []).map(n => formatNoteResponse(n, folderNameMap));
  if (q) {
    formatted = formatted.filter(n =>
      (n.title || '').toLowerCase().includes(q)
      || (n.text || '').toLowerCase().includes(q)
      || (n.folder_name || '').toLowerCase().includes(q)
    );
  }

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

  const hasContent = body.content !== undefined;
  const hasText = body.text !== undefined;
  const hasHtml = body.html !== undefined;
  if ((hasContent && (hasText || hasHtml)) || (hasText && hasHtml)) {
    throw new ApiError(400, 'conflicting_content', 'Provide at most one of: text, html, or content.');
  }

  const { folder, folders } = await resolveTargetFolder(config, auth, {
    folder_id: body.folder_id,
    folder: body.folder,
    allowDefault: true,
  });

  const title = body.title !== undefined ? parseNoteTitle(body.title) : 'Untitled Note';
  const paper_style = body.paper_style !== undefined ? parsePaperStyle(body.paper_style) : 'blank';
  const paper_color = body.paper_color !== undefined ? parsePaperColor(body.paper_color) : 'white';
  const font_size = body.font_size !== undefined ? parseFontSize(body.font_size) : 'medium';
  const is_pinned = body.is_pinned !== undefined ? parseBoolean(body.is_pinned, 'is_pinned') : false;

  let blocks;
  if (hasContent) {
    blocks = validateRawContentBlocks(body.content);
  } else if (hasHtml) {
    blocks = [makeCanvasTextBlock(sanitizeHtml(body.html))];
  } else if (hasText) {
    blocks = [makeCanvasTextBlock(textToHtml(body.text))];
  } else {
    blocks = [makeCanvasTextBlock('')];
  }

  if (body.add_strokes !== undefined) {
    blocks = appendStrokesToBlocks(blocks, validateStrokes(body.add_strokes));
  }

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

  const textMutationKeys = ['content', 'text', 'append_text', 'html', 'append_html'].filter(k => body[k] !== undefined);
  if (textMutationKeys.length > 1) {
    throw new ApiError(
      400,
      'conflicting_content',
      `Provide at most one of: content, text, append_text, html, append_html (got: ${textMutationKeys.join(', ')}).`
    );
  }
  if (body.clear_drawings !== undefined && typeof body.clear_drawings !== 'boolean') {
    throw new ApiError(400, 'invalid_clear_drawings', 'clear_drawings must be a boolean.');
  }
  if (body.clear_drawings === true && body.add_strokes !== undefined) {
    throw new ApiError(400, 'conflicting_drawings', 'Cannot pass both clear_drawings: true and add_strokes.');
  }

  const updates = {};
  if (body.title !== undefined) updates.title = parseNoteTitle(body.title);
  if (body.paper_style !== undefined) updates.paper_style = parsePaperStyle(body.paper_style);
  if (body.paper_color !== undefined) updates.paper_color = parsePaperColor(body.paper_color);
  if (body.font_size !== undefined) updates.font_size = parseFontSize(body.font_size);
  if (body.is_pinned !== undefined) updates.is_pinned = parseBoolean(body.is_pinned, 'is_pinned');

  let folders;
  if (body.folder_id !== undefined || body.folder !== undefined) {
    const resolved = await resolveTargetFolder(config, auth, {
      folder_id: body.folder_id,
      folder: body.folder,
      allowDefault: false,
    });
    updates.folder_id = resolved.folder.id;
    folders = resolved.folders;
  }

  const needsExistingContent =
    body.text !== undefined
    || body.append_text !== undefined
    || body.html !== undefined
    || body.append_html !== undefined
    || body.add_strokes !== undefined
    || body.clear_drawings === true;

  if (body.content !== undefined) {
    let nextBlocks = validateRawContentBlocks(body.content);
    if (body.clear_drawings === true) {
      nextBlocks = clearDrawingsFromBlocks(nextBlocks);
    } else if (body.add_strokes !== undefined) {
      nextBlocks = appendStrokesToBlocks(nextBlocks, validateStrokes(body.add_strokes));
    }
    updates.content = nextBlocks;
  } else if (needsExistingContent) {
    const existingRows = await restRequest(config, {
      method: 'GET',
      path: `notes?select=id,content&id=eq.${encodeURIComponent(id)}&limit=1`,
      bearer: auth.userJwt,
    });
    if (!Array.isArray(existingRows) || existingRows.length === 0) {
      throw new ApiError(404, 'note_not_found', `Note ${id} was not found.`);
    }
    let nextBlocks = Array.isArray(existingRows[0].content) ? existingRows[0].content : [];

    if (body.text !== undefined) {
      nextBlocks = applyTextUpdateToBlocks(nextBlocks, { mode: 'replace', html: textToHtml(body.text) });
    } else if (body.append_text !== undefined) {
      nextBlocks = applyTextUpdateToBlocks(nextBlocks, { mode: 'append', html: textToHtml(body.append_text) });
    } else if (body.html !== undefined) {
      nextBlocks = applyTextUpdateToBlocks(nextBlocks, { mode: 'replace', html: sanitizeHtml(body.html) });
    } else if (body.append_html !== undefined) {
      nextBlocks = applyTextUpdateToBlocks(nextBlocks, { mode: 'append', html: sanitizeHtml(body.append_html) });
    }

    if (body.clear_drawings === true) {
      nextBlocks = clearDrawingsFromBlocks(nextBlocks);
    } else if (body.add_strokes !== undefined) {
      nextBlocks = appendStrokesToBlocks(nextBlocks, validateStrokes(body.add_strokes));
    }

    updates.content = nextBlocks;
  }

  if (Object.keys(updates).length === 0) {
    throw new ApiError(
      400,
      'empty_update',
      'Provide at least one field to update (title, text, append_text, html, append_html, content, folder_id, folder, is_pinned, paper_style, paper_color, font_size, add_strokes, clear_drawings).'
    );
  }

  const [updated, resolvedFolders] = await Promise.all([
    restRequest(config, {
      method: 'PATCH',
      path: `notes?id=eq.${encodeURIComponent(id)}&select=id,folder_id,title,content,paper_style,paper_color,font_size,is_pinned,created_at,updated_at`,
      bearer: auth.userJwt,
      prefer: 'return=representation',
      body: updates,
    }),
    folders ? Promise.resolve(folders) : listUserFolders(config, auth),
  ]);

  if (!Array.isArray(updated) || updated.length === 0) {
    throw new ApiError(404, 'note_not_found', `Note ${id} was not found.`);
  }
  return {
    status: 200,
    body: { note: formatNoteResponse(updated[0], buildFolderNameMap(resolvedFolders)) },
  };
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
