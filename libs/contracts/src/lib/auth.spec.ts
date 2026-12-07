import { describe, expect, it } from 'vitest';
import { parseAuthCallback, parseAuthCallbackQuery, validateAuthCallback } from './auth';

describe('auth callback', () => {
  it('parses statocyst://auth/callback', () => {
    expect(parseAuthCallback('statocyst://auth/callback?code=abc&state=xyz')).toEqual({ kind: 'auth-callback', state: 'xyz', code: 'abc' });
  });
  it('parses an error response', () => {
    expect(parseAuthCallback('statocyst://auth/callback?error=access_denied&state=xyz')).toMatchObject({ state: 'xyz', error: 'access_denied' });
  });
  it('rejects other hosts, paths, schemes and a missing state', () => {
    for (const url of ['statocyst://track/1?host=a.b', 'statocyst://auth/other?code=a&state=b', 'https://auth/callback?code=a&state=b', 'statocyst://auth/callback?code=a', 'garbage']) {
      expect(parseAuthCallback(url)).toBeNull();
    }
  });
  it('parses the web query string', () => {
    expect(parseAuthCallbackQuery('?code=c&state=s')).toMatchObject({ code: 'c', state: 's' });
    expect(parseAuthCallbackQuery('?code=c')).toBeNull();
  });
  it('validates a link object', () => {
    expect(validateAuthCallback({ kind: 'auth-callback', state: 's', code: 'c' })).not.toBeNull();
    expect(validateAuthCallback({ kind: 'auth-callback', code: 'c' })).toBeNull();
    expect(validateAuthCallback(null)).toBeNull();
  });
});
