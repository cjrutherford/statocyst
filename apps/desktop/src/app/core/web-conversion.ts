import type { PodcastDownloadVariant } from '@statocyst/contracts';
import { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Output, WebMOutputFormat } from 'mediabunny';

/** Offline conversion uses the browser's own encoders. Never upload an episode for conversion. */
export async function convertEpisode(file: Blob, variant: PodcastDownloadVariant, signal: AbortSignal) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const video = variant.startsWith('video-');
    const track = await input.getPrimaryVideoTrack();
    const audio = await input.getPrimaryAudioTrack();
    if ((video && !track) || (!video && !audio)) throw new Error('This format is not available for this episode.');
    const height = video && track ? Math.min(await track.getDisplayHeight(), variant === 'video-480p' ? 480 : 720) : 0;
    const target = new BufferTarget();
    const output = new Output({ format: new WebMOutputFormat(), target });
    const conversion = await Conversion.init({
      input, output, tracks: 'primary',
      video: video ? { codec: 'vp8', height, bitrate: variant === 'video-480p' ? 800000 : 1500000, forceTranscode: true } : { discard: true },
      audio: { codec: 'opus', bitrate: video ? 96000 : 64000, forceTranscode: true },
    });
    if (!conversion.isValid || (video && !conversion.utilizedTracks.includes(track!)) ||
        (audio && !conversion.utilizedTracks.includes(audio))) {
      throw new Error('Conversion is not available in this browser. Choose Original.');
    }
    const cancel = () => void conversion.cancel();
    signal.throwIfAborted();
    signal.addEventListener('abort', cancel, { once: true });
    try { await conversion.execute(); }
    finally { signal.removeEventListener('abort', cancel); }
    if (!target.buffer?.byteLength) throw new Error('Conversion failed. Choose Original.');
    return new Blob([target.buffer], { type: video ? 'video/webm' : 'audio/webm' });
  } finally { input.dispose(); }
}
