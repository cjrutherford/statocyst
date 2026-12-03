import { describe, expect, it } from 'vitest';
import { isPublicShareHost, parseDeepLink } from './deep-link';

describe('isPublicShareHost', () => {
  it('accepts public-looking DNS names', () => {
    for (const h of ['jelly.example.com', 'a.b.example.org', 'Jelly.Example.COM', 'xn--bcher-kva.example', 'jelly.example.com.']) {
      expect(isPublicShareHost(h), h).toBe(true);
    }
  });
  it('rejects IP literals, localhost, single labels, ports and private suffixes', () => {
    for (const h of ['127.0.0.1', '192.168.1.5', '1.2.3.4.5', '10.0.0', '[::1]', '::1', 'localhost', 'foo.localhost', 'jellyfin',
      'nas.local', 'nas.lan', 'nas.home.arpa', 'nas.internal', 'nas.localdomain', 'jelly.example.com:8920', '', '-a.example.com',
      'a..example.com', 'a_b.example.com', 'a b.example.com', `${'a'.repeat(64)}.example.com`]) {
      expect(isPublicShareHost(h), h).toBe(false);
    }
    expect(isPublicShareHost(undefined)).toBe(false);
    expect(isPublicShareHost(42)).toBe(false);
  });
});

describe('direct share deep link', () => {
  it('parses the direct host form with the Jellyfin host', () => {
    expect(parseDeepLink('statocyst://track/0123456789abcdef0123456789abcdef?host=jelly.example.com'))
      .toEqual({ kind: 'track', itemId: '0123456789abcdef0123456789abcdef', host: 'jelly.example.com' });
  });
  it('rejects a host carrying a port', () => {
    expect(parseDeepLink('statocyst://track/0123456789abcdef0123456789abcdef?host=jelly.example.com:8920')).toBeNull();
  });
});
