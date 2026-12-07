import { describe, expect, it } from 'vitest';
import { relayHostsOf } from './bridge';

const single = { paired: true, relayHost: 'A.Tunnel.Example.org', deviceId: 'd', deviceName: 'n', pluginSpkiSha256: 'ab', pairedAt: 'p', certNotAfter: 'c' };

describe('relayHostsOf', () => {
  it('prefers the reported hosts list', () => {
    const hosts = [{ relayHost: 'a.example', deviceId: 'd', deviceName: null, pluginSpkiSha256: null, pairedAt: null, certNotAfter: null }];
    expect(relayHostsOf({ ...single, hosts })).toBe(hosts);
  });
  it('derives one lowercased host from a single-identity status', () => {
    expect(relayHostsOf(single)).toEqual([
      { relayHost: 'a.tunnel.example.org', deviceId: 'd', deviceName: 'n', pluginSpkiSha256: 'ab', pairedAt: 'p', certNotAfter: 'c' },
    ]);
  });
  it('is empty when unpaired', () => {
    expect(relayHostsOf({ ...single, paired: false, relayHost: null })).toEqual([]);
  });
});
