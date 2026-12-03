/**
 * Lightweight platform helpers for showing accurate keyboard shortcut hints
 * (⌘ on macOS/iOS/iPadOS, Ctrl on Windows/Linux/other platforms).
 */

interface NavigatorWithUAData extends Navigator {
  userAgentData?: {
    platform?: string;
  };
}

export function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as NavigatorWithUAData;
  const rawPlatform = (nav.userAgentData?.platform || nav.platform || '').toLowerCase();
  if (rawPlatform) {
    if (/(mac|iphone|ipad|ipod)/.test(rawPlatform)) return true;
    if (/(win|linux|android|cros)/.test(rawPlatform)) return false;
  }
  const ua = (nav.userAgent || '').toLowerCase();
  return /(macintosh|mac os x|iphone|ipad|ipod)/.test(ua);
}

export function getSearchShortcutLabel(): string {
  return isApplePlatform() ? '⌘K' : 'Ctrl K';
}

export function formatShortcut(key: string): string {
  return isApplePlatform() ? `⌘${key}` : `Ctrl+${key}`;
}
