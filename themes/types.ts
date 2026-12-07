export type ColorMode = 'light' | 'dark';

export type SurfaceStyle = 'tactile' | 'glass' | 'minimal' | 'terminal' | 'editorial';

export type BackgroundCategory =
  | 'color'
  | 'gradient'
  | 'texture'
  | 'paper'
  | 'scene'
  | 'animated';

export type AnimatedEffectId =
  | 'aurora'
  | 'fireflies'
  | 'rain'
  | 'starfield'
  | 'waves'
  | 'sunbeams'
  | 'matrix'
  | 'neon-mesh';

export type FontCategory = 'serif' | 'sans' | 'mono' | 'hand' | 'display';

export interface FontDefinition {
  id: string;
  name: string;
  category: FontCategory;
  family: string;
  googleSpec?: string; // e.g. 'Newsreader:ital,opsz,wght@0,6..72,400..700;1,6..72,400..600'
  preloaded?: boolean;
  suitableForTitle: boolean;
  suitableForBody: boolean;
  sample: string;
  displayTracking?: string;
  bodyLineHeight?: string;
  variationSettings?: string;
}

export interface BackgroundLayerStyle {
  backgroundColor: string;
  backgroundImage?: string;
  backgroundSize?: string;
  backgroundPosition?: string;
  backgroundRepeat?: string;
}

export interface BackgroundDefinition {
  id: string;
  name: string;
  category: BackgroundCategory;
  tagline: string;
  swatchStyle: BackgroundLayerStyle;
  light: BackgroundLayerStyle;
  dark: BackgroundLayerStyle;
  sceneImage?: string;
  sceneThumb?: string;
  sceneScrimLight?: string;
  sceneScrimDark?: string;
  animatedEffect?: AnimatedEffectId;
  recommendedMode?: ColorMode;
  /** Subtle chip backdrop on section labels when over photo or vivid scenes */
  needsDeskLabelChip?: boolean;
}

export interface ThemePalette {
  deskBg: string;
  railTop: string;
  railBot: string;
  headerBg: string;
  cardBg: string;
  cardHoverBg: string;
  editorSheetBg: string;
  sheetBg: string;
  dockBg: string;
  wellBg: string;
  ink: string;
  inkMuted: string;
  border: string;
  borderStrong: string;
  rim: string;
  accent: string;
  accentHover: string;
  accentLip: string;
  accentGlow: string;
  btnPrimaryTop: string;
  btnPrimaryMid: string;
  btnPrimaryBot: string;
  btnPrimaryLip: string;
  btnPrimaryFg: string;
  btnSecTop: string;
  btnSecBot: string;
  btnSecFg: string;
  kbdTop: string;
  kbdBot: string;
  kbdFg: string;
  proseLink: string;
  proseLinkHover: string;
  proseCodeBg: string;
  proseCodeFg: string;
  prosePreBg: string;
  prosePreFg: string;
  tableHeadBg: string;
  paperLine: string;
  logoGradTop: string;
  logoGradMid: string;
  logoGradBot: string;
  logoLip: string;
  logoFg: string;
  metaThemeColor: string;
}

export interface LookPreset {
  id: string;
  name: string;
  tagline: string;
  surface: SurfaceStyle;
  defaultMode: ColorMode;
  titleFontId: string;
  bodyFontId: string;
  backgroundId: string;
  cardRadius: string;
  buttonRadius: string;
  light: ThemePalette;
  dark: ThemePalette;
}

export interface AccentSwatch {
  id: string;
  name: string;
  lightHex: string;
  darkHex: string;
}

export interface ThemeConfig {
  version: 1;
  lookId: string;
  mode: ColorMode;
  titleFontId: string | null;
  bodyFontId: string | null;
  backgroundId: string | null;
  accentId: string | null;
  surfaceOverride: SurfaceStyle | null;
  animationsEnabled: boolean;
  updatedAt: string;
}

export interface ResolvedTheme {
  config: ThemeConfig;
  look: LookPreset;
  mode: ColorMode;
  surface: SurfaceStyle;
  palette: ThemePalette;
  lightPalette: ThemePalette;
  darkPalette: ThemePalette;
  titleFont: FontDefinition;
  bodyFont: FontDefinition;
  background: BackgroundDefinition;
  accentSwatch: AccentSwatch | null;
  isCustomized: boolean;
}
