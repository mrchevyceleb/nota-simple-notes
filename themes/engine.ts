import {
  BackgroundDefinition,
  ColorMode,
  ResolvedTheme,
  SurfaceStyle,
  ThemeConfig,
  ThemePalette,
} from './types';
import { BACKGROUNDS, getBackgroundById } from './backgrounds';
import { ensureFontsLoaded, FONTS, getFontById } from './fonts';
import { DEFAULT_LOOK_ID, getLookById, LOOKS } from './looks';
import { ACCENT_SWATCHES, applyAccentOverride, getAccentSwatchById } from './contrast';

export const THEME_CONFIG_STORAGE_KEY = 'nota_theme_config_v1';
export const THEME_BOOT_STORAGE_KEY = 'nota_theme_boot_v1';
export const LEGACY_THEME_STORAGE_KEY = 'theme';

export interface ThemeBootSnapshot {
  ownerId: string | null;
  mode: ColorMode;
  explicitMode: boolean;
  deskBg: string;
  ink: string;
  metaThemeColor: string;
  surface: SurfaceStyle;
  titleFontFamily: string;
  bodyFontFamily: string;
  fontHref?: string;
  bgColor: string;
  bgImage?: string;
  bgSize?: string;
  sceneImage?: string;
  sceneScrim?: string;
}

const VALID_SURFACES = new Set<SurfaceStyle>([
  'tactile',
  'glass',
  'minimal',
  'terminal',
  'editorial',
]);

