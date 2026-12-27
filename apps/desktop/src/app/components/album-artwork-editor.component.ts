import { AfterViewInit, Component, ElementRef, inject, input, OnDestroy, output, signal, viewChild } from '@angular/core';
import { albumKey, type AlbumCover, type Track } from '@statocyst/contracts';
import { AlbumArtworkStore } from '../core/album-artwork.store';
import { coverUrl, downloadCover, onlineAllowed, prepareCover, searchApple, searchReleases, type ArtworkResult } from '../core/album-search';
import { ArtworkComponent } from './artwork.component';

@Component({
  standalone: true,
  selector: 'sc-album-artwork-editor',
  imports: [ArtworkComponent],
  template: `
    <dialog #dialog aria-labelledby="edit-art-title" (cancel)="$event.preventDefault(); cancel()">
      <header>
        <sc-artwork [src]="current()" size="md" />
        <div>
          <h2 id="edit-art-title">Edit artwork</h2>
          <strong>{{ track().album }}</strong> · {{ track().albumArtist || track().artist }}
          <p>{{ track().sourceLabel }} · {{ count() }} tracks ·
            {{ saved()?.provider === 'local' ? 'Local image' : saved()?.provider === 'apple' ? 'Apple' : saved() ? 'Cover Art Archive' : current() ? 'Automatic' : 'No cover' }}</p>
        </div>
      </header>
      @if (store.automatic.status(track()); as status) {
        <p role="status">{{ status }}</p>
      }
      <section>
        <label class="btn">Choose local image
          <input type="file" accept="image/png,image/jpeg,image/webp" (change)="chooseFile($event)" [disabled]="busy()" />
        </label>
        @if (saved()) {
          <button class="btn btn--quiet" [disabled]="busy()" (click)="save(true)">Restore automatic artwork</button>
        }
      </section>
      @if (online()) {
        <form (submit)="$event.preventDefault(); search(artist.value, album.value, year.value)">
          <label>Artist<input #artist required [value]="track().albumArtist || track().artist" /></label>
          <label>Album<input #album required [value]="track().album" /></label>
          <label>Year<input #year pattern="[0-9]{4}" inputmode="numeric" [value]="track().year || ''" /></label>
          <button class="btn" [disabled]="busy()">Search</button>
          <button type="button" class="btn btn--quiet" [disabled]="busy()"
            (click)="artist.form?.reportValidity() && search(artist.value, album.value, year.value, true)">Search Apple</button>
        </form>
        <p>Search uses MusicBrainz and Cover Art Archive. Search Apple sends the artist and album to Apple and filters by year here.</p>
      } @else {
        <p>Online search is unavailable. Check the online artwork preference in Settings.</p>
      }
      @if (busy()) { <p role="status">{{ busy() }}</p> }
      @if (error()) { <p role="alert">{{ error() }}</p> }
      @if (store.unavailable()) { <p role="alert">Device artwork storage is unavailable.</p> }
      @if (preview()) {
        <figure>
          <button class="preview" type="button" [class.zoom]="zoom()" [attr.aria-pressed]="zoom()"
            aria-label="Toggle full size" (click)="zoom.set(!zoom())">
            <img [src]="preview()" alt="Selected cover" />
          </button>
          <figcaption>{{ choice?.width }} × {{ choice?.height }} · {{ zoom() ? 'Tap to shrink' : 'Tap to enlarge' }}</figcaption>
        </figure>
      }
      <div class="matches">
        @for (release of results(); track release.id) {
          <button [disabled]="busy()" [attr.aria-pressed]="choice?.releaseId === release.id" (click)="select(release)">
            <img #thumb loading="lazy" [src]="release.appleImage || coverUrl(release.id, 250)" alt="" referrerpolicy="no-referrer"
              (error)="thumb.hidden = true" />
            @if (thumb.hidden) { <span class="missing">No preview · Try download</span> }
            <strong>{{ release.title }}</strong>
            <span>{{ release['artist-credit']?.[0]?.name }} · {{ release.date }} {{ release.country }}</span>
            <span>{{ release.disambiguation }} {{ release['track-count'] ? release['track-count'] + ' tracks' : '' }}</span>
          </button>
        }
      </div>
      <footer>
        <button class="btn btn--quiet" [disabled]="saving" (click)="cancel()">Cancel</button>
        <button class="btn" [disabled]="busy() || !choice || store.unavailable()" (click)="save(false)">Apply to album</button>
      </footer>
    </dialog>
  `,
  styles: [`
    dialog { color:var(--text, #eee); background:var(--surface-1, #18222e); border:1px solid var(--line);
      border-radius:16px; width:min(680px,94vw); max-height:88dvh; padding:20px; margin:auto; overflow:auto; }
    dialog::backdrop { background:#000a; }
    header,section,footer,form { display:flex; flex-wrap:wrap; gap:12px; align-items:center; }
    header div { flex:1; min-width:0; overflow-wrap:anywhere; }
    h2,p,figure { margin:4px 0 10px; }
    p, figcaption { font-size:.86rem; }
    section,form { margin:16px 0 8px; }
    form { align-items:end; }
    form label { flex:1 1 145px; font-size:.85rem; }
    form label:last-of-type { flex:0 1 76px; }
    input { display:block; width:100%; margin-top:4px; }
    input[type=file] { position:absolute; width:1px; height:1px; opacity:0; }
    label.btn:focus-within { outline:2px solid currentColor; }
    figure { text-align:center; }
    .preview { display:block; margin:auto; padding:0; max-width:100%; border:0; background:none; cursor:zoom-in; }
    .preview.zoom { overflow:auto; max-height:62dvh; cursor:zoom-out; }
    .preview.zoom img { max-height:none; max-width:none; }
    .missing { display:grid; place-items:center; aspect-ratio:1; width:100%; background:var(--surface-3); }
    figure img { max-height:32dvh; max-width:100%; }
    .matches { display:grid; grid-template-columns:repeat(auto-fit,minmax(125px,1fr)); gap:10px; }
    .matches button { display:flex; flex-direction:column; gap:4px; color:inherit; background:transparent;
      border:1px solid var(--line); border-radius:8px; padding:8px; text-align:left; overflow-wrap:anywhere; }
    .matches button[aria-pressed=true] { outline:2px solid var(--accent); }
    .matches img { width:100%; aspect-ratio:1; object-fit:contain; }
    footer { position:sticky; bottom:-20px; background:inherit; justify-content:flex-end; padding:14px 0; }
  `],
})
export class AlbumArtworkEditorComponent implements AfterViewInit, OnDestroy {
  readonly track = input.required<Track>();
  readonly count = input.required<number>();
  readonly current = input.required<string | null>();
  readonly dismissed = output<void>();
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  readonly store = inject(AlbumArtworkStore);
  readonly online = signal(false);
  readonly busy = signal('');
  readonly error = signal('');
  readonly results = signal<ArtworkResult[]>([]);
  readonly zoom = signal(false);
  readonly preview = signal('');
  readonly coverUrl = coverUrl;
  private readonly controller = new AbortController();
  choice?: AlbumCover & { image: Blob };
  saving = false;

