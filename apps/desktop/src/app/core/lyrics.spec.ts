import { describe, expect, it } from 'vitest';
import { activeLyricIndex } from './lyrics';

const lines = [
  { timeMs: 1000, text: 'a' },
  { timeMs: 2000, text: 'b' },
  { timeMs: 5000, text: 'c' },
];

describe('activeLyricIndex', () => {
  it('is -1 before the first line', () => {
    expect(activeLyricIndex(lines, 0)).toBe(-1);
    expect(activeLyricIndex([], 100)).toBe(-1);
  });
  it('picks the last line at or before the position', () => {
    expect(activeLyricIndex(lines, 1000)).toBe(0);
    expect(activeLyricIndex(lines, 4999)).toBe(1);
    expect(activeLyricIndex(lines, 99999)).toBe(2);
  });
});
