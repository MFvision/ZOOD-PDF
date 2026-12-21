/**
 * A position the desktop host tells a page about, in the page's own pixels:
 * the one place the interface takes such a position in.
 *
 * The host sends a position in CSS pixels, and with it the `scale` it
 * divided real pixels by to make it (`src-tauri/src/geometry.rs`,
 * `PagePoint`): the window's scale on Windows, nothing (0) on a Mac, where
 * the system gives the page's own units. The page is where the position is
 * used (`elementFromPoint`, the ring's drawing), and its own
 * `devicePixelRatio` is what its pixels really are. So when the two differ
 * (a window made beside one screen and shown on another of a different
 * scale, a zoomed page), the position is made again with the page's ratio.
 *
 * The pointer drawn away from the real one came back once because a drop
 * window took positions its own way (`docs/testing/regressions.md`, entry
 * 1): every listener of a host position goes through `pagePoint`, and
 * `hostPoint.test.ts` fails one that does not.
 */
export interface HostPoint {
  x: number;
  y: number;
  /** What the host divided real pixels by; 0 or absent when it divided nothing. */
  scale?: number | null;
}

export interface PagePoint {
  x: number;
  y: number;
}

const sound = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

/** The page's own ratio of real pixels to CSS pixels, when it has a sound one. */
export function pageRatio(): number | null {
  const ratio = (globalThis as { devicePixelRatio?: number }).devicePixelRatio;
  return sound(ratio) ? ratio : null;
}

/**
 * A host position in this page's CSS pixels. `ratio` is the page's
 * `devicePixelRatio` (its own, unless a test gives one).
 */
export function pagePoint(at: HostPoint, ratio: number | null = pageRatio()): PagePoint {
  // No position (the host's "nowhere" is -1, -1) stays what it is.
  if (at.x < 0 || at.y < 0) return { x: at.x, y: at.y };
  if (!sound(at.scale) || !sound(ratio) || Math.abs(at.scale - ratio) < 0.001) return { x: at.x, y: at.y };
  const by = at.scale / ratio;
  return { x: at.x * by, y: at.y * by };
}

/** A host position sent as a list (`drop://pointer`: x, y, scale), in this page's CSS pixels. */
export function pagePointOf(at: readonly [number, number, (number | null)?], ratio: number | null = pageRatio()): PagePoint {
  return pagePoint({ x: at[0], y: at[1], scale: at[2] }, ratio);
}
