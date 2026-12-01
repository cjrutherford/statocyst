import { pathToFileURL } from 'node:url';

/**
 * True when `target` is the renderer: same origin as the dev server URL, or
 * exactly the packaged index.html for file:// loads.
 */
export function isAppNavigation(
  target: string,
  rendererUrl: string | undefined,
  indexPath: string,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(target);
  } catch {
    return false;
  }
  if (rendererUrl) {
    try {
      const renderer = new URL(rendererUrl);
      return parsed.origin !== 'null' && parsed.origin === renderer.origin;
    } catch {
      return false;
    }
  }
  if (parsed.protocol !== 'file:') return false;
  return parsed.pathname === pathToFileURL(indexPath).pathname;
}
