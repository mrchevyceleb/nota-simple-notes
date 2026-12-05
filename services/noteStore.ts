import { Folder, Note, PaperStyle, FontSize } from '../types';

export interface FolderRecord {
  id: string;
  name: string;
  created_at: string;
  color_index?: number;
  user_id?: string;
}

export interface NormalizedNoteStore {
  foldersById: Record<string, FolderRecord>;
  folderOrder: string[];
  notesById: Record<string, Note>;
}

export const EMPTY_NOTE_STORE: NormalizedNoteStore = {
  foldersById: {},
  folderOrder: [],
  notesById: {},
};

const VALID_PAPER_STYLES = new Set<string>(Object.values(PaperStyle));
const VALID_PAPER_COLORS = new Set<string>(['white', 'yellow']);
const VALID_FONT_SIZES = new Set<string>(['small', 'medium', 'large']);

export const parseTimestampMicros = (ts: string | undefined): bigint => {
  if (!ts) return 0n;
  const match = ts.match(/^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/);
  if (!match) {
    const ms = Date.parse(ts);
    return Number.isNaN(ms) ? 0n : BigInt(ms) * 1000n;
  }
  const [, base, frac = '', tz = 'Z'] = match;
  const normalizedTz = tz === 'Z' || tz.includes(':') ? tz : `${tz.slice(0, 3)}:${tz.slice(3)}`;
  const baseMs = Date.parse(`${base.replace(' ', 'T')}${normalizedTz}`);
  if (Number.isNaN(baseMs)) return 0n;
  const micros = BigInt(frac.padEnd(6, '0').slice(0, 6));
  return BigInt(baseMs) * 1000n + micros;
};

