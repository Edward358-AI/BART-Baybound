/**
 * Platform-neutral Tidebound design tokens (docs/DESIGN.md §3–§8, §11.5).
 * Shared across web CSS/SVG/MapLibre and future mobile UI.
 */

export type ThemeMode = "dark" | "light" | "system";
export type ResolvedTheme = "dark" | "light";

export const BRAND_COLORS = {
  ground: "#090B0E",
  blue: "#0099CC",
  yellow: "#FFFF33",
} as const;

/**
 * Raw BART GTFS line colors (sufficient contrast >= 5.2:1 on dark `--bg`).
 */
export const DARK_LINE_COLORS = {
  yellow: "#FFFF33",
  orange: "#FF9933",
  red: "#FF0000",
  green: "#00A870",
  blue: "#0099CC",
  grey: "#B0BEC7",
} as const;

/**
 * Print-calibrated, red-green colorblind-safe line colors for light surfaces (`--bg: #FFFFFF`):
 * every line achieves >= 3:1 contrast on white without gray casing borders, and Yellow vs
 * Green separate on both luminance (3.02 vs 5.72) and the Blue-Yellow opponent axis.
 */
export const LIGHT_LINE_COLORS = {
  yellow: "#BA8E00",
  orange: "#D95D00",
  red: "#C91818",
  green: "#007554",
  blue: "#0082B3",
  grey: "#6E7D8B",
} as const;

export type BartLineId = keyof typeof DARK_LINE_COLORS;

export function getLineColor(lineId: string, gtfsColor: string, theme: ResolvedTheme): string {
  const key = lineId.toLowerCase();
  const palette: Record<string, string> = theme === "light" ? LIGHT_LINE_COLORS : DARK_LINE_COLORS;
  return palette[key] ?? gtfsColor;
}

export function getLineCssColor(lineId: string, gtfsColor: string): string {
  const key = lineId.toLowerCase();
  return key in LIGHT_LINE_COLORS ? `var(--line-${key}, ${gtfsColor})` : gtfsColor;
}

export interface ThemeTokens {
  bg: string;
  surface1: string;
  surface2: string;
  surface3: string;
  border: string;
  borderStrong: string;
  borderControl: string;
  text1: string;
  text2: string;
  text3: string;
  inverseBg: string;
  inverseText: string;
  inverseHover: string;
  lineCasing: string | null;
  scrim: string;
  /** Home hero glow (DESIGN.md §11.1): the Bay after dark. Never a line or signal color. */
  heroGlow: string;
  signalAttention: string;
  signalCritical: string;
}

export const DARK_TOKENS: ThemeTokens = {
  bg: "#000000",
  surface1: "#090B0E",
  surface2: "#111318",
  surface3: "#1A1D23",
  border: "#1F232A",
  borderStrong: "#2E333B",
  borderControl: "#5C616B",
  text1: "#EDEDED",
  text2: "#A0A4AC",
  text3: "#7A7F88",
  inverseBg: "#EDEDED",
  inverseText: "#000000",
  inverseHover: "#FFFFFF",
  lineCasing: null,
  scrim: "rgba(0, 0, 0, 0.72)",
  heroGlow: "#0F2B70",
  signalAttention: "#B4A1FF",
  signalCritical: "#FF6BB5",
};

export const LIGHT_TOKENS: ThemeTokens = {
  bg: "#FFFFFF",
  surface1: "#F6F6F7",
  surface2: "#FFFFFF",
  surface3: "#ECEDEF",
  border: "#E6E7EA",
  borderStrong: "#D2D4D8",
  borderControl: "#8A8F98",
  text1: "#111214",
  text2: "#50545C",
  text3: "#686D76",
  inverseBg: "#111214",
  inverseText: "#FFFFFF",
  inverseHover: "#000000",
  lineCasing: null,
  scrim: "rgba(0, 0, 0, 0.40)",
  heroGlow: "#D9E3F7",
  signalAttention: "#6E56CF",
  signalCritical: "#C2185B",
};

export interface BasemapPalette {
  land: string;
  water: string;
  minorRoads: string;
  majorRoads: string;
  highways: string;
  labels: string;
}

export const BASEMAP_DARK: BasemapPalette = {
  land: "#000000",
  water: "#0B1016",
  minorRoads: "#15181D",
  majorRoads: "#22262D",
  highways: "#2E333B",
  labels: DARK_TOKENS.text3,
};

export const BASEMAP_LIGHT: BasemapPalette = {
  land: "#FFFFFF",
  water: "#E9EDF1",
  minorRoads: "#EEEFF1",
  majorRoads: "#DFE1E5",
  highways: "#CDD0D5",
  labels: LIGHT_TOKENS.text3,
};

export function getThemeTokens(theme: ResolvedTheme): ThemeTokens {
  return theme === "light" ? LIGHT_TOKENS : DARK_TOKENS;
}

export function getBasemapPalette(theme: ResolvedTheme): BasemapPalette {
  return theme === "light" ? BASEMAP_LIGHT : BASEMAP_DARK;
}

export const SPACE = {
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  5: 24,
  6: 32,
  7: 48,
  8: 64,
  9: 96,
  10: 128,
} as const;

export const RADII = {
  control: 6,
  card: 12,
  panel: 20,
  pill: 9999,
} as const;

export const BREAKPOINTS = {
  sm: 640,
  md: 768,
  lg: 1024,
  xl: 1280,
} as const;

export const Z_INDEX = {
  nav: 40,
  popover: 50,
  modal: 60,
  toast: 70,
} as const;

export const MOTION = {
  easeOut: [0.16, 1, 0.3, 1] as const,
  easeInOut: [0.65, 0, 0.35, 1] as const,
  dur1Ms: 120,
  dur2Ms: 240,
  dur3Ms: 600,
  durDrawMs: 1200,
  staggerMs: 60,
  maxStaggerItems: 8,
} as const;

export const TYPE_SCALE = {
  display: {
    size: 72,
    lineHeight: 78,
    mobileSize: 48,
    mobileLineHeight: 54,
    weight: 400,
    tracking: "-0.045em",
  },
  title: {
    size: 36,
    lineHeight: 40,
    mobileSize: 30,
    mobileLineHeight: 34,
    weight: 400,
    tracking: "-0.03em",
  },
  heading: { size: 24, lineHeight: 30, weight: 500, tracking: "-0.02em" },
  subheading: { size: 18, lineHeight: 26, weight: 500, tracking: "-0.01em" },
  body: { size: 16, lineHeight: 24, weight: 400, tracking: "0em" },
  small: { size: 14, lineHeight: 20, weight: 400, tracking: "0em" },
  micro: { size: 12, lineHeight: 16, weight: 500, tracking: "0.01em" },
  numericXl: { size: 48, lineHeight: 48, weight: 500, tracking: "-0.02em" },
  numericL: { size: 24, lineHeight: 24, weight: 500, tracking: "-0.01em" },
} as const;
