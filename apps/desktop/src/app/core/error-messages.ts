/** Human sentences for the machine error codes the host returns. */
const MESSAGES: Record<string, string> = {
  INVALID_ARGUMENT: 'That request was not valid. Please try again.',
  TRACK_NOT_FOUND: 'That track is no longer in your library.',
  ENTRY_NOT_FOUND: 'That item is no longer in the queue.',
  NO_CURRENT_TRACK: 'Nothing is playing yet. Pick a track to start.',
  UNSUPPORTED_MEDIA: 'This file type cannot be played on this device.',
  MEDIA_UNAVAILABLE: 'This track could not be played. The file may be missing or the server unreachable.',
  ENGINE_UNAVAILABLE: 'The audio player is not responding. Please try again in a moment.',
  DATABASE_ERROR: 'Statocyst could not read or save your library data.',
  IMPORT_FAILED: 'Some files could not be imported.',
  UNAUTHORIZED: 'You are not signed in to that server. Check the connection in Settings.',
  INSUFFICIENT_SPACE: 'There is not enough free space on this device.',
  INTERNAL_ERROR: 'Something went wrong on our side. Please try again.',
};

/** Error codes whose failure is plausibly transient, so a Retry action makes sense. */
const RETRYABLE = new Set(['MEDIA_UNAVAILABLE', 'ENGINE_UNAVAILABLE', 'INTERNAL_ERROR', 'DATABASE_ERROR']);

const CODE_LIKE = /^[A-Z][A-Z0-9_]{2,}$/;

export function isCodeLike(text: string): boolean {
  return CODE_LIKE.test(text.trim());
}

export function isRetryableCode(code: string): boolean {
  return RETRYABLE.has(code);
}

/** A readable sentence for a code; falls back to the host message, never to a bare code. */
export function describeError(code: string, message?: string): string {
  const known = MESSAGES[code];
  if (known) return known;
  if (message && !isCodeLike(message)) return message;
  return 'Something went wrong. Please try again.';
}

/** Turns a thrown value into a short sentence without leaking "Error: CODE" style strings. */
export function describeThrown(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const text = raw.replace(/^(\w*Error):\s*/, '').trim();
  if (!text || isCodeLike(text)) return MESSAGES[text] ?? fallback;
  return text;
}
