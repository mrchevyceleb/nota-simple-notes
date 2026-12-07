import { AccentSwatch, ColorMode, ThemePalette } from './types';

export interface RgbColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export function parseColor(input: string): RgbColor | null {
  const trimmed = input.trim();
  const hexMatch = trimmed.match(/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
  if (hexMatch) {
    const raw = hexMatch[1];
    if (raw.length === 3) {
      return {
        r: parseInt(raw[0] + raw[0], 16),
        g: parseInt(raw[1] + raw[1], 16),
        b: parseInt(raw[2] + raw[2], 16),
        a: 1,
      };
    }
    const r = parseInt(raw.slice(0, 2), 16);
    const g = parseInt(raw.slice(2, 4), 16);
    const b = parseInt(raw.slice(4, 6), 16);
    const a = raw.length === 8 ? parseInt(raw.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a };
  }

  const rgbaMatch = trimmed.match(
    /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i
  );
  if (rgbaMatch) {
    return {
      r: Math.max(0, Math.min(255, Number(rgbaMatch[1]))),
      g: Math.max(0, Math.min(255, Number(rgbaMatch[2]))),
      b: Math.max(0, Math.min(255, Number(rgbaMatch[3]))),
      a: rgbaMatch[4] !== undefined ? Math.max(0, Math.min(1, Number(rgbaMatch[4]))) : 1,
    };
  }
  return null;
}

export function compositeOver(fg: RgbColor, bg: RgbColor): RgbColor {
  const alpha = fg.a;
  return {
    r: Math.round(fg.r * alpha + bg.r * (1 - alpha)),
    g: Math.round(fg.g * alpha + bg.g * (1 - alpha)),
    b: Math.round(fg.b * alpha + bg.b * (1 - alpha)),
    a: 1,
  };
}

export function relativeLuminance(rgb: RgbColor): number {
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(rgb.r) + 0.7152 * toLinear(rgb.g) + 0.0722 * toLinear(rgb.b);
}

export function contrastRatio(colorA: string, colorB: string, backdrop = '#FFFFFF'): number {
  const parsedBackdrop = parseColor(backdrop) ?? { r: 255, g: 255, b: 255, a: 1 };
  const rawA = parseColor(colorA);
  const rawB = parseColor(colorB);
  if (!rawA || !rawB) return 1;
  const solidB = rawB.a < 1 ? compositeOver(rawB, parsedBackdrop) : rawB;
  const solidA = rawA.a < 1 ? compositeOver(rawA, solidB) : rawA;
  const l1 = relativeLuminance(solidA);
  const l2 = relativeLuminance(solidB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function mixHex(hexA: string, hexB: string, weightB: number): string {
  const a = parseColor(hexA);
  const b = parseColor(hexB);
  if (!a || !b) return hexA;
  const t = Math.max(0, Math.min(1, weightB));
  const r = Math.round(a.r * (1 - t) + b.r * t);
  const g = Math.round(a.g * (1 - t) + b.g * t);
  const bl = Math.round(a.b * (1 - t) + b.b * t);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${bl.toString(16).padStart(2, '0')}`.toUpperCase();
}

export function hexToRgba(hex: string, alpha: number): string {
  const c = parseColor(hex);
  if (!c) return `rgba(217, 85, 45, ${alpha})`;
  return `rgba(${c.r}, ${c.g}, ${c.b}, ${alpha})`;
}

export function pickReadableForeground(bgHex: string): string {
  const whiteContrast = contrastRatio('#FFFFFF', bgHex);
  const darkContrast = contrastRatio('#0B1014', bgHex);
  return whiteContrast >= darkContrast ? '#FFFFFF' : '#0B1014';
}

/**
 * Curated high-contrast studio accent inks that work across both light and dark modes.
 */
export const ACCENT_SWATCHES: AccentSwatch[] = [
  { id: 'vermilion', name: 'Vermilion', lightHex: '#B83B15', darkHex: '#EA683D' },
  { id: 'cobalt', name: 'Cobalt', lightHex: '#1D5AD1', darkHex: '#60A5FA' },
  { id: 'emerald', name: 'Emerald', lightHex: '#147A4E', darkHex: '#34D399' },
  { id: 'plum', name: 'Plum', lightHex: '#7B2CBF', darkHex: '#C084FC' },
  { id: 'berry', name: 'Berry', lightHex: '#B52B57', darkHex: '#F472B6' },
  { id: 'amber', name: 'Marigold', lightHex: '#A65D08', darkHex: '#F59E0B' },
  { id: 'teal', name: 'Lagoon', lightHex: '#0F6E6E', darkHex: '#2DD4BF' },
  { id: 'crimson', name: 'Crimson', lightHex: '#B91C1C', darkHex: '#F87171' },
  { id: 'indigo', name: 'Indigo', lightHex: '#4338CA', darkHex: '#818CF8' },
  { id: 'ink', name: 'Sumi Ink', lightHex: '#1F2937', darkHex: '#E5E7EB' },
];

export function getAccentSwatchById(id: string | null | undefined): AccentSwatch | null {
  if (!id) return null;
  return ACCENT_SWATCHES.find((s) => s.id === id) ?? null;
}

/**
 * Derive accessible button, link, and glow tokens when the user overrides accent ink.
 * Ensures >= 4.5:1 button text contrast and >= 4.5:1 link contrast on card/editor surfaces.
 */
function brightenCss(hex: string, factor: number): string {
  const c = parseColor(hex);
  if (!c) return hex;
  const r = Math.min(255, Math.round(c.r * factor));
  const g = Math.min(255, Math.round(c.g * factor));
  const b = Math.min(255, Math.round(c.b * factor));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`.toUpperCase();
}

export function applyAccentOverride(
  palette: ThemePalette,
  swatch: AccentSwatch,
  mode: ColorMode
): ThemePalette {
  const baseHex = mode === 'dark' ? swatch.darkHex : swatch.lightHex;
  // Calibrate primary button fill so top, mid, bot, AND exact CSS brightness(1.04) hover all clear WCAG AA >= 4.5:1
  let btnMid = baseHex;
  const btnFg = pickReadableForeground(btnMid);

  const buildStops = (mid: string) => {
    const top = btnFg === '#FFFFFF' ? mixHex(mid, '#FFFFFF', 0.07) : mixHex(mid, '#FFFFFF', 0.11);
    const bot = mixHex(mid, '#000000', 0.14);
    const hoverTop = brightenCss(top, 1.04);
    const hoverBot = brightenCss(bot, 1.04);
    return { top, bot, hoverTop, hoverBot };
  };

  let stops = buildStops(btnMid);
  let guard = 0;
  while (
    (contrastRatio(btnFg, stops.hoverTop) < 4.55 ||
      contrastRatio(btnFg, stops.hoverBot) < 4.55 ||
      contrastRatio(btnFg, stops.top) < 4.65 ||
      contrastRatio(btnFg, btnMid) < 4.75 ||
      contrastRatio(btnFg, stops.bot) < 4.65) &&
    guard < 12
  ) {
    btnMid = btnFg === '#FFFFFF' ? mixHex(btnMid, '#000000', 0.1) : mixHex(btnMid, '#FFFFFF', 0.1);
    stops = buildStops(btnMid);
    guard += 1;
  }

  const btnTop = stops.top;
  const btnBot = stops.bot;
  const btnLip = mixHex(btnMid, '#000000', 0.34);

  // Calibrate prose link color against editorSheetBg
  let proseLink = baseHex;
  guard = 0;
  while (contrastRatio(proseLink, palette.editorSheetBg, palette.deskBg) < 4.7 && guard < 10) {
    proseLink =
      mode === 'dark'
        ? mixHex(proseLink, '#FFFFFF', 0.16)
        : mixHex(proseLink, '#000000', 0.16);
    guard += 1;
  }

  const proseLinkHover =
    mode === 'dark' ? mixHex(proseLink, '#FFFFFF', 0.2) : mixHex(proseLink, '#000000', 0.2);

  return {
    ...palette,
    accent: baseHex,
    accentHover: mode === 'dark' ? mixHex(baseHex, '#FFFFFF', 0.12) : mixHex(baseHex, '#000000', 0.12),
    accentLip: btnLip,
    accentGlow: hexToRgba(baseHex, mode === 'dark' ? 0.38 : 0.32),
    btnPrimaryTop: btnTop,
    btnPrimaryMid: btnMid,
    btnPrimaryBot: btnBot,
    btnPrimaryLip: btnLip,
    btnPrimaryFg: btnFg,
    proseLink,
    proseLinkHover,
    proseCodeFg: proseLink,
    logoGradTop: mixHex(btnMid, '#FFFFFF', 0.18),
    logoGradMid: btnMid,
    logoGradBot: mixHex(btnMid, '#000000', 0.18),
    logoLip: btnLip,
    logoFg: btnFg,
  };
}
