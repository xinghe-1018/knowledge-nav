import { useEffect, useState, useSyncExternalStore } from 'react';

/**
 * The one timing scale for JS-driven motion (CSS mirrors these values in index.css).
 * Controls that change under the pointer settle fast; panels get just enough time to
 * explain where they came from; exits leave before the eye waits for them.
 */
export const MOTION = { fast: 120, base: 180, slow: 240, exit: 120 } as const;

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

let reducedQuery: MediaQueryList | null = null;

function reducedMediaQuery(): MediaQueryList | null {
  if (typeof window === 'undefined') return null;
  reducedQuery ??= window.matchMedia(REDUCED_MOTION);
  return reducedQuery;
}

function subscribeReduced(callback: () => void): () => void {
  const query = reducedMediaQuery();
  if (query === null) return () => {};
  query.addEventListener('change', callback);
  return () => query.removeEventListener('change', callback);
}

function getReduced(): boolean {
  return reducedMediaQuery()?.matches ?? false;
}

/** Live, synchronous read — a mid-session OS setting change takes effect immediately. */
export function prefersReducedMotion(): boolean {
  return getReduced();
}

/** React binding for the same media query, usable by count-ups and presence timers. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReduced, getReduced, () => false);
}

/**
 * Keeps a dismissible surface mounted for its exit animation.
 * Re-opening during the exit cancels the timer, so the same instance turns around
 * instead of flashing out and remounting. Reduced motion unmounts synchronously.
 */
export function usePresence(open: boolean, exitMs: number = MOTION.exit): { mounted: boolean; closing: boolean } {
  const reduced = useReducedMotion();
  const [rendered, setRendered] = useState(open);

  useEffect(() => {
    if (open) {
      setRendered(true);
      return;
    }
    if (reduced) {
      setRendered(false);
      return;
    }
    if (!rendered) return;
    const timer = window.setTimeout(() => setRendered(false), exitMs);
    return () => window.clearTimeout(timer);
  }, [open, rendered, reduced, exitMs]);

  // 减少动态效果时不保留退出帧：下一次渲染直接卸载，不靠 0ms 定时器。
  return reduced
    ? { mounted: open, closing: false }
    : { mounted: open || rendered, closing: !open && rendered };
}

/** Smooth scrolling is a user-requested motion; never override reduced-motion or programmatic restores. */
export function scrollBehavior(): ScrollBehavior {
  return prefersReducedMotion() ? 'auto' : 'smooth';
}
