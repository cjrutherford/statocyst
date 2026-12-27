import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { AlbumArtworkStore } from '../core/album-artwork.store';
import type { Track } from '@statocyst/contracts';

export type ArtworkSize = 'sm' | 'md' | 'lg' | 'hero';

@Component({
  selector: 'sc-artwork',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="art" [class]="'art--' + size()">
      @if (url() && !failed()) {
        <img
          class="art__image"
          [src]="url()"
          [alt]="alt()"
          loading="lazy"
          decoding="async"
          (error)="imageFailed()"
        />
      } @else {
        <div class="art__fallback" aria-hidden="true">
          <img src="branding/statocyst-symbol.png" alt="" />
        </div>
      }
      @if (track()?.missing) {
        <span class="art__missing">Missing</span>
      }
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
      }
      .art {
        position: relative;
        aspect-ratio: 1;
        width: 100%;
        overflow: hidden;
        border-radius: calc(var(--radius) * 0.8);
        background: #10242c;
        border: 1px solid var(--line);
        box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
      }
      .art--sm {
        width: 44px;
        border-radius: 10px;
      }
      .art--md {
        width: 62px;
        border-radius: 12px;
      }
      .art--lg {
        width: 92px;
        border-radius: 14px;
      }
      .art--hero {
        width: 100%;
        border-radius: 16px;
      }
      .art__image {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }
      .art__fallback {
        position: absolute;
        inset: 0;
        display: grid;
        place-items: center;
      }
      .art__fallback img {
        width: 62%;
        height: 62%;
        object-fit: contain;
        opacity: 0.82;
      }
      .art__missing {
        position: absolute;
        inset: auto 6px 6px 6px;
        padding: 2px 6px;
        border-radius: 999px;
        background: rgba(255, 107, 138, 0.16);
        border: 1px solid rgba(255, 107, 138, 0.42);
        color: #ff9eb2;
        font-size: 0.6rem;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        text-align: center;
      }
      .art--sm .art__missing {
        display: none;
      }
      :host-context([data-density='compact']) .art--sm {
        width: 36px;
        border-radius: 8px;
      }
    `,
  ],
})
export class ArtworkComponent {
  readonly track = input<Track | null>(null);
  readonly src = input<string | null>(null);
  readonly altText = input<string | null>(null);
  readonly size = input<ArtworkSize>('md');

  protected readonly failed = signal(false);
  private readonly covers = inject(AlbumArtworkStore);
  protected readonly url = computed(() => {
    const track = this.track();
    return this.src() ?? (track ? this.covers.resolve(track).artworkUrl : null);
  });
  protected readonly alt = computed(() => {
    const custom = this.altText();
    if (custom) return custom;
    const track = this.track();
    return track ? `${track.title} by ${track.artist}` : 'Artwork';
  });

  protected imageFailed() {
    this.failed.set(true);
    this.covers.automatic.failedSource(this.url());
  }

  constructor() {
    effect(() => {
      this.url();
      untracked(() => this.failed.set(false));
    });
  }
}
