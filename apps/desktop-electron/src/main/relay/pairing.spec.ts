import { describe, expect, it } from 'vitest';
import { RelayError } from './errors';
import { normalizePairingCode, normalizeRelayHost, sidFor } from './pairing';

describe('pairing code', () => {
  it('normalises case, separators and look-alike characters', () => {
    expect(normalizePairingCode('k7qd-m2x9pw')).toEqual({ lookup: 'K7QD', secret: 'M2X9PW' });
    expect(normalizePairingCode('K7QD M2X9PW')).toEqual({ lookup: 'K7QD', secret: 'M2X9PW' });
    expect(normalizePairingCode('OILO-OILOIL')).toEqual({ lookup: '0110', secret: '011011' });
  });

  it.each(['', 'K7QD', 'K7QD-M2X9PWX', 'K7QD-M2X9PU', 'K7QD-M2X9P!'])('rejects %j', (value) => {
    expect(() => normalizePairingCode(value)).toThrow(RelayError);
  });

  it('derives a 16 byte sid from the lookup', () => {
    expect(sidFor('K7QD')).toHaveLength(16);
    expect(sidFor('K7QD').equals(sidFor('K7QE'))).toBe(false);
  });
});

describe('relay host', () => {
  it('accepts hostnames, with or without scheme', () => {
    expect(normalizeRelayHost('ABCDE12345.tunnel.example.net')).toBe('abcde12345.tunnel.example.net');
    expect(normalizeRelayHost('https://abcde12345.tunnel.localtest/')).toBe('abcde12345.tunnel.localtest');
  });

  it.each(['', 'localhost', '10.0.0.1', 'a.b:443', 'a.b/path', 'http://a.b', 'a_b.example.com'])('rejects %j', (value) => {
    expect(() => normalizeRelayHost(value)).toThrow(RelayError);
  });
});
