import type { PlaybackBridge, PlaybackCommand, PlaybackSnapshot } from '@statocyst/contracts';

/** Forward system controls to the active queue so OS and in-app transport never diverge. */
export function installMediaSession(playback: PlaybackBridge, session: MediaSession) {
  let current: PlaybackSnapshot | undefined;
  let position = 0;
  let duration = 0;
  const send = (command: PlaybackCommand) => {
    if (current?.track) void playback.command(command, current.context).catch(() => undefined);
  };
  const seek = (ms: number) => send({ type: 'seek', positionMs: Math.max(0, Math.min(duration || Infinity, ms)) });
  const handlers: Partial<Record<MediaSessionAction, MediaSessionActionHandler>> = {
    play: () => send({ type: 'play' }),
    pause: () => send({ type: 'pause' }),
    stop: () => send({ type: 'pause' }),
    nexttrack: () => send({ type: 'skipNext' }),
    previoustrack: () => send({ type: 'skipPrevious' }),
    seekto: event => { if (event.seekTime != null) seek(event.seekTime * 1000); },
    seekforward: event => seek(position + (event.seekOffset ?? 30) * 1000),
    seekbackward: event => seek(position - (event.seekOffset ?? 15) * 1000),
  };
  for (const [action, handler] of Object.entries(handlers)) {
    try { session.setActionHandler(action as MediaSessionAction, handler); }
    catch { /* Supported actions vary by OS. */ }
  }
  function progress(ms: number, length: number) {
    duration = length;
    position = ms;
    try {
      if (!current?.track || !(duration > 0)) session.setPositionState();
      else session.setPositionState({ duration: duration / 1000, playbackRate: current.rate || 1,
        position: Math.max(0, Math.min(ms, duration)) / 1000 });
    } catch { /* Some browsers expose transport without position controls. */ }
  }
  function state(snapshot: PlaybackSnapshot) {
    if (!snapshot.active) return;
    const prior = current?.track;
    current = snapshot;
    const track = snapshot.track;
    session.playbackState = !track ? 'none' : snapshot.state === 'playing' ? 'playing' : 'paused';
    if (!track) session.metadata = null;
    else if (!prior || prior.id !== track.id || prior.artworkUrl !== track.artworkUrl) {
      const src = track.artworkUrl;
      // Keep signed stream URLs and credentials out of OS metadata.
      const artwork = src && /^(blob:|data:image\/|https:\/\/[^@?#]+$)/i.test(src) ? [{ src }] : [];
      try { session.metadata = new MediaMetadata({ title: track.title, artist: track.artist, album: track.album, artwork }); }
      catch { session.metadata = null; }
    }
    progress(snapshot.positionMs, snapshot.durationMs);
  }
  const off = playback.onEvent(event => {
    if (event.type === 'stateChanged') state(event.snapshot);
    if (event.type === 'positionChanged') progress(event.positionMs, event.durationMs);
  });
  void playback.getSnapshot().then(snapshot => { if (!current) state(snapshot); }).catch(() => undefined);
  return off;
}
