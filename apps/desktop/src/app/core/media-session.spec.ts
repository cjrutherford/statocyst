import { afterEach, expect, it, vi } from 'vitest';
import type { PlaybackBridge, PlaybackEvent, PlaybackSnapshot } from '@statocyst/contracts';
import { installMediaSession } from './media-session';

afterEach(() => vi.unstubAllGlobals());

it('routes system controls and bounded seeks to the active podcast and clears old metadata', () => {
  vi.stubGlobal('MediaMetadata', class { constructor(data: MediaMetadataInit) { Object.assign(this, data); } });
  const actions = new Map<string, MediaSessionActionHandler>();
  const session = { setActionHandler: actions.set.bind(actions), setPositionState: vi.fn() } as unknown as MediaSession;
  let emit!: (event: PlaybackEvent) => void;
  const command = vi.fn().mockResolvedValue({});
  const api = { command, onEvent: (listener: typeof emit) => { emit = listener; }, getSnapshot: async () => ({}) } as unknown as PlaybackBridge;
  installMediaSession(api, session);
  const snapshot = { active: true, context: 'podcast', state: 'playing', rate: 1.5, positionMs: 45000, durationMs: 60000,
    track: { id: 'pod', title: 'Episode', artworkUrl: 'https://host/image?api_key=secret' } } as PlaybackSnapshot;
  emit({ type: 'stateChanged', snapshot });
  emit({ type: 'stateChanged', snapshot: { ...snapshot, active: false, context: 'music' } });
  expect(session.metadata).toMatchObject({ title: 'Episode', artwork: [] });
  expect(session.playbackState).toBe('playing');
  actions.get('seekforward')!({ action: 'seekforward' });
  expect(command).toHaveBeenCalledWith({ type: 'seek', positionMs: 60000 }, 'podcast');
  actions.get('nexttrack')!({ action: 'nexttrack' });
  expect(command).toHaveBeenCalledWith({ type: 'skipNext' }, 'podcast');
  emit({ type: 'stateChanged', snapshot: { ...snapshot, track: null } });
  expect(session.metadata).toBeNull();
});
