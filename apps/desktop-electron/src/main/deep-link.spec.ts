import { describe, expect, it, vi } from 'vitest';
import { DeepLinkInbox, deepLinkFromArgv } from './deep-link';

const ID = '0123456789abcdef0123456789abcdef';
const URL_OK = `statocyst://track/${ID}?host=abc.tunnel.example`;

describe('deepLinkFromArgv', () => {
  it('finds the link among other arguments', () => {
    expect(deepLinkFromArgv(['/usr/bin/statocyst', '--flag', URL_OK])).toEqual({ kind: 'track', itemId: ID, host: 'abc.tunnel.example' });
  });
  it('ignores argv without a valid link', () => {
    expect(deepLinkFromArgv(['statocyst'])).toBeNull();
    expect(deepLinkFromArgv(['statocyst', 'statocyst://track/nope?host=a.b'])).toBeNull();
    expect(deepLinkFromArgv(['statocyst', `https://x/${ID}`])).toBeNull();
  });
});

describe('DeepLinkInbox', () => {
  it('holds a link until the renderer is ready, then delivers it once', () => {
    const send = vi.fn(() => true);
    const inbox = new DeepLinkInbox(send);
    expect(inbox.accept(URL_OK)).not.toBeNull();
    expect(send).not.toHaveBeenCalled();
    inbox.markReady();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ kind: 'track', itemId: ID, host: 'abc.tunnel.example' });
    inbox.markReady();
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('delivers immediately once ready, and keeps a link the window could not take', () => {
    const send = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    const inbox = new DeepLinkInbox(send);
    inbox.markReady();
    inbox.accept(URL_OK);
    expect(send).toHaveBeenCalledTimes(1);
    inbox.markReady();
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('never forwards a malformed link and logs it', () => {
    const send = vi.fn(() => true);
    const log = vi.fn();
    const inbox = new DeepLinkInbox(send, log);
    inbox.markReady();
    expect(inbox.accept('statocyst://track/zz?host=a.b')).toBeNull();
    expect(inbox.accept(null)).toBeNull();
    expect(send).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
  });
  it('waits again after the window closes', () => {
    const send = vi.fn(() => true);
    const inbox = new DeepLinkInbox(send);
    inbox.markReady();
    inbox.markNotReady();
    inbox.accept(URL_OK);
    expect(send).not.toHaveBeenCalled();
  });
});
