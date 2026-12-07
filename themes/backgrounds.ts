import { BackgroundDefinition } from './types';

// Crisp inline SVG noise/fiber textures encoded cleanly (zero runtime btoa calls, works in SSR/tests too)
const PAPER_GRAIN_LIGHT =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.82' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='160' height='160' filter='url(%23n)' opacity='0.055'/%3E%3C/svg%3E\")";

const PAPER_GRAIN_DARK =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.82' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='160' height='160' filter='url(%23n)' opacity='0.065'/%3E%3C/svg%3E\")";

const LINEN_WEAVE_LIGHT =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12'%3E%3Cpath d='M0 3h12M0 9h12' stroke='%23413021' stroke-opacity='0.05' stroke-width='1'/%3E%3Cpath d='M3 0v12M9 0v12' stroke='%23413021' stroke-opacity='0.04' stroke-width='1'/%3E%3C/svg%3E\")";

const LINEN_WEAVE_DARK =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12'%3E%3Cpath d='M0 3h12M0 9h12' stroke='%23ffe8d0' stroke-opacity='0.045' stroke-width='1'/%3E%3Cpath d='M3 0v12M9 0v12' stroke='%23ffe8d0' stroke-opacity='0.035' stroke-width='1'/%3E%3C/svg%3E\")";

const TERRAZZO_LIGHT =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='120'%3E%3Cpolygon points='14,18 26,14 23,28' fill='%23D9552D' fill-opacity='0.11'/%3E%3Cpolygon points='76,12 88,18 80,26' fill='%232F6FED' fill-opacity='0.10'/%3E%3Cpolygon points='46,56 58,50 62,64 49,66' fill='%23D98A16' fill-opacity='0.12'/%3E%3Cpolygon points='95,72 108,68 104,84' fill='%231F8A5B' fill-opacity='0.11'/%3E%3Cpolygon points='18,86 32,80 28,96' fill='%23C8436B' fill-opacity='0.10'/%3E%3Ccircle cx='66' cy='96' r='3.5' fill='%23413021' fill-opacity='0.08'/%3E%3Ccircle cx='38' cy='28' r='2.5' fill='%23413021' fill-opacity='0.07'/%3E%3C/svg%3E\")";

const TERRAZZO_DARK =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='120'%3E%3Cpolygon points='14,18 26,14 23,28' fill='%23EA683D' fill-opacity='0.14'/%3E%3Cpolygon points='76,12 88,18 80,26' fill='%2360A5FA' fill-opacity='0.12'/%3E%3Cpolygon points='46,56 58,50 62,64 49,66' fill='%23F5B942' fill-opacity='0.13'/%3E%3Cpolygon points='95,72 108,68 104,84' fill='%2334D399' fill-opacity='0.12'/%3E%3Cpolygon points='18,86 32,80 28,96' fill='%23F472B6' fill-opacity='0.12'/%3E%3Ccircle cx='66' cy='96' r='3.5' fill='%23FFE8D0' fill-opacity='0.07'/%3E%3C/svg%3E\")";

