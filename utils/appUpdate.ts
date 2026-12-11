const UPDATE_POLL_MS = 10 * 60 * 1000;

let updateReady = false;
let reloading = false;
let isEditorBusy: (() => boolean) | null = null;

function tryReloadWhenHidden(): void {
  if (!updateReady || reloading || document.visibilityState !== 'hidden' || isEditorBusy?.()) return;
  reloading = true;
  window.location.reload();
}

export function registerAppUpdateBusyCheck(check: () => boolean): () => void {
  isEditorBusy = check;
  return () => { isEditorBusy = null; };
}

export function initAppAutoUpdate(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  let activeSw: ServiceWorker | null = navigator.serviceWorker.controller;
  let registration: ServiceWorkerRegistration | null = null;

  const syncController = () => {
    const current = navigator.serviceWorker.controller;
    if (!current) return;
    if (!activeSw) { activeSw = current; return; }
    if (current !== activeSw) { activeSw = current; updateReady = true; tryReloadWhenHidden(); }
  };
  const checkForUpdate = () => {
    syncController();
    if (updateReady) tryReloadWhenHidden();
    else if (registration) registration.update().catch(() => {});
  };

  navigator.serviceWorker.addEventListener('controllerchange', syncController);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') tryReloadWhenHidden();
    else checkForUpdate();
  });

  window.addEventListener('load', async () => {
    try {
      if (!activeSw) activeSw = (await navigator.serviceWorker.getRegistration('/'))?.active ?? null;
      registration = await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
      checkForUpdate();
      window.setInterval(checkForUpdate, UPDATE_POLL_MS);
    } catch (err) {
      console.warn('Service worker registration failed:', err);
    }
  }, { once: true });
}