export function getSystemColorMode(): ColorMode {
  if (typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

export function createDefaultThemeConfig(mode?: ColorMode): ThemeConfig {
  return {
    version: 1,
    lookId: DEFAULT_LOOK_ID,
    mode: mode ?? getSystemColorMode(),
    titleFontId: null,
    bodyFontId: null,
    backgroundId: null,
    accentId: null,
    surfaceOverride: null,
    animationsEnabled: true,
    updatedAt: '',
  };
}

export function sanitizeThemeConfig(
  raw: unknown,
  fallbackMode?: ColorMode
): ThemeConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const look = getLookById(typeof obj.lookId === 'string' ? obj.lookId : DEFAULT_LOOK_ID);
  const mode: ColorMode =
    obj.mode === 'light' || obj.mode === 'dark'
      ? obj.mode
      : fallbackMode ?? look.defaultMode;

  const titleFontId =
    typeof obj.titleFontId === 'string' && getFontById(obj.titleFontId, '').id === obj.titleFontId
      ? obj.titleFontId
      : null;

  const bodyFontId =
    typeof obj.bodyFontId === 'string' && getFontById(obj.bodyFontId, '').id === obj.bodyFontId
      ? obj.bodyFontId
      : null;

  const backgroundId =
    typeof obj.backgroundId === 'string' &&
    getBackgroundById(obj.backgroundId, '').id === obj.backgroundId
      ? obj.backgroundId
      : null;

  const accentId =
    typeof obj.accentId === 'string' && getAccentSwatchById(obj.accentId)
      ? obj.accentId
      : null;

  const surfaceOverride =
    typeof obj.surfaceOverride === 'string' &&
    VALID_SURFACES.has(obj.surfaceOverride as SurfaceStyle)
      ? (obj.surfaceOverride as SurfaceStyle)
      : null;

  const animationsEnabled =
    typeof obj.animationsEnabled === 'boolean' ? obj.animationsEnabled : true;

  const updatedAt = typeof obj.updatedAt === 'string' ? obj.updatedAt : '';

  return {
    version: 1,
    lookId: look.id,
    mode,
    titleFontId,
    bodyFontId,
    backgroundId,
    accentId,
    surfaceOverride,
    animationsEnabled,
    updatedAt,
  };
}

export function loadLocalThemeConfig(): ThemeConfig {
  if (typeof window === 'undefined') return createDefaultThemeConfig('light');
  try {
    const raw = window.localStorage.getItem(THEME_CONFIG_STORAGE_KEY);
    if (raw) {
      const parsed = sanitizeThemeConfig(JSON.parse(raw));
      if (parsed) return parsed;
    }
    const legacy = window.localStorage.getItem(LEGACY_THEME_STORAGE_KEY);
    if (legacy === 'dark' || legacy === 'light') {
      return createDefaultThemeConfig(legacy);
    }
  } catch {
    // Ignore storage read errors in restricted contexts
  }
  return createDefaultThemeConfig();
}

export function resolveTheme(config: ThemeConfig): ResolvedTheme {
  const look = getLookById(config.lookId);
  const accentSwatch = getAccentSwatchById(config.accentId);
  const lightPalette: ThemePalette = accentSwatch
    ? applyAccentOverride(look.light, accentSwatch, 'light')
    : look.light;
  const darkPalette: ThemePalette = accentSwatch
    ? applyAccentOverride(look.dark, accentSwatch, 'dark')
    : look.dark;

  const palette = config.mode === 'dark' ? darkPalette : lightPalette;
  const titleFont = getFontById(config.titleFontId, look.titleFontId);
  const bodyFont = getFontById(config.bodyFontId, look.bodyFontId);
  const background = getBackgroundById(config.backgroundId, look.backgroundId);
  const surface = config.surfaceOverride ?? look.surface;

  const isCustomized = Boolean(
    config.titleFontId ||
      config.bodyFontId ||
      config.backgroundId ||
      config.accentId ||
      config.surfaceOverride
  );

  return {
    config,
    look,
    mode: config.mode,
    surface,
    palette,
    lightPalette,
    darkPalette,
    titleFont,
    bodyFont,
    background,
    accentSwatch,
    isCustomized,
  };
}

export function applyResolvedThemeToDocument(resolved: ResolvedTheme): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const { mode, palette, lightPalette, darkPalette, titleFont, bodyFont, look, surface, background } =
    resolved;

  // Trigger on-demand font loading for active title & body fonts
  ensureFontsLoaded([titleFont.id, bodyFont.id]);

  // Toggle dark class & color-scheme
  if (mode === 'dark') {
    root.classList.add('dark');
    root.style.colorScheme = 'dark';
  } else {
    root.classList.remove('dark');
    root.style.colorScheme = 'light';
  }

  root.dataset.notaLook = look.id;
  root.dataset.notaSurface = surface;
  root.dataset.notaBgKind = background.category;
  root.dataset.notaDeskChip = background.needsDeskLabelChip ? 'true' : 'false';

  const set = (name: string, value: string) => root.style.setProperty(name, value);

  // Sync Tailwind v4 @theme semantic tokens so existing Tailwind utilities transform automatically
  set('--color-paper', lightPalette.deskBg);
  set('--color-paper-sheet', lightPalette.sheetBg);
  set('--color-paper-rail', lightPalette.railTop);
  set('--color-paper-dark', darkPalette.deskBg);
  set('--color-paper-sheet-dark', darkPalette.editorSheetBg);
  set('--color-charcoal-dark', darkPalette.sheetBg);
  set('--color-rail-dark', darkPalette.railTop);
  set('--color-text-dark', darkPalette.ink);
  set('--color-border-dark', darkPalette.borderStrong);
  set('--color-accent', lightPalette.accent);
  set('--color-accent-dark', darkPalette.accent);
  set('--color-charcoal', lightPalette.ink);
  set('--color-chrome', lightPalette.borderStrong);

  // Typography tokens
  set('--font-display', titleFont.family);
  set('--font-body', bodyFont.family);
  set('--font-sans', bodyFont.family);
  set('--nota-display-tracking', titleFont.displayTracking ?? '-0.02em');
  set('--nota-display-variation', titleFont.variationSettings ?? 'normal');
  set('--nota-body-leading', bodyFont.bodyLineHeight ?? '1.62');

  // Shape tokens
  set('--nota-radius-card', look.cardRadius);
  set('--nota-radius-btn', look.buttonRadius);

  // Active mode semantic surface tokens
  set('--nota-desk-bg', palette.deskBg);
  set('--nota-rail-top', palette.railTop);
  set('--nota-rail-bot', palette.railBot);
  set('--nota-header-bg', palette.headerBg);
  set('--nota-card-bg', palette.cardBg);
  set('--nota-card-hover-bg', palette.cardHoverBg);
  set('--nota-editor-sheet-bg', palette.editorSheetBg);
  set('--nota-sheet-bg', palette.sheetBg);
  set('--nota-dock-bg', palette.dockBg);
  set('--nota-well-bg', palette.wellBg);
  set('--nota-ink', palette.ink);
  set('--nota-ink-muted', palette.inkMuted);
  set('--nota-border', palette.border);
  set('--nota-border-strong', palette.borderStrong);
  set('--nota-rim', palette.rim);
  set('--nota-accent', palette.accent);
  set('--nota-accent-hover', palette.accentHover);
  set('--nota-accent-lip', palette.accentLip);
  set('--nota-accent-glow', palette.accentGlow);

  // Button & keycap tokens
  set('--nota-btn-primary-top', palette.btnPrimaryTop);
  set('--nota-btn-primary-mid', palette.btnPrimaryMid);
  set('--nota-btn-primary-bot', palette.btnPrimaryBot);
  set('--nota-btn-primary-lip', palette.btnPrimaryLip);
  set('--nota-btn-primary-fg', palette.btnPrimaryFg);
  set('--nota-btn-sec-top', palette.btnSecTop);
  set('--nota-btn-sec-bot', palette.btnSecBot);
  set('--nota-btn-sec-fg', palette.btnSecFg);
  set('--nota-kbd-top', palette.kbdTop);
  set('--nota-kbd-bot', palette.kbdBot);
  set('--nota-kbd-fg', palette.kbdFg);

  // Prose, editor & logo tokens
  set('--nota-prose-link', palette.proseLink);
  set('--nota-prose-link-hover', palette.proseLinkHover);
  set('--nota-prose-code-bg', palette.proseCodeBg);
  set('--nota-prose-code-fg', palette.proseCodeFg);
  set('--nota-prose-pre-bg', palette.prosePreBg);
  set('--nota-prose-pre-fg', palette.prosePreFg);
  set('--nota-table-head-bg', palette.tableHeadBg);
  set('--nota-paper-line', palette.paperLine);
  set('--nota-logo-top', palette.logoGradTop);
  set('--nota-logo-mid', palette.logoGradMid);
  set('--nota-logo-bot', palette.logoGradBot);
  set('--nota-logo-lip', palette.logoLip);
  set('--nota-logo-fg', palette.logoFg);

  // Desk label chip background for crisp legibility over photo scenes or vivid animated backdrops
  set(
    '--nota-desk-chip-bg',
    mode === 'dark' ? 'rgba(10, 12, 18, 0.56)' : 'rgba(255, 255, 255, 0.76)'
  );

  // Browser chrome theme-color
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', palette.metaThemeColor);
  }
}

