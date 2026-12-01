import { describe, expect, it } from 'vitest';
import { decodeFeed } from './podcast-fetcher';

describe('decodeFeed', () => {
  const latin1 = Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><t>caf\xe9</t>', 'latin1');

  it('uses the XML declaration encoding', () => {
    expect(decodeFeed(latin1, 'application/rss+xml')).toContain('café');
  });

  it('prefers the Content-Type charset', () => {
    const body = Buffer.from('<rss>caf\xe9</rss>', 'latin1');
    expect(decodeFeed(body, 'text/xml; charset=windows-1252')).toContain('café');
  });

  it('falls back to utf-8', () => {
    expect(decodeFeed(Buffer.from('<t>café</t>'), 'text/xml; charset=bogus')).toContain('café');
  });
});
