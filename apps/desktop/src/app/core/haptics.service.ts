import { inject, Injectable, Injector } from '@angular/core';
import { isNativePlatform } from './bridge';
import { SettingsStore } from './settings.store';

type HapticKind = 'light' | 'medium' | 'selection';

/**
 * Tactile feedback when available. Does nothing when the user turned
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
    if (!isNativePlatform()) {
      if (typeof navigator !== 'undefined' && navigator.vibrate && this.injector.get(SettingsStore).settings().hapticFeedback !== false) {
        navigator.vibrate(kind === 'medium' ? 24 : kind === 'light' ? 12 : 6);
      }
      return;
    }
    if (this.injector.get(SettingsStore).settings().hapticFeedback === false) return;
    void import('@capacitor/haptics')
      .then(({ Haptics, ImpactStyle }) => {
        if (kind === 'selection') return Haptics.selectionChanged();
        return Haptics.impact({ style: kind === 'light' ? ImpactStyle.Light : ImpactStyle.Medium });
      })
      .catch(() => undefined);
  }
}
