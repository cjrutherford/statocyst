import type { Settings, ThemePreference, DensityPreference, QualityPreference, DownloadProfile } from '@statocyst/contracts';
import type { StatocystDatabase } from '@statocyst/persistence';
import type { Logger } from './logger';

const SETTINGS_KEY = 'settings';

export const DEFAULT_CACHE_BUDGET_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  density: 'comfortable',
  volume: 0.85,
  muted: false,
  cacheBudgetBytes: DEFAULT_CACHE_BUDGET_BYTES,
  quality: 'lossless',
  listeningHistory: false,
  downloadWifiOnly: true,
  downloadQuotaBytes: 0,
  downloadQuality: 'original',
  podcastAllowLocalNetwork: false,
  podcastRefreshOnLaunch: true,
  hapticFeedback: true,
};

const THEMES: readonly ThemePreference[] = ['system', 'dark', 'light'];
const DENSITIES: readonly DensityPreference[] = ['comfortable', 'compact'];
const QUALITIES: readonly QualityPreference[] = ['lossless', 'auto'];
const DOWNLOAD_PROFILES: readonly DownloadProfile[] = ['original', 'balanced', 'saver'];

function isUnit(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isBudget(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 32 * 1024 * 1024 &&
    value <= 1024 * 1024 * 1024 * 1024
  );
}

export class SettingsService {
  private settings: Settings = { ...DEFAULT_SETTINGS };

  constructor(
    private readonly database: StatocystDatabase,
    private readonly logger: Logger,
  ) {}

  async init(): Promise<void> {
    const raw = await this.database.getAppState(SETTINGS_KEY);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as Partial<Settings>;
      this.settings = this.validate(parsed);
    } catch (error) {
      this.logger.warn('settings.corrupt', { error });
      this.settings = { ...DEFAULT_SETTINGS };
    }
  }

  get(): Settings {
    return { ...this.settings };
  }

  async update(patch: Partial<Settings>): Promise<Settings> {
    const next = this.validate({ ...this.settings, ...patch });
    this.settings = next;
    await this.database.setAppState(SETTINGS_KEY, JSON.stringify(next));
    return this.get();
  }

  private validate(input: Partial<Settings>): Settings {
    return {
      theme: THEMES.includes(input.theme as ThemePreference)
        ? (input.theme as ThemePreference)
        : DEFAULT_SETTINGS.theme,
      density: DENSITIES.includes(input.density as DensityPreference)
        ? (input.density as DensityPreference)
        : DEFAULT_SETTINGS.density,
      volume: isUnit(input.volume) ? input.volume : DEFAULT_SETTINGS.volume,
      muted: typeof input.muted === 'boolean' ? input.muted : DEFAULT_SETTINGS.muted,
      cacheBudgetBytes: isBudget(input.cacheBudgetBytes)
        ? input.cacheBudgetBytes
        : DEFAULT_SETTINGS.cacheBudgetBytes,
      quality: QUALITIES.includes(input.quality as QualityPreference)
        ? (input.quality as QualityPreference)
        : DEFAULT_SETTINGS.quality,
      listeningHistory:
        typeof input.listeningHistory === 'boolean'
          ? input.listeningHistory
          : DEFAULT_SETTINGS.listeningHistory,
      downloadWifiOnly:
        typeof input.downloadWifiOnly === 'boolean'
          ? input.downloadWifiOnly
          : DEFAULT_SETTINGS.downloadWifiOnly,
      downloadQuotaBytes:
        typeof input.downloadQuotaBytes === 'number' &&
        Number.isFinite(input.downloadQuotaBytes) &&
        input.downloadQuotaBytes >= 0
          ? input.downloadQuotaBytes
          : DEFAULT_SETTINGS.downloadQuotaBytes,
      downloadQuality: DOWNLOAD_PROFILES.includes(input.downloadQuality as DownloadProfile)
        ? (input.downloadQuality as DownloadProfile)
        : DEFAULT_SETTINGS.downloadQuality,
      podcastAllowLocalNetwork:
        typeof input.podcastAllowLocalNetwork === 'boolean'
          ? input.podcastAllowLocalNetwork
          : DEFAULT_SETTINGS.podcastAllowLocalNetwork,
      podcastRefreshOnLaunch:
        typeof input.podcastRefreshOnLaunch === 'boolean'
          ? input.podcastRefreshOnLaunch
          : DEFAULT_SETTINGS.podcastRefreshOnLaunch,
      hapticFeedback:
        typeof input.hapticFeedback === 'boolean'
          ? input.hapticFeedback
          : DEFAULT_SETTINGS.hapticFeedback,
    };
  }
}