export const BACKGROUNDS: BackgroundDefinition[] = [
  // =========================================================================
  // ANIMATED BACKGROUNDS (Calm, living, battery- & reduced-motion-safe)
  // =========================================================================
  {
    id: 'anim-aurora',
    name: 'Northern Aurora',
    category: 'animated',
    tagline: 'Slow-breathing emerald & violet light ribbons',
    animatedEffect: 'aurora',
    recommendedMode: 'dark',
    needsDeskLabelChip: true,
    swatchStyle: {
      backgroundColor: '#0A1420',
      backgroundImage:
        'radial-gradient(circle at 25% 30%, rgba(45,212,191,0.52), transparent 55%), radial-gradient(circle at 75% 70%, rgba(167,139,250,0.48), transparent 58%)',
    },
    light: {
      backgroundColor: '#EAF3F6',
      backgroundImage:
        'radial-gradient(ellipse 75% 55% at 20% 15%, rgba(20,184,166,0.16), transparent 62%), radial-gradient(ellipse 68% 55% at 82% 85%, rgba(124,58,237,0.13), transparent 65%)',
    },
    dark: {
      backgroundColor: '#09121B',
      backgroundImage:
        'radial-gradient(ellipse 78% 58% at 22% 16%, rgba(20,184,166,0.22), transparent 64%), radial-gradient(ellipse 70% 54% at 80% 82%, rgba(139,92,246,0.20), transparent 64%)',
    },
  },
  {
    id: 'anim-neon-mesh',
    name: 'Neon Prism',
    category: 'animated',
    tagline: 'Luminous frosted glass light orbs',
    animatedEffect: 'neon-mesh',
    recommendedMode: 'dark',
    needsDeskLabelChip: true,
    swatchStyle: {
      backgroundColor: '#0B0A1F',
      backgroundImage:
        'radial-gradient(circle at 24% 28%, rgba(34,211,238,0.62), transparent 52%), radial-gradient(circle at 78% 74%, rgba(232,121,249,0.56), transparent 55%)',
    },
    light: {
      backgroundColor: '#EFF2FA',
      backgroundImage:
        'radial-gradient(ellipse 70% 55% at 18% 18%, rgba(6,182,212,0.18), transparent 60%), radial-gradient(ellipse 65% 55% at 84% 80%, rgba(217,70,239,0.15), transparent 62%)',
    },
    dark: {
      backgroundColor: '#09091A',
      backgroundImage:
        'radial-gradient(ellipse 72% 58% at 18% 16%, rgba(34,211,238,0.20), transparent 62%), radial-gradient(ellipse 68% 58% at 82% 84%, rgba(232,121,249,0.20), transparent 62%)',
    },
  },
  {
    id: 'anim-fireflies',
    name: 'Warm Fireflies',
    category: 'animated',
    tagline: 'Gentle amber lanterns drifting at dusk',
    animatedEffect: 'fireflies',
    recommendedMode: 'dark',
    needsDeskLabelChip: true,
    swatchStyle: {
      backgroundColor: '#19130D',
      backgroundImage:
        'radial-gradient(circle at 30% 65%, rgba(245,158,11,0.58), transparent 42%), radial-gradient(circle at 72% 35%, rgba(251,191,36,0.44), transparent 45%)',
    },
    light: {
      backgroundColor: '#F6EDE0',
      backgroundImage:
        'radial-gradient(ellipse 70% 55% at 22% 14%, rgba(217,119,6,0.14), transparent 62%), radial-gradient(ellipse 65% 55% at 84% 86%, rgba(180,83,9,0.11), transparent 60%)',
    },
    dark: {
      backgroundColor: '#16110C',
      backgroundImage:
        'radial-gradient(ellipse 72% 56% at 20% 82%, rgba(217,119,6,0.18), transparent 64%), radial-gradient(ellipse 64% 52% at 82% 18%, rgba(245,158,11,0.13), transparent 62%)',
    },
  },
  {
    id: 'anim-sunbeams',
    name: 'Dappled Sunbeams',
    category: 'animated',
    tagline: 'Slow sunlit window shafts & warm dust motes',
    animatedEffect: 'sunbeams',
    recommendedMode: 'light',
    swatchStyle: {
      backgroundColor: '#FBF2DC',
      backgroundImage:
        'linear-gradient(128deg, rgba(251,191,36,0.45) 0%, rgba(254,243,199,0.75) 52%, rgba(249,115,22,0.24) 100%)',
    },
    light: {
      backgroundColor: '#FBF4E4',
      backgroundImage:
        'linear-gradient(135deg, rgba(253,224,71,0.16) 0%, transparent 45%, rgba(251,146,60,0.12) 100%)',
    },
    dark: {
      backgroundColor: '#1C1610',
      backgroundImage:
        'linear-gradient(135deg, rgba(245,158,11,0.16) 0%, transparent 48%, rgba(217,119,6,0.10) 100%)',
    },
  },
  {
    id: 'anim-rain',
    name: 'Window Rain',
    category: 'animated',
    tagline: 'Calm raindrops gliding softly down glass',
    animatedEffect: 'rain',
    recommendedMode: 'dark',
    needsDeskLabelChip: true,
    swatchStyle: {
      backgroundColor: '#111A28',
      backgroundImage:
        'linear-gradient(160deg, #1E2D45 0%, #101826 65%, #1A2438 100%)',
    },
    light: {
      backgroundColor: '#E8EEF5',
      backgroundImage:
        'linear-gradient(180deg, #E2EAF4 0%, #EFF3F8 60%, #E5ECF3 100%)',
    },
    dark: {
      backgroundColor: '#0E1522',
      backgroundImage:
        'radial-gradient(ellipse 68% 48% at 24% 20%, rgba(56,189,248,0.12), transparent 62%), radial-gradient(ellipse 56% 48% at 80% 82%, rgba(251,191,36,0.09), transparent 60%)',
    },
  },
  {
    id: 'anim-starfield',
    name: 'Deep Starfield',
    category: 'animated',
    tagline: 'Ultra-calm drifting night cosmos',
    animatedEffect: 'starfield',
    recommendedMode: 'dark',
    needsDeskLabelChip: true,
    swatchStyle: {
      backgroundColor: '#0B0D1A',
      backgroundImage:
        'radial-gradient(circle at 28% 36%, rgba(250,204,21,0.45) 0%, transparent 18%), radial-gradient(circle at 70% 62%, rgba(129,140,248,0.45), transparent 58%)',
    },
    light: {
      backgroundColor: '#ECEEF8',
      backgroundImage:
        'radial-gradient(ellipse 70% 55% at 20% 15%, rgba(99,102,241,0.13), transparent 62%), radial-gradient(ellipse 64% 50% at 85% 88%, rgba(234,179,8,0.10), transparent 60%)',
    },
    dark: {
      backgroundColor: '#0A0D1A',
      backgroundImage:
        'radial-gradient(ellipse 72% 54% at 24% 18%, rgba(99,102,241,0.18), transparent 64%), radial-gradient(ellipse 64% 52% at 80% 82%, rgba(234,179,8,0.09), transparent 62%)',
    },
  },
  {
    id: 'anim-waves',
    name: 'Ocean Silk',
    category: 'animated',
    tagline: 'Slow translucent tide contours',
    animatedEffect: 'waves',
    recommendedMode: 'light',
    swatchStyle: {
      backgroundColor: '#0F293A',
      backgroundImage:
        'linear-gradient(180deg, #38BDF8 0%, #0284C7 55%, #0F293A 100%)',
    },
    light: {
      backgroundColor: '#EAF4F9',
      backgroundImage:
        'linear-gradient(180deg, #E2F1F9 0%, #F1F8FC 62%, #E1EFF7 100%)',
    },
    dark: {
      backgroundColor: '#0A1924',
      backgroundImage:
        'linear-gradient(180deg, #0D2231 0%, #091620 65%, #0B1F2E 100%)',
    },
  },
  {
    id: 'anim-matrix',
    name: 'Phosphor Drift',
    category: 'animated',
    tagline: 'Calm retro CRT scan glow & subtle glyphs',
    animatedEffect: 'matrix',
    recommendedMode: 'dark',
    needsDeskLabelChip: true,
    swatchStyle: {
      backgroundColor: '#06110B',
      backgroundImage:
        'repeating-linear-gradient(to bottom, rgba(34,197,94,0.18) 0 1px, transparent 1px 4px), radial-gradient(circle at 50% 45%, rgba(34,197,94,0.30), transparent 72%)',
    },
    light: {
      backgroundColor: '#EDF3EC',
      backgroundImage:
        'repeating-linear-gradient(to bottom, rgba(21,128,61,0.055) 0 1px, transparent 1px 4px)',
    },
    dark: {
      backgroundColor: '#07110B',
      backgroundImage:
        'repeating-linear-gradient(to bottom, rgba(52,211,153,0.045) 0 1px, transparent 1px 4px), radial-gradient(ellipse 72% 55% at 50% 0%, rgba(16,185,129,0.12), transparent 68%)',
    },
  },

  // =========================================================================
  // PHOTO-STYLE SCENES (Bespoke art-directed local WebP scenes)
  // =========================================================================
  {
    id: 'scene-sunny-desk',
    name: 'Sunlit Oak Desk',
    category: 'scene',
    tagline: 'Morning window shadows on pale wood',
    sceneImage: '/themes/scenes/sunny-desk.webp',
    sceneThumb: '/themes/scenes/sunny-desk-thumb.webp',
    sceneScrimLight: 'linear-gradient(180deg, rgba(255,250,240,0.42) 0%, rgba(252,243,225,0.28) 55%, rgba(246,232,208,0.40) 100%)',
    sceneScrimDark: 'linear-gradient(180deg, rgba(22,16,11,0.68) 0%, rgba(20,15,10,0.60) 55%, rgba(16,12,8,0.74) 100%)',
    recommendedMode: 'light',
    needsDeskLabelChip: true,
    swatchStyle: { backgroundColor: '#DEC49C' },
    light: { backgroundColor: '#EFE4D0' },
    dark: { backgroundColor: '#1E1710' },
  },
  {
    id: 'scene-cozy-cabin',
    name: 'Hearthside Cabin',
    category: 'scene',
    tagline: 'Warm reading lamp & fireplace bokeh',
    sceneImage: '/themes/scenes/cozy-cabin.webp',
    sceneThumb: '/themes/scenes/cozy-cabin-thumb.webp',
    sceneScrimLight: 'linear-gradient(180deg, rgba(247,239,228,0.66) 0%, rgba(244,232,216,0.58) 55%, rgba(238,224,204,0.68) 100%)',
    sceneScrimDark: 'linear-gradient(180deg, rgba(16,11,7,0.42) 0%, rgba(18,12,8,0.34) 55%, rgba(14,9,6,0.52) 100%)',
    recommendedMode: 'dark',
    needsDeskLabelChip: true,
    swatchStyle: { backgroundColor: '#3B2314' },
    light: { backgroundColor: '#EFE4D6' },
    dark: { backgroundColor: '#17110C' },
  },
  {
    id: 'scene-botanical-sun',
    name: 'Eucalyptus Wall',
    category: 'scene',
    tagline: 'Sun-dappled limewash plaster & leaves',
    sceneImage: '/themes/scenes/botanical-sun.webp',
    sceneThumb: '/themes/scenes/botanical-sun-thumb.webp',
    sceneScrimLight: 'linear-gradient(180deg, rgba(248,247,242,0.34) 0%, rgba(244,242,234,0.22) 55%, rgba(240,238,228,0.32) 100%)',
    sceneScrimDark: 'linear-gradient(180deg, rgba(16,22,19,0.74) 0%, rgba(14,20,17,0.66) 55%, rgba(12,17,14,0.78) 100%)',
    recommendedMode: 'light',
    needsDeskLabelChip: true,
    swatchStyle: { backgroundColor: '#E5DEC9' },
    light: { backgroundColor: '#EFECE2' },
    dark: { backgroundColor: '#131A16' },
  },
  {
    id: 'scene-tokyo-rain',
    name: 'Midnight Bokeh',
    category: 'scene',
    tagline: 'Soft city rain on dark window glass',
    sceneImage: '/themes/scenes/tokyo-rain.webp',
    sceneThumb: '/themes/scenes/tokyo-rain-thumb.webp',
    sceneScrimLight: 'linear-gradient(180deg, rgba(238,242,249,0.72) 0%, rgba(235,240,248,0.64) 55%, rgba(229,235,246,0.72) 100%)',
    sceneScrimDark: 'linear-gradient(180deg, rgba(10,14,24,0.38) 0%, rgba(10,14,24,0.30) 55%, rgba(8,11,20,0.48) 100%)',
    recommendedMode: 'dark',
    needsDeskLabelChip: true,
    swatchStyle: { backgroundColor: '#131D2E' },
    light: { backgroundColor: '#E7EDF6' },
    dark: { backgroundColor: '#0D1320' },
  },
  {
    id: 'scene-misty-pines',
    name: 'Misty Pines',
    category: 'scene',
    tagline: 'Blue-hour evergreen ridges in fog',
    sceneImage: '/themes/scenes/misty-pines.webp',
    sceneThumb: '/themes/scenes/misty-pines-thumb.webp',
    sceneScrimLight: 'linear-gradient(180deg, rgba(239,245,248,0.52) 0%, rgba(235,242,245,0.36) 55%, rgba(228,236,240,0.48) 100%)',
    sceneScrimDark: 'linear-gradient(180deg, rgba(11,18,24,0.58) 0%, rgba(10,16,22,0.50) 55%, rgba(8,14,19,0.66) 100%)',
    recommendedMode: 'light',
    needsDeskLabelChip: true,
    swatchStyle: { backgroundColor: '#7C93A4' },
    light: { backgroundColor: '#E4ECEF' },
    dark: { backgroundColor: '#101820' },
  },
  {
    id: 'scene-desert-dusk',
    name: 'Desert Twilight',
    category: 'scene',
    tagline: 'Terracotta dunes under lavender sky',
    sceneImage: '/themes/scenes/desert-dusk.webp',
    sceneThumb: '/themes/scenes/desert-dusk-thumb.webp',
    sceneScrimLight: 'linear-gradient(180deg, rgba(250,242,238,0.48) 0%, rgba(248,236,229,0.34) 55%, rgba(244,228,218,0.48) 100%)',
    sceneScrimDark: 'linear-gradient(180deg, rgba(24,16,20,0.60) 0%, rgba(20,14,18,0.52) 55%, rgba(16,11,14,0.66) 100%)',
    recommendedMode: 'light',
    needsDeskLabelChip: true,
    swatchStyle: { backgroundColor: '#C99684' },
    light: { backgroundColor: '#F3E7E1' },
    dark: { backgroundColor: '#1B1417' },
  },

  // =========================================================================
  // PAPER STOCKS
  // =========================================================================
  {
    id: 'paper-cotton',
    name: 'Cotton Rag',
    category: 'paper',
    tagline: 'Soft handmade stationery grain',
    swatchStyle: {
      backgroundColor: '#FAF7F0',
      backgroundImage: `${PAPER_GRAIN_LIGHT}, radial-gradient(ellipse at 50% 0%, rgba(255,255,255,0.8), transparent 70%)`,
    },
    light: {
      backgroundColor: '#F8F4EC',
      backgroundImage: `${PAPER_GRAIN_LIGHT}, radial-gradient(ellipse 80% 50% at 50% 0%, rgba(255,255,255,0.65), transparent 70%)`,
      backgroundSize: '160px 160px, 100% 100%',
    },
    dark: {
      backgroundColor: '#1A1816',
      backgroundImage: `${PAPER_GRAIN_DARK}, radial-gradient(ellipse 80% 50% at 50% 0%, rgba(255,244,230,0.045), transparent 70%)`,
      backgroundSize: '160px 160px, 100% 100%',
    },
  },
  {
    id: 'paper-kraft',
    name: 'Kraft Field Book',
    category: 'paper',
    tagline: 'Warm recycled pressboard fiber',
    swatchStyle: {
      backgroundColor: '#E6D6BC',
      backgroundImage: `${PAPER_GRAIN_LIGHT}, radial-gradient(ellipse at 18% 12%, rgba(160,112,56,0.20), transparent 65%)`,
    },
    light: {
      backgroundColor: '#E9DCC6',
      backgroundImage: `${PAPER_GRAIN_LIGHT}, radial-gradient(ellipse 75% 55% at 15% 5%, rgba(154,104,48,0.14), transparent 65%), radial-gradient(ellipse 65% 55% at 88% 92%, rgba(120,76,30,0.12), transparent 65%)`,
      backgroundSize: '160px 160px, 100% 100%, 100% 100%',
    },
    dark: {
      backgroundColor: '#1E1813',
      backgroundImage: `${PAPER_GRAIN_DARK}, radial-gradient(ellipse 75% 55% at 15% 5%, rgba(196,144,82,0.10), transparent 65%)`,
      backgroundSize: '160px 160px, 100% 100%',
    },
  },
  {
    id: 'paper-muji-grid',
    name: 'Minimal Graph',
    category: 'paper',
    tagline: 'Ultra-fine Japanese architectural grid',
    swatchStyle: {
      backgroundColor: '#FAF9F6',
      backgroundImage:
        'linear-gradient(to right, rgba(24,24,27,0.08) 1px, transparent 1px), linear-gradient(to bottom, rgba(24,24,27,0.08) 1px, transparent 1px)',
      backgroundSize: '14px 14px',
    },
    light: {
      backgroundColor: '#FAFAF8',
      backgroundImage:
        'linear-gradient(to right, rgba(24,24,27,0.055) 1px, transparent 1px), linear-gradient(to bottom, rgba(24,24,27,0.055) 1px, transparent 1px)',
      backgroundSize: '20px 20px',
    },
    dark: {
      backgroundColor: '#141416',
      backgroundImage:
        'linear-gradient(to right, rgba(255,255,255,0.045) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.045) 1px, transparent 1px)',
      backgroundSize: '20px 20px',
    },
  },
  {
    id: 'paper-parchment',
    name: 'Archival Leaf',
    category: 'paper',
    tagline: 'Warm bookleaf edge vignette',
    swatchStyle: {
      backgroundColor: '#F2E7CF',
      backgroundImage:
        'radial-gradient(ellipse at 50% 50%, #FBF5E6 25%, #E7D6B4 100%)',
    },
    light: {
      backgroundColor: '#F3E9D4',
      backgroundImage: `${PAPER_GRAIN_LIGHT}, radial-gradient(ellipse 85% 75% at 50% 45%, rgba(255,252,242,0.58) 20%, rgba(196,162,108,0.16) 100%)`,
      backgroundSize: '160px 160px, 100% 100%',
    },
    dark: {
      backgroundColor: '#1B1712',
      backgroundImage: `${PAPER_GRAIN_DARK}, radial-gradient(ellipse 85% 75% at 50% 45%, rgba(214,178,122,0.065) 15%, rgba(8,6,4,0.35) 100%)`,
      backgroundSize: '160px 160px, 100% 100%',
    },
  },
  {
    id: 'paper-legal',
    name: 'Butter Legal Mat',
    category: 'paper',
    tagline: 'Sunny canary desk pad rules',
    swatchStyle: {
      backgroundColor: '#FBF0C4',
      backgroundImage:
        'repeating-linear-gradient(to bottom, transparent 0 11px, rgba(180,134,38,0.22) 11px 12px)',
    },
    light: {
      backgroundColor: '#F9EFC6',
      backgroundImage:
        'repeating-linear-gradient(to bottom, transparent 0 27px, rgba(164,120,30,0.14) 27px 28px)',
    },
    dark: {
      backgroundColor: '#211C12',
      backgroundImage:
        'repeating-linear-gradient(to bottom, transparent 0 27px, rgba(234,186,84,0.09) 27px 28px)',
    },
  },

  // =========================================================================
  // TEXTURES
  // =========================================================================
  {
    id: 'tex-dot-desk',
    name: 'Field Press Mat',
    category: 'texture',
    tagline: 'Original warm ambient desk & micro-dots',
    swatchStyle: {
      backgroundColor: '#F2ECE1',
      backgroundImage:
        'radial-gradient(ellipse at 18% 12%, rgba(217,85,45,0.22), transparent 60%), radial-gradient(circle, rgba(58,43,28,0.14) 1px, transparent 1px)',
      backgroundSize: '100% 100%, 10px 10px',
    },
    light: {
      backgroundColor: '#F2ECE1',
      backgroundImage:
        'radial-gradient(ellipse 68% 48% at 14% 0%, rgba(217,85,45,0.065), transparent 65%), radial-gradient(ellipse 56% 44% at 88% 92%, rgba(217,138,22,0.065), transparent 62%), radial-gradient(circle, rgba(58,43,28,0.055) 1px, transparent 1px)',
      backgroundSize: '100% 100%, 100% 100%, 22px 22px',
    },
    dark: {
      backgroundColor: '#171412',
      backgroundImage:
        'radial-gradient(ellipse 64% 48% at 16% 0%, rgba(234,104,61,0.11), transparent 64%), radial-gradient(ellipse 52% 45% at 90% 94%, rgba(217,138,22,0.075), transparent 60%), radial-gradient(circle, rgba(255,232,208,0.045) 1px, transparent 1px)',
      backgroundSize: '100% 100%, 100% 100%, 22px 22px',
    },
  },
  {
    id: 'tex-linen',
    name: 'Woven Bookcloth',
    category: 'texture',
    tagline: 'Fine hardcover crosshatch weave',
    swatchStyle: {
      backgroundColor: '#EBE4D8',
      backgroundImage: LINEN_WEAVE_LIGHT,
      backgroundSize: '12px 12px',
    },
    light: {
      backgroundColor: '#EDE7DC',
      backgroundImage: LINEN_WEAVE_LIGHT,
      backgroundSize: '12px 12px',
    },
    dark: {
      backgroundColor: '#191716',
      backgroundImage: LINEN_WEAVE_DARK,
      backgroundSize: '12px 12px',
    },
  },
  {
    id: 'tex-blueprint',
    name: 'Blueprint Grid',
    category: 'texture',
    tagline: 'Architectural studio drafting lines',
    swatchStyle: {
      backgroundColor: '#15366B',
      backgroundImage:
        'linear-gradient(to right, rgba(255,255,255,0.18) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.18) 1px, transparent 1px)',
      backgroundSize: '12px 12px',
    },
    light: {
      backgroundColor: '#E8F0FA',
      backgroundImage:
        'linear-gradient(to right, rgba(37,99,235,0.10) 1px, transparent 1px), linear-gradient(to bottom, rgba(37,99,235,0.10) 1px, transparent 1px), linear-gradient(to right, rgba(37,99,235,0.16) 1px, transparent 1px), linear-gradient(to bottom, rgba(37,99,235,0.16) 1px, transparent 1px)',
      backgroundSize: '20px 20px, 20px 20px, 100px 100px, 100px 100px',
    },
    dark: {
      backgroundColor: '#0E2242',
      backgroundImage:
        'linear-gradient(to right, rgba(147,197,253,0.08) 1px, transparent 1px), linear-gradient(to bottom, rgba(147,197,253,0.08) 1px, transparent 1px), linear-gradient(to right, rgba(147,197,253,0.14) 1px, transparent 1px), linear-gradient(to bottom, rgba(147,197,253,0.14) 1px, transparent 1px)',
      backgroundSize: '20px 20px, 20px 20px, 100px 100px, 100px 100px',
    },
  },
  {
    id: 'tex-terrazzo',
    name: 'Studio Terrazzo',
    category: 'texture',
    tagline: 'Playful speckled mineral chips',
    swatchStyle: {
      backgroundColor: '#F5EFE8',
      backgroundImage: TERRAZZO_LIGHT,
      backgroundSize: '90px 90px',
    },
    light: {
      backgroundColor: '#F5EFE9',
      backgroundImage: TERRAZZO_LIGHT,
      backgroundSize: '120px 120px',
    },
    dark: {
      backgroundColor: '#18161A',
      backgroundImage: TERRAZZO_DARK,
      backgroundSize: '120px 120px',
    },
  },
  {
    id: 'tex-crt',
    name: 'CRT Scanlines',
    category: 'texture',
    tagline: 'Static retro phosphor monitor raster',
    swatchStyle: {
      backgroundColor: '#0A160E',
      backgroundImage:
        'repeating-linear-gradient(to bottom, rgba(34,197,94,0.22) 0 1px, transparent 1px 3px)',
    },
    light: {
      backgroundColor: '#ECF2EB',
      backgroundImage:
        'repeating-linear-gradient(to bottom, rgba(22,101,52,0.06) 0 1px, transparent 1px 4px)',
    },
    dark: {
      backgroundColor: '#08120B',
      backgroundImage:
        'repeating-linear-gradient(to bottom, rgba(74,222,128,0.055) 0 1px, transparent 1px 4px)',
    },
  },

  // =========================================================================
  // GRADIENTS
  // =========================================================================
  {
    id: 'grad-citrus-sorbet',
    name: 'Citrus Sorbet',
    category: 'gradient',
    tagline: 'Sunny peach, buttercream & mint wash',
    swatchStyle: {
      backgroundColor: '#FDF3E7',
      backgroundImage:
        'linear-gradient(135deg, #FDE2C8 0%, #FFF7D6 50%, #D8F5E5 100%)',
    },
    light: {
      backgroundColor: '#FBF5EC',
      backgroundImage:
        'radial-gradient(ellipse 68% 58% at 12% 10%, rgba(251,146,60,0.22), transparent 62%), radial-gradient(ellipse 62% 54% at 88% 18%, rgba(250,204,21,0.22), transparent 62%), radial-gradient(ellipse 68% 56% at 72% 92%, rgba(52,211,153,0.18), transparent 64%)',
    },
    dark: {
      backgroundColor: '#19141C',
      backgroundImage:
        'radial-gradient(ellipse 68% 58% at 14% 10%, rgba(244,114,182,0.17), transparent 62%), radial-gradient(ellipse 62% 54% at 86% 20%, rgba(251,146,60,0.14), transparent 62%), radial-gradient(ellipse 68% 56% at 68% 92%, rgba(99,102,241,0.18), transparent 64%)',
    },
  },
  {
    id: 'grad-apricot-dawn',
    name: 'Apricot Dawn',
    category: 'gradient',
    tagline: 'Warm rose-gold morning horizon',
    swatchStyle: {
      backgroundColor: '#FCE9DB',
      backgroundImage: 'linear-gradient(135deg, #FCD5B5 0%, #F9D8E6 55%, #E7E0FB 100%)',
    },
    light: {
      backgroundColor: '#FAF1EB',
      backgroundImage:
        'radial-gradient(ellipse 75% 60% at 15% 15%, rgba(251,146,60,0.18), transparent 64%), radial-gradient(ellipse 68% 58% at 86% 80%, rgba(192,132,252,0.17), transparent 64%)',
    },
    dark: {
      backgroundColor: '#191318',
      backgroundImage:
        'radial-gradient(ellipse 75% 60% at 15% 15%, rgba(251,146,60,0.15), transparent 64%), radial-gradient(ellipse 68% 58% at 86% 80%, rgba(192,132,252,0.17), transparent 64%)',
    },
  },
  {
    id: 'grad-nordic-fjord',
    name: 'Nordic Fjord',
    category: 'gradient',
    tagline: 'Cool glacier mist & slate blue',
    swatchStyle: {
      backgroundColor: '#D8EBF4',
      backgroundImage: 'linear-gradient(145deg, #C7E4F3 0%, #E6EFF6 52%, #D4DCEB 100%)',
    },
    light: {
      backgroundColor: '#EAF1F6',
      backgroundImage:
        'radial-gradient(ellipse 72% 58% at 16% 12%, rgba(56,189,248,0.18), transparent 64%), radial-gradient(ellipse 66% 54% at 84% 88%, rgba(99,102,241,0.12), transparent 62%)',
    },
    dark: {
      backgroundColor: '#0E1722',
      backgroundImage:
        'radial-gradient(ellipse 72% 58% at 16% 12%, rgba(56,189,248,0.18), transparent 64%), radial-gradient(ellipse 66% 54% at 84% 88%, rgba(99,102,241,0.15), transparent 62%)',
    },
  },
  {
    id: 'grad-velvet-dusk',
    name: 'Velvet Dusk',
    category: 'gradient',
    tagline: 'Deep plum twilight & warm amber glow',
    swatchStyle: {
      backgroundColor: '#21152B',
      backgroundImage: 'linear-gradient(135deg, #3A1D4D 0%, #1F152B 55%, #4A281D 100%)',
    },
    light: {
      backgroundColor: '#F3EDF7',
      backgroundImage:
        'radial-gradient(ellipse 70% 56% at 16% 14%, rgba(147,51,234,0.13), transparent 64%), radial-gradient(ellipse 64% 52% at 85% 86%, rgba(234,88,12,0.12), transparent 64%)',
    },
    dark: {
      backgroundColor: '#140F1C',
      backgroundImage:
        'radial-gradient(ellipse 70% 56% at 16% 14%, rgba(168,85,247,0.22), transparent 64%), radial-gradient(ellipse 64% 52% at 85% 86%, rgba(249,115,22,0.15), transparent 64%)',
    },
  },
  {
    id: 'grad-matcha-fog',
    name: 'Matcha Fog',
    category: 'gradient',
    tagline: 'Quiet botanical sage & ivory mist',
    swatchStyle: {
      backgroundColor: '#DFEBE1',
      backgroundImage: 'linear-gradient(140deg, #CFE4D2 0%, #EFF4EC 56%, #E5E8D6 100%)',
    },
    light: {
      backgroundColor: '#ECF2EB',
      backgroundImage:
        'radial-gradient(ellipse 74% 58% at 18% 12%, rgba(34,197,94,0.14), transparent 65%), radial-gradient(ellipse 62% 52% at 86% 88%, rgba(163,230,53,0.11), transparent 62%)',
    },
    dark: {
      backgroundColor: '#101914',
      backgroundImage:
        'radial-gradient(ellipse 74% 58% at 18% 12%, rgba(52,211,153,0.14), transparent 65%), radial-gradient(ellipse 62% 52% at 86% 88%, rgba(132,204,22,0.09), transparent 62%)',
    },
  },

  // =========================================================================
  // SOLID COLORS (Clean studio tints with zero distraction)
  // =========================================================================
  {
    id: 'color-linen',
    name: 'Warm Linen',
    category: 'color',
    tagline: 'Pure calm stationery neutral',
    swatchStyle: { backgroundColor: '#F3EDE2' },
    light: { backgroundColor: '#F3EDE2' },
    dark: { backgroundColor: '#181512' },
  },
  {
    id: 'color-gallery',
    name: 'Gallery White',
    category: 'color',
    tagline: 'Crisp minimalist stone canvas',
    swatchStyle: { backgroundColor: '#F6F6F4' },
    light: { backgroundColor: '#F6F6F4' },
    dark: { backgroundColor: '#121214' },
  },
  {
    id: 'color-sage',
    name: 'Eucalyptus',
    category: 'color',
    tagline: 'Soft botanical studio green',
    swatchStyle: { backgroundColor: '#E4ECE5' },
    light: { backgroundColor: '#E6EEE7' },
    dark: { backgroundColor: '#111A15' },
  },
  {
    id: 'color-slate',
    name: 'Harbor Slate',
    category: 'color',
    tagline: 'Cool focused twilight navy',
    swatchStyle: { backgroundColor: '#1C2636' },
    light: { backgroundColor: '#E7EDF4' },
    dark: { backgroundColor: '#111824' },
  },
  {
    id: 'color-terracotta',
    name: 'Sunbaked Clay',
    category: 'color',
    tagline: 'Earthy Mediterranean plaster',
    swatchStyle: { backgroundColor: '#EFE1D6' },
    light: { backgroundColor: '#F2E5DA' },
    dark: { backgroundColor: '#1F1613' },
  },
  {
    id: 'color-obsidian',
    name: 'Matte Obsidian',
    category: 'color',
    tagline: 'Deep zero-glare carbon focus',
    swatchStyle: { backgroundColor: '#111113' },
    light: { backgroundColor: '#ECECEF' },
    dark: { backgroundColor: '#0D0D0F' },
  },
];

export const BACKGROUND_MAP: Record<string, BackgroundDefinition> = Object.fromEntries(
  BACKGROUNDS.map((b) => [b.id, b])
);

export function getBackgroundById(
  id: string | null | undefined,
  fallbackId: string
): BackgroundDefinition {
  if (id && BACKGROUND_MAP[id]) return BACKGROUND_MAP[id];
  return BACKGROUND_MAP[fallbackId] ?? BACKGROUNDS[0];
}
