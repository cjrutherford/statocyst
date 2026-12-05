/** Single source of truth for keyboard shortcuts: Settings and the `?` overlay both render this. */
export interface ShortcutEntry {
  readonly keys: readonly string[];
  /** Text between keys: omitted for a chord shown as separate caps, "/" for alternatives. */
  readonly separator?: string;
  readonly label: string;
}

export const SHORTCUTS: readonly ShortcutEntry[] = [
  { keys: ['Space'], label: 'Play or pause' },
  { keys: ['→', '←'], label: 'Seek five seconds' },
  { keys: ['N', 'P'], separator: '/', label: 'Next / previous track' },
  { keys: ['M'], label: 'Mute' },
  { keys: ['S'], label: 'Toggle shuffle' },
  { keys: ['R'], label: 'Cycle repeat mode' },
  { keys: ['/'], label: 'Focus library search' },
  { keys: ['?'], label: 'Show keyboard shortcuts' },
];
