import { FontDefinition } from './types';

export const FONTS: FontDefinition[] = [
  // Editorial & Book Serifs
  {
    id: 'fraunces',
    name: 'Fraunces',
    category: 'serif',
    family: "'Fraunces', Georgia, serif",
    preloaded: true,
    suitableForTitle: true,
    suitableForBody: true,
    sample: 'Pocket notes & morning pages',
    displayTracking: '-0.02em',
    bodyLineHeight: '1.68',
    variationSettings: '"SOFT" 50, "opsz" 36',
  },
  {
    id: 'newsreader',
    name: 'Newsreader',
    category: 'serif',
    family: "'Newsreader', Georgia, serif",
    googleSpec: 'Newsreader:ital,opsz,wght@0,6..72,400..700;1,6..72,400..600',
    suitableForTitle: true,
    suitableForBody: true,
    sample: 'Quiet focus on crisp paper',
    displayTracking: '-0.022em',
    bodyLineHeight: '1.7',
  },
  {
    id: 'playfair',
    name: 'Playfair Display',
    category: 'serif',
    family: "'Playfair Display', Georgia, serif",
    googleSpec: 'Playfair+Display:ital,wght@0,500..700;1,500',
    suitableForTitle: true,
    suitableForBody: false,
    sample: 'Evening reflections in ink',
    displayTracking: '-0.02em',
  },
  {
    id: 'lora',
    name: 'Lora',
    category: 'serif',
    family: "'Lora', Georgia, serif",
    googleSpec: 'Lora:ital,wght@0,400..700;1,400..600',
    suitableForTitle: true,
    suitableForBody: true,
    sample: 'Warm stories by lamplight',
    displayTracking: '-0.015em',
    bodyLineHeight: '1.72',
  },
  {
    id: 'literata',
    name: 'Literata',
    category: 'serif',
    family: "'Literata', Georgia, serif",
    googleSpec: 'Literata:ital,opsz,wght@0,7..72,400..700;1,7..72,400..600',
    suitableForTitle: true,
    suitableForBody: true,
    sample: 'Effortless long-form reading',
    displayTracking: '-0.018em',
    bodyLineHeight: '1.72',
  },
  {
    id: 'crimson-pro',
    name: 'Crimson Pro',
    category: 'serif',
    family: "'Crimson Pro', Georgia, serif",
    googleSpec: 'Crimson+Pro:ital,wght@0,400..700;1,400..600',
    suitableForTitle: true,
    suitableForBody: true,
    sample: 'Classic letterpress notebook',
    displayTracking: '-0.015em',
    bodyLineHeight: '1.66',
  },

  // Clean & Expressive Sans
  {
    id: 'jakarta',
    name: 'Plus Jakarta Sans',
    category: 'sans',
    family: "'Plus Jakarta Sans', system-ui, -apple-system, sans-serif",
    preloaded: true,
    suitableForTitle: true,
    suitableForBody: true,
    sample: 'Fast thoughts, zero friction',
    displayTracking: '-0.02em',
    bodyLineHeight: '1.62',
  },
  {
    id: 'inter',
    name: 'Inter',
    category: 'sans',
    family: "'Inter', system-ui, -apple-system, sans-serif",
    googleSpec: 'Inter:wght@400;500;600;700',
    suitableForTitle: true,
    suitableForBody: true,
    sample: 'Crisp clarity at every size',
    displayTracking: '-0.025em',
    bodyLineHeight: '1.64',
  },
  {
    id: 'dm-sans',
    name: 'DM Sans',
    category: 'sans',
    family: "'DM Sans', system-ui, -apple-system, sans-serif",
    googleSpec: 'DM+Sans:ital,opsz,wght@0,9..40,400..700;1,9..40,400',
    suitableForTitle: true,
    suitableForBody: true,
    sample: 'Light geometric simplicity',
    displayTracking: '-0.022em',
    bodyLineHeight: '1.62',
  },
  {
    id: 'space-grotesk',
    name: 'Space Grotesk',
    category: 'display',
    family: "'Space Grotesk', system-ui, sans-serif",
    googleSpec: 'Space+Grotesk:wght@400;500;600;700',
    suitableForTitle: true,
    suitableForBody: true,
    sample: 'Sharp studio geometry',
    displayTracking: '-0.03em',
    bodyLineHeight: '1.62',
  },
  {
    id: 'bricolage',
    name: 'Bricolage Grotesque',
    category: 'display',
    family: "'Bricolage Grotesque', system-ui, sans-serif",
    googleSpec: 'Bricolage+Grotesque:opsz,wght@12..96,500..700',
    suitableForTitle: true,
    suitableForBody: false,
    sample: 'Sunny creative energy',
    displayTracking: '-0.03em',
  },
  {
    id: 'outfit',
    name: 'Outfit',
    category: 'sans',
    family: "'Outfit', system-ui, sans-serif",
    googleSpec: 'Outfit:wght@400;500;600;700',
    suitableForTitle: true,
    suitableForBody: true,
    sample: 'Smooth luminous modernism',
    displayTracking: '-0.02em',
    bodyLineHeight: '1.64',
  },
  {
    id: 'nunito',
    name: 'Nunito',
    category: 'sans',
    family: "'Nunito', system-ui, sans-serif",
    googleSpec: 'Nunito:ital,wght@0,400..700;1,400',
    suitableForTitle: true,
    suitableForBody: true,
    sample: 'Soft rounded cozy comfort',
    displayTracking: '-0.015em',
    bodyLineHeight: '1.66',
  },
  {
    id: 'archivo',
    name: 'Archivo',
    category: 'display',
    family: "'Archivo', system-ui, sans-serif",
    googleSpec: 'Archivo:wght@500;600;700',
    suitableForTitle: true,
    suitableForBody: true,
    sample: 'Bold Swiss editorial voice',
    displayTracking: '-0.025em',
    bodyLineHeight: '1.6',
  },
  {
    id: 'syne',
    name: 'Syne',
    category: 'display',
    family: "'Syne', system-ui, sans-serif",
    googleSpec: 'Syne:wght@600;700;800',
    suitableForTitle: true,
    suitableForBody: false,
    sample: 'Playful sculptural headlines',
    displayTracking: '-0.025em',
  },

  // Terminal & Typewriter Monospace
  {
    id: 'jetbrains-mono',
    name: 'JetBrains Mono',
    category: 'mono',
    family: "'JetBrains Mono', ui-monospace, SFMono-Regular, monospace",
    preloaded: true,
    suitableForTitle: true,
    suitableForBody: true,
    sample: 'clean_code && crisp_notes',
    displayTracking: '-0.025em',
    bodyLineHeight: '1.66',
  },
  {
    id: 'ibm-plex-mono',
    name: 'IBM Plex Mono',
    category: 'mono',
    family: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace",
    googleSpec: 'IBM+Plex+Mono:ital,wght@0,400;0,500;0,600;0,700;1,400',
    suitableForTitle: true,
    suitableForBody: true,
    sample: '> system.ready // write_now',
    displayTracking: '-0.02em',
    bodyLineHeight: '1.68',
  },
  {
    id: 'courier-prime',
    name: 'Courier Prime',
    category: 'mono',
    family: "'Courier Prime', ui-monospace, Courier, monospace",
    googleSpec: 'Courier+Prime:ital,wght@0,400;0,700;1,400',
    suitableForTitle: true,
    suitableForBody: true,
    sample: 'INT. STUDY - LATE NIGHT',
    displayTracking: '-0.015em',
    bodyLineHeight: '1.7',
  },

  // Handwritten & Notebook Script
  {
    id: 'caveat',
    name: 'Caveat',
    category: 'hand',
    family: "'Caveat', cursive",
    googleSpec: 'Caveat:wght@500;600;700',
    suitableForTitle: true,
    suitableForBody: false,
    sample: 'Quick sketch & margin idea',
    displayTracking: '0em',
  },
  {
    id: 'patrick-hand',
    name: 'Patrick Hand',
    category: 'hand',
    family: "'Patrick Hand', cursive",
    googleSpec: 'Patrick+Hand',
    suitableForTitle: true,
    suitableForBody: true,
    sample: 'Neat handwritten field notes',
    displayTracking: '0.01em',
    bodyLineHeight: '1.68',
  },
];