export const compareNoteRevision = (a: string | undefined, b: string | undefined): number => {
  const ma = parseTimestampMicros(a);
  const mb = parseTimestampMicros(b);
  if (ma !== mb) return ma > mb ? 1 : -1;
  return 0;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const normalizeContentBlocks = (raw: unknown): Note['content'] => {
  if (!Array.isArray(raw)) return [];
  const valid = raw.filter(
    (block): block is Record<string, unknown> =>
      isPlainObject(block) && typeof block.type === 'string'
  );
  return (valid.length === raw.length ? raw : valid) as Note['content'];
};

export interface NormalizedFolderResult {
  folder: FolderRecord;
  needsHydration: boolean;
}

/**
 * Validates and normalizes a raw folder row from Supabase REST or Realtime.
 * Only picks explicit folder metadata fields so a folder record can never carry
 * a corrupt `notes` property; `Folder.notes` is always derived by selector.
 */
export const normalizeFolderRow = (
  raw: unknown,
  existing?: FolderRecord
): NormalizedFolderResult | null => {
  if (!isPlainObject(raw)) return null;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id : existing?.id;
  if (!id) return null;

  const hasName = 'name' in raw && typeof raw.name === 'string';
  const name = hasName ? (raw.name as string) : (existing?.name ?? 'Untitled Notebook');

  let colorIndex = existing?.color_index;
  if ('color_index' in raw) {
    if (typeof raw.color_index === 'number' && Number.isFinite(raw.color_index)) {
      colorIndex = raw.color_index;
    } else if (raw.color_index === null || raw.color_index === undefined) {
      colorIndex = undefined;
    }
  }

  const createdAt =
    'created_at' in raw && typeof raw.created_at === 'string'
      ? raw.created_at
      : (existing?.created_at ?? new Date().toISOString());

  const userId =
    'user_id' in raw && typeof raw.user_id === 'string'
      ? raw.user_id
      : existing?.user_id;

  const folder: FolderRecord = {
    id,
    name,
    created_at: createdAt,
    ...(colorIndex !== undefined ? { color_index: colorIndex } : {}),
    ...(userId !== undefined ? { user_id: userId } : {}),
  };

  return {
    folder,
    needsHydration: !existing && !hasName,
  };
};

export type ContentFieldStatus = 'valid' | 'omitted' | 'invalid';

export interface NormalizedNoteResult {
  note: Note;
  contentStatus: ContentFieldStatus;
  contentOmitted: boolean;
  needsHydration: boolean;
}

/**
 * Validates and normalizes a raw note row from Supabase REST or Realtime.
 *
 * Distinguishes:
 * - `valid`: `content` is a proper block array.
 * - `omitted`: `content` was absent / `undefined` (normal Postgres logical replication
 *   behavior for unchanged TOASTed columns on `UPDATE`). Preserves `existing.content`
 *   when an authoritative baseline exists, or signals `needsHydration` when unknown.
 * - `invalid`: `content` was present but not an array (malformed DB/wire payload).
 *   Never allowed to silently overwrite server content on subsequent edits.
 */
export const normalizeNoteRow = (
  raw: unknown,
  existing?: Note
): NormalizedNoteResult | null => {
  if (!isPlainObject(raw)) return null;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id : existing?.id;
  if (!id) return null;

  const folderId =
    'folder_id' in raw && typeof raw.folder_id === 'string' && raw.folder_id.trim()
      ? raw.folder_id
      : existing?.folder_id;
  if (!folderId) return null;

  let contentStatus: ContentFieldStatus;
  if (!('content' in raw) || raw.content === undefined) {
    contentStatus = 'omitted';
  } else if (Array.isArray(raw.content)) {
    contentStatus = 'valid';
  } else {
    contentStatus = 'invalid';
  }

  const contentOmitted = contentStatus !== 'valid';
  const content =
    contentStatus === 'valid'
      ? normalizeContentBlocks(raw.content)
      : (existing ? normalizeContentBlocks(existing.content) : []);

  const hasTitle = 'title' in raw && typeof raw.title === 'string';
  const title = hasTitle ? (raw.title as string) : (existing?.title ?? 'Untitled Note');

  const paperStyle =
    'paper_style' in raw && typeof raw.paper_style === 'string' && VALID_PAPER_STYLES.has(raw.paper_style)
      ? (raw.paper_style as PaperStyle)
      : (existing?.paper_style ?? PaperStyle.Blank);

  const paperColor =
    'paper_color' in raw && typeof raw.paper_color === 'string' && VALID_PAPER_COLORS.has(raw.paper_color)
      ? (raw.paper_color as 'white' | 'yellow')
      : (existing?.paper_color ?? 'white');

  const fontSize =
    'font_size' in raw && typeof raw.font_size === 'string' && VALID_FONT_SIZES.has(raw.font_size)
      ? (raw.font_size as FontSize)
      : (existing?.font_size ?? 'medium');

  const isPinned =
    'is_pinned' in raw && typeof raw.is_pinned === 'boolean'
      ? raw.is_pinned
      : Boolean(existing?.is_pinned);

  const nowIso = new Date().toISOString();
  const createdAt =
    'created_at' in raw && typeof raw.created_at === 'string'
      ? raw.created_at
      : (existing?.created_at ?? nowIso);

  const updatedAt =
    'updated_at' in raw && typeof raw.updated_at === 'string'
      ? raw.updated_at
      : (existing?.updated_at ?? createdAt);

  const userId =
    'user_id' in raw && typeof raw.user_id === 'string'
      ? raw.user_id
      : existing?.user_id;

  const note: Note = {
    id,
    folder_id: folderId,
    title,
    content,
    created_at: createdAt,
    updated_at: updatedAt,
    paper_style: paperStyle,
    paper_color: paperColor,
    font_size: fontSize,
    is_pinned: isPinned,
    ...(userId !== undefined ? { user_id: userId } : {}),
  };

  return {
    note,
    contentStatus,
    contentOmitted,
    needsHydration: (!existing && (contentStatus !== 'valid' || !hasTitle)) || contentStatus === 'invalid',
  };
};

export interface HydratedStoreResult {
  store: NormalizedNoteStore;
  invalidContentNoteIds: string[];
}

export const hydrateStore = (
  rawFolders: unknown[],
  rawNotes: unknown[],
  savedOrder: string[] | null
): HydratedStoreResult => {
  const foldersById: Record<string, FolderRecord> = {};
  const folderList: FolderRecord[] = [];

  for (const raw of rawFolders) {
    const normalized = normalizeFolderRow(raw);
    if (!normalized || normalized.needsHydration) continue;
    foldersById[normalized.folder.id] = normalized.folder;
    folderList.push(normalized.folder);
  }

  let sortedFolders: FolderRecord[];
  if (savedOrder && savedOrder.length > 0) {
    const orderIndex = new Map<string, number>();
    savedOrder.forEach((id, idx) => {
      if (!orderIndex.has(id)) orderIndex.set(id, idx);
    });
    sortedFolders = [...folderList].sort((a, b) => {
      const idxA = orderIndex.get(a.id);
      const idxB = orderIndex.get(b.id);
      if (idxA === undefined && idxB === undefined) {
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      }
      if (idxA === undefined) return 1;
      if (idxB === undefined) return -1;
      return idxA - idxB;
    });
  } else {
    sortedFolders = [...folderList].sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
  }

  const notesById: Record<string, Note> = {};
  const invalidContentNoteIds: string[] = [];
  for (const raw of rawNotes) {
    const normalized = normalizeNoteRow(raw);
    if (!normalized) continue;
    if (normalized.contentStatus !== 'valid') {
      invalidContentNoteIds.push(normalized.note.id);
      continue;
    }
    notesById[normalized.note.id] = normalized.note;
  }

  return {
    store: {
      foldersById,
      folderOrder: sortedFolders.map(f => f.id),
      notesById,
    },
    invalidContentNoteIds,
  };
};

export interface SnapshotMergeOptions {
  deletedFolderIds: ReadonlySet<string>;
  isNoteDeleted: (noteId: string) => boolean;
  isNoteLocallyDirty: (noteId: string) => boolean;
  hasFailedEditorDraft: (noteId: string) => boolean;
  /** When true (reconnect refresh), snapshot folder metadata wins for folders not touched after fetch began. */
  preferSnapshotFolders?: boolean;
  /** Folder IDs explicitly confirmed deleted by direct server ID lookup (immune to offset pagination shifts). */
  confirmedMissingFolderIds?: ReadonlySet<string>;
  /** Note IDs explicitly confirmed deleted by direct server ID lookup (immune to offset pagination shifts). */
  confirmedMissingNoteIds?: ReadonlySet<string>;
  invalidContentNoteIds?: ReadonlySet<string>;
  isFolderTouchedAfterStart?: (folderId: string) => boolean;
  isNoteTouchedAfterStart?: (noteId: string) => boolean;
  isNoteAuthoritativelyNewer?: (noteId: string, snapshotUpdatedAt: string) => boolean;
}

/**
 * Merges a REST snapshot (initial load or Realtime reconnect refresh) with events
 * received during the fetch so newer Realtime changes and delete tombstones are never overwritten.
 */
export const mergeSnapshotIntoStore = (
  current: NormalizedNoteStore,
  snapshot: NormalizedNoteStore,
  opts: SnapshotMergeOptions
): NormalizedNoteStore => {
  const foldersById: Record<string, FolderRecord> = {};

  // Start with snapshot folders (excluding tombstoned deletions).
  for (const [id, folder] of Object.entries(snapshot.foldersById)) {
    if (opts.deletedFolderIds.has(id)) continue;
    foldersById[id] = folder;
  }

  // Preserve live folders unless explicitly confirmed deleted by server ID lookup and untouched during fetch.
  for (const [id, folder] of Object.entries(current.foldersById)) {
    if (opts.deletedFolderIds.has(id)) continue;
    const touchedDuringFetch = opts.isFolderTouchedAfterStart?.(id) ?? false;
    if (!touchedDuringFetch && opts.confirmedMissingFolderIds?.has(id)) {
      continue;
    }
    if (opts.preferSnapshotFolders && !touchedDuringFetch && Object.prototype.hasOwnProperty.call(snapshot.foldersById, id)) {
      foldersById[id] = snapshot.foldersById[id];
    } else {
      foldersById[id] = folder;
    }
  }

  // Build merged folderOrder preserving live additions while honoring snapshot saved order.
  const orderSeen = new Set<string>();
  const folderOrder: string[] = [];
  for (const id of current.folderOrder) {
    if (Object.prototype.hasOwnProperty.call(foldersById, id) && !orderSeen.has(id)) {
      orderSeen.add(id);
      folderOrder.push(id);
    }
  }
  for (const id of snapshot.folderOrder) {
    if (Object.prototype.hasOwnProperty.call(foldersById, id) && !orderSeen.has(id)) {
      orderSeen.add(id);
      folderOrder.push(id);
    }
  }

  const notesById: Record<string, Note> = {};

  // Merge snapshot notes (all snapshot notes already have valid content).
  for (const [id, snapNote] of Object.entries(snapshot.notesById)) {
    if (opts.isNoteDeleted(id) || opts.deletedFolderIds.has(snapNote.folder_id)) continue;

    const liveNote = current.notesById[id];
    if (liveNote) {
      if (opts.isNoteLocallyDirty(id)) {
        notesById[id] = liveNote;
        continue;
      }
      const authoritativelyNewer = opts.isNoteAuthoritativelyNewer?.(id, snapNote.updated_at) ?? false;
      if (opts.hasFailedEditorDraft(id)) {
        notesById[id] = authoritativelyNewer
          ? liveNote
          : {
              ...liveNote,
              folder_id: snapNote.folder_id,
              is_pinned: snapNote.is_pinned,
            };
        continue;
      }
      if (authoritativelyNewer || compareNoteRevision(liveNote.updated_at, snapNote.updated_at) > 0) {
        notesById[id] = liveNote;
        continue;
      }
    }
    notesById[id] = snapNote;
  }

  // Keep live notes unless explicitly confirmed deleted by server ID lookup (and not locally dirty, touched, or malformed).
  for (const [id, liveNote] of Object.entries(current.notesById)) {
    if (Object.prototype.hasOwnProperty.call(notesById, id)) continue;
    if (opts.isNoteDeleted(id) || opts.deletedFolderIds.has(liveNote.folder_id)) continue;
    const touchedDuringFetch = opts.isNoteTouchedAfterStart?.(id) ?? false;
    const malformedInSnapshot = opts.invalidContentNoteIds?.has(id) ?? false;
    const confirmedMissing = opts.confirmedMissingNoteIds?.has(id) ?? false;
    if (!confirmedMissing || opts.isNoteLocallyDirty(id) || touchedDuringFetch || malformedInSnapshot) {
      notesById[id] = liveNote;
    }
  }

  return { foldersById, folderOrder, notesById };
};

export const upsertFolderInStore = (
  store: NormalizedNoteStore,
  folder: FolderRecord,
  opts?: { prependIfNew?: boolean }
): NormalizedNoteStore => {
  const exists = Object.prototype.hasOwnProperty.call(store.foldersById, folder.id);
  const foldersById = { ...store.foldersById, [folder.id]: folder };
  let folderOrder = store.folderOrder;
  if (!exists || !folderOrder.includes(folder.id)) {
    const prepend = opts?.prependIfNew ?? true;
    folderOrder = prepend ? [folder.id, ...folderOrder] : [...folderOrder, folder.id];
  }
  return { ...store, foldersById, folderOrder };
};

export const patchFolderInStore = (
  store: NormalizedNoteStore,
  folderId: string,
  updates: Partial<Pick<FolderRecord, 'name' | 'color_index'>>
): NormalizedNoteStore => {
  const existing = store.foldersById[folderId];
  if (!existing) return store;

  const nextFolder: FolderRecord = {
    ...existing,
    ...(typeof updates.name === 'string' ? { name: updates.name } : {}),
  };
  if ('color_index' in updates) {
    if (typeof updates.color_index === 'number' && Number.isFinite(updates.color_index)) {
      nextFolder.color_index = updates.color_index;
    } else {
      delete nextFolder.color_index;
    }
  }

  return {
    ...store,
    foldersById: {
      ...store.foldersById,
      [folderId]: nextFolder,
    },
  };
};

export const removeFolderFromStore = (
  store: NormalizedNoteStore,
  folderId: string
): NormalizedNoteStore => {
  const hasFolder = Object.prototype.hasOwnProperty.call(store.foldersById, folderId);
  let removedAnyNote = false;
  const nextNotesById: Record<string, Note> = {};
  for (const [id, note] of Object.entries(store.notesById)) {
    if (note.folder_id === folderId) {
      removedAnyNote = true;
    } else {
      nextNotesById[id] = note;
    }
  }

  if (!hasFolder && !removedAnyNote) return store;

  const nextFoldersById = { ...store.foldersById };
  delete nextFoldersById[folderId];

  return {
    foldersById: nextFoldersById,
    folderOrder: store.folderOrder.filter(id => id !== folderId),
    notesById: removedAnyNote ? nextNotesById : store.notesById,
  };
};

export const reorderFoldersInStore = (
  store: NormalizedNoteStore,
  orderedIds: string[]
): NormalizedNoteStore => {
  const seen = new Set<string>();
  const nextOrder: string[] = [];

  for (const id of orderedIds) {
    if (Object.prototype.hasOwnProperty.call(store.foldersById, id) && !seen.has(id)) {
      seen.add(id);
      nextOrder.push(id);
    }
  }
  for (const id of store.folderOrder) {
    if (Object.prototype.hasOwnProperty.call(store.foldersById, id) && !seen.has(id)) {
      seen.add(id);
      nextOrder.push(id);
    }
  }

  return {
    ...store,
    folderOrder: nextOrder,
  };
};

export const upsertNoteInStore = (
  store: NormalizedNoteStore,
  note: Note,
  opts?: { allowInsert?: boolean; enforceRevision?: boolean }
): NormalizedNoteStore => {
  const existing = store.notesById[note.id];
  if (!existing && !opts?.allowInsert) return store;
  if (existing && opts?.enforceRevision && compareNoteRevision(note.updated_at, existing.updated_at) < 0) {
    return store;
  }

  const safeNote: Note = Array.isArray(note.content)
    ? note
    : { ...note, content: existing && Array.isArray(existing.content) ? existing.content : [] };

  return {
    ...store,
    notesById: {
      ...store.notesById,
      [safeNote.id]: safeNote,
    },
  };
};

export const patchNoteInStore = (
  store: NormalizedNoteStore,
  noteId: string,
  patch: Partial<Note>
): NormalizedNoteStore => {
  const existing = store.notesById[noteId];
  if (!existing) return store;

  const nextNote: Note = {
    ...existing,
    ...patch,
    id: existing.id,
    content: 'content' in patch
      ? normalizeContentBlocks(patch.content)
      : normalizeContentBlocks(existing.content),
  };

  return {
    ...store,
    notesById: {
      ...store.notesById,
      [noteId]: nextNote,
    },
  };
};

export const removeNoteFromStore = (
  store: NormalizedNoteStore,
  noteId: string
): NormalizedNoteStore => {
  if (!Object.prototype.hasOwnProperty.call(store.notesById, noteId)) {
    return store;
  }
  const nextNotesById = { ...store.notesById };
  delete nextNotesById[noteId];
  return {
    ...store,
    notesById: nextNotesById,
  };
};

/**
 * Single authoritative UI projection from normalized store -> `Folder[]`.
 * Guarantees every Folder has a sorted `notes: Note[]` array and every Note
 * appears in at most one Folder.
 */
export const selectFoldersWithNotes = (store: NormalizedNoteStore): Folder[] => {
  const notesByFolder = new Map<string, Note[]>();
  for (const note of Object.values(store.notesById)) {
    const list = notesByFolder.get(note.folder_id);
    if (list) {
      list.push(note);
    } else {
      notesByFolder.set(note.folder_id, [note]);
    }
  }

  for (const list of notesByFolder.values()) {
    list.sort((a, b) => compareNoteRevision(b.updated_at, a.updated_at));
  }

  const seen = new Set<string>();
  const orderedFolders: Folder[] = [];

  for (const id of store.folderOrder) {
    const folder = store.foldersById[id];
    if (!folder || seen.has(id)) continue;
    seen.add(id);
    orderedFolders.push({
      ...folder,
      notes: notesByFolder.get(id) ?? [],
    });
  }

  for (const [id, folder] of Object.entries(store.foldersById)) {
    if (seen.has(id)) continue;
    seen.add(id);
    orderedFolders.push({
      ...folder,
      notes: notesByFolder.get(id) ?? [],
    });
  }

  return orderedFolders;
};
