import { useEffect, useRef } from 'react';

// Run only for an intentional navigation, after the new heading is in the DOM.
export function useNavigationFocus(targetRef, navigationKey, { enabled = true, selector = '', skipInitial = false } = {}) {
  const handledKey = useRef(skipInitial ? navigationKey : null);

  useEffect(() => {
    if (!enabled || handledKey.current === navigationKey) return;

    const frame = window.requestAnimationFrame(() => {
      const target = selector ? targetRef.current?.querySelector(selector) : targetRef.current;
      if (!target?.isConnected) return;

      handledKey.current = navigationKey;
      target.focus({ preventScroll: true });
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      target.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start', inline: 'nearest' });
    });

    return () => window.cancelAnimationFrame(frame);
  }, [enabled, navigationKey, selector, targetRef]);
}