export const FONT_MAP: Record<string, FontDefinition> = Object.fromEntries(
  FONTS.map((f) => [f.id, f])
);

export function getFontById(id: string | null | undefined, fallbackId: string): FontDefinition {
  if (id && FONT_MAP[id]) return FONT_MAP[id];
  return FONT_MAP[fallbackId] ?? FONTS[0];
}

const loadedFontIds = new Set<string>(
  FONTS.filter((f) => f.preloaded).map((f) => f.id)
);

/**
 * Lazy-load one or more Google Fonts on demand with deduplication.
 * Zero network cost on initial boot when using preloaded default fonts.
 */
export function ensureFontsLoaded(fontIds: Array<string | null | undefined>): void {
  if (typeof document === 'undefined') return;
  const toLoad: FontDefinition[] = [];
  for (const id of fontIds) {
    if (!id || loadedFontIds.has(id)) continue;
    const def = FONT_MAP[id];
    if (!def || !def.googleSpec) {
      loadedFontIds.add(id);
      continue;
    }
    loadedFontIds.add(id);
    toLoad.push(def);
  }
  if (toLoad.length === 0) return;

  // Batch up to 6 fonts per stylesheet link to keep requests fast and Workbox-friendly
  for (let i = 0; i < toLoad.length; i += 6) {
    const chunk = toLoad.slice(i, i + 6);
    const query = chunk.map((f) => `family=${f.googleSpec}`).join('&');
    const href = `https://fonts.googleapis.com/css2?${query}&display=swap`;
    if (document.querySelector(`link[data-nota-fonts="${chunk.map((f) => f.id).join(',')}"]`)) {
      continue;
    }
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.dataset.notaFonts = chunk.map((f) => f.id).join(',');
    document.head.appendChild(link);
  }
}

/**
 * Load all picker fonts smoothly in compact batches when the user opens the Fonts tab.
 */
export function preloadAllPickerFonts(): void {
  ensureFontsLoaded(FONTS.map((f) => f.id));
}