  saved() { return this.store.get(this.track()); }

  ngAfterViewInit() {
    this.dialog().nativeElement.showModal();
    void onlineAllowed().then(enabled => this.online.set(enabled)).catch(() => this.online.set(false));
  }

  ngOnDestroy() {
    this.controller.abort();
    this.clearPreview();
  }

  cancel() { if (!this.saving) this.dismissed.emit(); }

  private clearPreview() {
    if (this.preview()) URL.revokeObjectURL(this.preview());
    this.zoom.set(false);
    this.preview.set('');
    this.choice = undefined;
  }

  private async run(label: string, action: () => Promise<void>) {
    if (this.busy()) return;
    this.error.set('');
    this.busy.set(label);
    try {
      await action();
    } catch (error) {
      this.error.set(error instanceof Error && !(error instanceof DOMException)
        ? error.message : 'Could not load or save artwork. Check the image and device storage, then retry.');
    } finally {
      this.busy.set('');
    }
  }

  search(artist: string, album: string, year: string, apple = false) {
    return this.run('Searching releases…', async () => {
      this.clearPreview();
      this.results.set([]);
      const rows = apple
        ? await searchApple(artist, album, year, this.controller.signal)
        : (await searchReleases(artist, album, year, this.controller.signal)).map(row => ({ ...row, appleImage: undefined }));
      this.results.set(rows);
      if (!rows.length) this.error.set('No releases found. Try removing the year or editing the title.');
    });
  }

  chooseFile(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) void this.run('Reading image…', () => this.prepare(file));
  }

  select(release: ArtworkResult) {
    return this.run('Downloading cover…', async () => {
      this.clearPreview();
      await this.prepare(await downloadCover(release.id, this.controller.signal, release.appleImage), release.id);
    });
  }

  private async prepare(image: Blob, releaseId?: string) {
    this.clearPreview();
    const data = await prepareCover(image);
    if (this.controller.signal.aborted) return;
    this.choice = { ...data, key: albumKey(this.track()), updatedAt: Date.now(), releaseId,
      provider: releaseId?.startsWith('apple:') ? 'apple' : releaseId ? 'cover-art-archive' : 'local' };
    this.preview.set(URL.createObjectURL(image));
    this.dialog().nativeElement.scrollTop = 0;
  }

  save(reset: boolean) {
    return this.run('Saving artwork…', async () => {
      this.saving = true;
      try {
        await this.store.save(albumKey(this.track()), reset ? null : this.choice!);
        this.dismissed.emit();
      } finally {
        this.saving = false;
      }
    });
  }
}
