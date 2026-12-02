import { inject, Injectable, Injector } from '@angular/core';
import { isNativePlatform } from './bridge';
import { SettingsStore } from './settings.store';

type HapticKind = 'light' | 'medium' | 'selection';

/**
 * Native-only tactile feedback. Does nothing on desktop or the web, when the user turned
 * "Haptic feedback" off, or when the plugin is unavailable.
 */
@Injectable({ providedIn: 'root' })
export class HapticsService {
  private readonly injector = inject(Injector);

  /** Light impact: play/pause. */
  light(): void {
    this.fire('light');
  }

  /** Medium impact: favorite toggle. */
  medium(): void {
    this.fire('medium');
  }

  /** Selection tick: choosing an option, such as a sleep-timer duration. */
  selection(): void {
    this.fire('selection');
  }

  private fire(kind: HapticKind): void {
    // Checked first so desktop never touches settings or loads the plugin.
    if (!isNativePlatform()) return;
    if (this.injector.get(SettingsStore).settings().hapticFeedback === false) return;
    void import('@capacitor/haptics')
      .then(({ Haptics, ImpactStyle }) => {
        if (kind === 'selection') return Haptics.selectionChanged();
        return Haptics.impact({ style: kind === 'light' ? ImpactStyle.Light : ImpactStyle.Medium });
      })
      .catch(() => undefined);
  }
}
