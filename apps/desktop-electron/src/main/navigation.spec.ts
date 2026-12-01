import { describe, expect, it } from 'vitest';
import { isAppNavigation } from './navigation';

describe('isAppNavigation', () => {
  it('compares dev renderer origins rather than string prefixes', () => {
    const renderer = 'http://localhost:4200';
    expect(isAppNavigation('http://localhost:4200/#/library', renderer, '/app/index.html')).toBe(true);
    expect(isAppNavigation('http://localhost:4200.evil.com/', renderer, '/app/index.html')).toBe(false);
    expect(isAppNavigation('https://localhost:4200/', renderer, '/app/index.html')).toBe(false);
  });

  it('only allows the exact packaged index for file URLs', () => {
    expect(isAppNavigation('file:///app/index.html#/x', undefined, '/app/index.html')).toBe(true);
    expect(isAppNavigation('file:///etc/passwd', undefined, '/app/index.html')).toBe(false);
    expect(isAppNavigation('https://example.com', undefined, '/app/index.html')).toBe(false);
  });
});
