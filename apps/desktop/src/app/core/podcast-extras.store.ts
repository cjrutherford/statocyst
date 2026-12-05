import { Injectable, signal } from '@angular/core';
import type { PodcastChapter, PodcastTranscript } from '@statocyst/contracts';
import { bridge } from './bridge';

export type ExtrasStatus = 'idle' | 'loading' | 'ready' | 'error';

/**
 * Chapters and transcript for the playing podcast episode, loaded through the
 * host (which owns fetching, validation and caching). `load` is idempotent per
 * track and ignores stale responses after the track changes.
 */
@Injectable({ providedIn: 'root' })
export class PodcastExtrasStore {
  readonly chapters = signal<PodcastChapter[]>([]);
  readonly chaptersStatus = signal<ExtrasStatus>('idle');
  readonly transcript = signal<PodcastTranscript | null>(null);
  readonly transcriptStatus = signal<ExtrasStatus>('idle');
  readonly transcriptError = signal<string | null>(null);

  private loadedFor: string | null = null;

  /** Whether the host can supply chapters/transcripts at all. */
  get supported(): boolean {
    const api = bridge().podcast;
    return !!api?.getChapters && !!api.getTranscript;
  }

  load(trackId: string | null): void {
    if (trackId === this.loadedFor) return;
    this.loadedFor = trackId;
    this.chapters.set([]);
    this.transcript.set(null);
    this.transcriptError.set(null);
    const api = bridge().podcast;
    if (!trackId || !api?.getChapters || !api.getTranscript) {
      this.chaptersStatus.set('idle');
      this.transcriptStatus.set('idle');
      return;
    }
    this.chaptersStatus.set('loading');
    this.transcriptStatus.set('loading');
    void api
      .getChapters(trackId)
      .then((result) => {
        if (this.loadedFor !== trackId) return;
        this.chapters.set(result.ok ? result.value : []);
        this.chaptersStatus.set(result.ok ? 'ready' : 'error');
      })
      .catch(() => {
        if (this.loadedFor === trackId) this.chaptersStatus.set('error');
      });
    void api
      .getTranscript(trackId)
      .then((result) => {
        if (this.loadedFor !== trackId) return;
        this.transcript.set(result.ok ? result.value : null);
        this.transcriptError.set(result.ok ? null : result.error.message);
        this.transcriptStatus.set(result.ok ? 'ready' : 'error');
      })
      .catch(() => {
        if (this.loadedFor === trackId) this.transcriptStatus.set('error');
      });
  }
}
