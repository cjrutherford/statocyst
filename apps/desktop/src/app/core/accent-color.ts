/** Reference surfaces the accent is used on as text; the harder end of each theme's range. */
const DARK_REF = '#0c1a33';
const LIGHT_REF = '#dfe9f5';
const MIN_CONTRAST = 4.5;

export interface AccentColors {
  /** Accent safe for text/graphics on the dark theme. */
  dark: string;
  /** Accent safe for text/graphics on the light theme. */
  light: string;
  /** Soft glow (translucent dark-theme accent). */
  glow: string;
  /** Icon colour with at least 4.5:1 contrast on the dark-theme accent fill. */
  onDark: string;
  /** Icon colour with at least 4.5:1 contrast on the light-theme accent fill. */
  onLight: string;
}

const INK = '#03121f';
const WHITE = '#ffffff';

/** Whichever of near-black or white reads better on `fill` (always >= 4.5:1). */
function onColor(fill: [number, number, number]): string {
  return contrastRatio(fill, hexToRgb(INK)) >= contrastRatio(fill, hexToRgb(WHITE)) ? INK : WHITE;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

function luminance([r, g, b]: [number, number, number]): number {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function contrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const hex = ([r, g, b]: [number, number, number]) =>
  `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;

/** Moves lightness away from the surface until the contrast requirement is met. */
function fit(h: number, s: number, l: number, ref: string, towardLight: boolean): [number, number, number] {
  const bg = hexToRgb(ref);
  let lightness = towardLight ? Math.max(l, 0.6) : Math.min(l, 0.4);
  let rgb = hslToRgb(h, s, lightness);
  for (let i = 0; i < 50 && contrastRatio(rgb, bg) < MIN_CONTRAST; i++) {
    lightness += towardLight ? 0.02 : -0.02;
    rgb = hslToRgb(h, s, Math.min(1, Math.max(0, lightness)));
  }
  return rgb;
}

/** Builds theme-safe accents from a hue/saturation/lightness (h in degrees, s/l in 0..1). */
export function deriveAccent(h: number, s: number, l: number): AccentColors {
  const sat = Math.min(0.85, Math.max(0.45, s));
  const dark = fit(h, sat, l, DARK_REF, true);
  const light = fit(h, sat, l, LIGHT_REF, false);
  return {
    dark: hex(dark),
    light: hex(light),
    glow: `rgba(${dark[0]}, ${dark[1]}, ${dark[2]}, 0.38)`,
    onDark: onColor(dark),
    onLight: onColor(light),
  };
}

/** The most vibrant hue in RGBA pixel data, weighted by saturation and mid lightness. */
export function dominantHsl(data: ArrayLike<number>): { h: number; s: number; l: number } | null {
  const BUCKETS = 12;
  const weight = new Array<number>(BUCKETS).fill(0);
  const sumS = new Array<number>(BUCKETS).fill(0);
  const sumL = new Array<number>(BUCKETS).fill(0);
  const sumX = new Array<number>(BUCKETS).fill(0);
  const sumY = new Array<number>(BUCKETS).fill(0);
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const r = data[i] / 255;
    const g = data[i + 1] / 255;
    const b = data[i + 2] / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const d = max - min;
    if (d < 0.08 || l < 0.12 || l > 0.9) continue;
    const s = d / (1 - Math.abs(2 * l - 1));
    let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
    const w = s * (1 - Math.abs(2 * l - 1));
    const bucket = Math.floor(h / (360 / BUCKETS)) % BUCKETS;
    weight[bucket] += w;
    sumS[bucket] += s * w;
    sumL[bucket] += l * w;
    sumX[bucket] += Math.cos((h * Math.PI) / 180) * w;
    sumY[bucket] += Math.sin((h * Math.PI) / 180) * w;
  }
  let best = -1;
  for (let i = 0; i < BUCKETS; i++) if (best < 0 || weight[i] > weight[best]) best = i;
  if (best < 0 || weight[best] < 0.5) return null;
  const hue = ((Math.atan2(sumY[best], sumX[best]) * 180) / Math.PI + 360) % 360;
  return { h: hue, s: sumS[best] / weight[best], l: sumL[best] / weight[best] };
}

function loadImage(url: string, cors: boolean): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    if (cors) image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('artwork load failed'));
    image.src = url;
  });
}

/** Samples once; resolves null for tainted canvases, load failures and near-greyscale art. */
export async function sampleAccent(url: string): Promise<AccentColors | null> {
  for (const cors of [true, false]) {
    try {
      const image = await loadImage(url, cors);
      const canvas = document.createElement('canvas');
      canvas.width = 32;
      canvas.height = 32;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) return null;
      context.drawImage(image, 0, 0, 32, 32);
      const hsl = dominantHsl(context.getImageData(0, 0, 32, 32).data);
      return hsl ? deriveAccent(hsl.h, hsl.s, hsl.l) : null;
    } catch {
      // CORS-blocked load or tainted canvas: retry without CORS once, then give up silently.
    }
  }
  return null;
}

