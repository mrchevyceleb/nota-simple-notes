export interface NoteViewPlace {
  noteId: string;
  scrollTop: number;
  scrollLeft: number;
  scale: number;
  blockId: string | null;
  offsets: { start: number; end: number } | null;
}

interface EditorUpdateHandle {
  isBusy: () => boolean;
  capturePlace: () => NoteViewPlace | null;
}

const PLACE_KEY = 'nota_update_place_v1', UPDATE_POLL_MS = 5 * 60 * 1000, VISIBLE_IDLE_MS = 30_000, HIDDEN_IDLE_MS = 1_500;
let updateReady = false, reloading = false, isComposing = false, lastActivityAt = Date.now();
let applyTimer: number | null = null;
let editorHandle: EditorUpdateHandle | null = null;

export function consumeSavedNotePlace(noteId: string): NoteViewPlace | null {
  try {
    const raw = window.sessionStorage.getItem(PLACE_KEY);
    if (!raw) return null;
    window.sessionStorage.removeItem(PLACE_KEY);
    const parsed = JSON.parse(raw) as NoteViewPlace;
    return parsed?.noteId === noteId ? parsed : null;
  } catch {
    return null;
  }
}

export function scheduleAppUpdate(): void {
  if (!updateReady || reloading) return;
  if (applyTimer !== null) { window.clearTimeout(applyTimer); applyTimer = null; }
  if (navigator.onLine === false || isComposing || editorHandle?.isBusy()) return;

  const waitMs = (document.visibilityState === 'hidden' ? HIDDEN_IDLE_MS : VISIBLE_IDLE_MS) - (Date.now() - lastActivityAt);
  if (waitMs > 0) {
    applyTimer = window.setTimeout(() => { applyTimer = null; scheduleAppUpdate(); }, waitMs);
    return;
  }
  if (document.querySelector('[aria-modal="true"]')) return;
  reloading = true;
  try {
    const place = editorHandle?.capturePlace();
    if (place) window.sessionStorage.setItem(PLACE_KEY, JSON.stringify(place));
  } catch {}
  window.location.reload();
}

export function registerAppUpdateEditor(handle: EditorUpdateHandle): () => void {
  editorHandle = handle;
  return () => { if (editorHandle === handle) { editorHandle = null; scheduleAppUpdate(); } };
}

export function initAppAutoUpdate(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  lastActivityAt = Date.now();
  let activeSw: ServiceWorker | null = navigator.serviceWorker.controller;
  let registration: ServiceWorkerRegistration | null = null;

  const syncController = () => {
    const current = navigator.serviceWorker.controller;
    if (!current) return;
    if (!activeSw) { activeSw = current; return; }
    if (current !== activeSw) { activeSw = current; updateReady = true; scheduleAppUpdate(); }
  };
  const checkForUpdate = () => {
    syncController();
    if (updateReady) { scheduleAppUpdate(); return; }
    if (registration && navigator.onLine !== false) registration.update().catch(() => {});
  };
  const markActivity = () => { lastActivityAt = Date.now(); if (updateReady) scheduleAppUpdate(); };

  navigator.serviceWorker.addEventListener('controllerchange', syncController);
  for (const evt of ['keydown', 'input', 'pointerdown', 'wheel'] as const) {
    window.addEventListener(evt, markActivity, { capture: true, passive: true });
  }
  window.addEventListener('compositionstart', () => { isComposing = true; markActivity(); }, true);
  window.addEventListener('compositionend', () => { isComposing = false; markActivity(); }, true);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkForUpdate();
    else scheduleAppUpdate();
  });
  window.addEventListener('focus', checkForUpdate);
  window.addEventListener('pageshow', checkForUpdate);
  window.addEventListener('online', checkForUpdate);

  const register = async () => {
    try {
      if (!activeSw) activeSw = (await navigator.serviceWorker.getRegistration('/'))?.active ?? null;
      registration = await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
      checkForUpdate();
      window.setInterval(checkForUpdate, UPDATE_POLL_MS);
    } catch (err) {
      console.warn('Service worker registration failed:', err);
    }
  };
  if (document.readyState === 'complete') void register();
  else window.addEventListener('load', () => { void register(); }, { once: true });
}
