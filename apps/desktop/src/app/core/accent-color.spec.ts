import { describe, expect, it } from 'vitest';
import { contrastRatio, deriveAccent, dominantHsl } from './accent-color';

const rgb = (hex: string): [number, number, number] => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

describe('artwork accent', () => {
  it('keeps text contrast at or above 4.5:1 in both themes for any hue', () => {
    for (let hue = 0; hue < 360; hue += 15) {
      for (const l of [0.15, 0.5, 0.85]) {
        const accent = deriveAccent(hue, 0.9, l);
        expect(contrastRatio(rgb(accent.dark), rgb('#0c1a33'))).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(rgb(accent.light), rgb('#dfe9f5'))).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('chooses a play-icon colour with 4.5:1 contrast on the accent fill', () => {
    for (let hue = 0; hue < 360; hue += 15) {
      for (const l of [0.15, 0.5, 0.85]) {
        const accent = deriveAccent(hue, 0.9, l);
        expect(contrastRatio(rgb(accent.onDark), rgb(accent.dark))).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(rgb(accent.onLight), rgb(accent.light))).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('picks the vibrant hue and ignores greyscale art', () => {
    const red = [200, 30, 30, 255];
    const grey = [120, 120, 120, 255];
    const mixed = [...Array(20).fill(red), ...Array(200).fill(grey)].flat();
    const hsl = dominantHsl(mixed);
    expect(hsl && (hsl.h < 10 || hsl.h > 350)).toBe(true);
    expect(dominantHsl(Array(100).fill(grey).flat())).toBeNull();
  });
});