export function persistBootSnapshot(resolved: ResolvedTheme, ownerId: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const bgLayer = resolved.mode === 'dark' ? resolved.background.dark : resolved.background.light;
    const specs = Array.from(
      new Set(
        [resolved.titleFont, resolved.bodyFont]
          .filter((f) => !f.preloaded && f.googleSpec)
          .map((f) => f.googleSpec as string)
      )
    );
    const boot: ThemeBootSnapshot = {
      ownerId,
      mode: resolved.mode,
      explicitMode: Boolean(resolved.config.updatedAt),
      deskBg: resolved.palette.deskBg,
      ink: resolved.palette.ink,
      metaThemeColor: resolved.palette.metaThemeColor,
      surface: resolved.surface,
      titleFontFamily: resolved.titleFont.family,
      bodyFontFamily: resolved.bodyFont.family,
      fontHref:
        specs.length > 0
          ? `https://fonts.googleapis.com/css2?${specs.map((s) => `family=${s}`).join('&')}&display=swap`
          : undefined,
      bgColor: bgLayer.backgroundColor,
      bgImage: bgLayer.backgroundImage,
      bgSize: bgLayer.backgroundSize,
      sceneImage: resolved.background.sceneImage,
      sceneScrim:
        resolved.mode === 'dark'
          ? resolved.background.sceneScrimDark
          : resolved.background.sceneScrimLight,
    };
    window.localStorage.setItem(THEME_BOOT_STORAGE_KEY, JSON.stringify(boot));
  } catch {
    // Ignore storage write errors
  }
}

export function persistAnonymousThemeConfig(resolved: ResolvedTheme): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(THEME_CONFIG_STORAGE_KEY, JSON.stringify(resolved.config));
    if (resolved.config.updatedAt) {
      window.localStorage.setItem(LEGACY_THEME_STORAGE_KEY, resolved.mode);
    }
  } catch {
    // Ignore storage write errors
  }
}

function pickRandom<T>(items: T[], exclude?: (item: T) => boolean): T {
  const pool = exclude ? items.filter((i) => !exclude(i)) : items;
  const list = pool.length > 0 ? pool : items;
  return list[Math.floor(Math.random() * list.length)];
}

/**
 * Curated surprise shuffle: always produces a cohesive, readable, genuinely distinct look.
 * Alternates between pure signature Looks and playful remixed combos (harmonious font + backdrop + optional accent).
 */
export function buildShuffledThemeConfig(current: ThemeConfig): ThemeConfig {
  const nextLook = pickRandom(LOOKS, (l) => l.id === current.lookId);
  const isRemix = Math.random() < 0.45;

  if (!isRemix) {
    return {
      version: 1,
      lookId: nextLook.id,
      mode: nextLook.defaultMode,
      titleFontId: null,
      bodyFontId: null,
      backgroundId: null,
      accentId: null,
      surfaceOverride: null,
      animationsEnabled: current.animationsEnabled,
      updatedAt: new Date().toISOString(),
    };
  }

  const mode: ColorMode = nextLook.defaultMode;
  const titlePool = FONTS.filter((f) => f.suitableForTitle);
  const bodyPool = FONTS.filter((f) => f.suitableForBody);
  const bgPool = BACKGROUNDS.filter(
    (b: BackgroundDefinition) => !b.recommendedMode || b.recommendedMode === mode || b.category !== 'scene'
  );

  const randomTitle = pickRandom(titlePool, (f) => f.id === nextLook.titleFontId);
  const randomBody = pickRandom(bodyPool);
  const randomBg = pickRandom(bgPool, (b) => b.id === nextLook.backgroundId);
  const randomAccent = Math.random() < 0.5 ? pickRandom(ACCENT_SWATCHES).id : null;

  return {
    version: 1,
    lookId: nextLook.id,
    mode,
    titleFontId: randomTitle.id,
    bodyFontId: randomBody.id,
    backgroundId: randomBg.id,
    accentId: randomAccent,
    surfaceOverride: null,
    animationsEnabled: current.animationsEnabled,
    updatedAt: new Date().toISOString(),
  };
}
