import type { StatocystBridge } from '@statocyst/contracts';
import { WEB_BUILD } from '../../environments/environment';
import { CapacitorBridge } from './capacitor-bridge';
import { WebBridge } from './web-bridge';

declare global {
  interface Window {
    statocyst?: StatocystBridge;
    Capacitor?: {
      Plugins?: Record<string, unknown>;
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
    };
  }
}

export function bridge(): StatocystBridge {
  if (window.statocyst) return window.statocyst;
  if (window.Capacitor?.isNativePlatform?.()) {
    // Lazily create the Capacitor bridge.
    const cap = new CapacitorBridge();
    window.statocyst = cap as unknown as StatocystBridge;
    return window.statocyst;
  }
  if (WEB_BUILD) {
    // Static browser build: Jellyfin over HTTPS from the browser, <audio> playback.
    const web = new WebBridge();
    window.statocyst = web as unknown as StatocystBridge;
    return window.statocyst;
  }
  throw new Error(
    'The Statocyst desktop bridge is unavailable. Run the renderer inside the Electron shell.',
  );
}

export function bridgeAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    (WEB_BUILD || !!window.statocyst || !!window.Capacitor?.isNativePlatform?.())
  );
}

/** True when running inside the Capacitor mobile app (Android or iOS, as opposed to Electron). */
export function isNativePlatform(): boolean {
  return typeof window !== 'undefined' && !!window.Capacitor?.isNativePlatform?.();
}

/** Returns `'ios'` or `'android'` when running inside Capacitor, or `null` on desktop. */
export function nativePlatform(): 'android' | 'ios' | null {
  if (!isNativePlatform()) return null;
  const raw = window.Capacitor?.getPlatform?.();
  return raw === 'ios' ? 'ios' : 'android';
}

/**
 * True in the static browser build (the web player). Use it to hide features a browser cannot
 * provide; prefer checking for an absent bridge member (`relay`, `podcast`) where one exists.
 */
export function isWebPlatform(): boolean {
  return WEB_BUILD;
}
