// Observe one direct Jellyfin play per tab. Keep credentials in memory only.
// Forward the original stream immediately, and cache only complete audio files.
const plays = new Map();
self.addEventListener('message', event => {
  if (event.data?.type !== 'cache-play' || !event.source?.id || !event.ports[0]) return;
  const id = event.source.id;
  const play = { url: event.data.url, port: event.ports[0], limit: event.data.limit };
  plays.set(id, play);
  setTimeout(() => { if (plays.get(id) === play) plays.delete(id); }, 30000);
});
self.addEventListener('fetch', event => {
  const play = plays.get(event.clientId);
  const req = event.request;
  if (!play || req.url !== play.url || req.destination !== 'audio' ||
      ![null, 'bytes=0-'].includes(req.headers.get('range'))) return;
  plays.delete(event.clientId);
  event.stopImmediatePropagation();
  const response = fetch(req.url, {
    credentials: 'omit', referrerPolicy: 'no-referrer',
    headers: req.headers.has('range') ? { Range: 'bytes=0-' } : {},
  }).catch(() => fetch(req));
  event.waitUntil(response.then(async result => {
    const size = Number(result.headers.get('content-length'));
    if (!size || size > play.limit || !result.headers.get('content-type')?.startsWith('audio/')) return;
    if (result.status !== 200 && !(result.status === 206 &&
        result.headers.get('content-range') === 'bytes 0-' + (size - 1) + '/' + size)) return;
    const file = await result.clone().blob();
    if (file.size === size) play.port.postMessage(file);
  }).catch(() => {}));
  event.respondWith(response);
});
importScripts('./ngsw-worker.js');
