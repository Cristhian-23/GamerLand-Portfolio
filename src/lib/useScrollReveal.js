import { useEffect } from 'react';

// Progressive enhancement: only content below the screen waits for a reveal.
export function useScrollReveal(rootRef) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof window.IntersectionObserver !== 'function' || typeof window.matchMedia !== 'function') return;

    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const seen = new WeakSet();
    const pending = new Set();
    const reveal = (element) => {
      element.dataset.revealState = 'shown';
      pending.delete(element);
      observer.unobserve(element);
    };
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => { if (entry.isIntersecting) reveal(entry.target); });
    }, { rootMargin: '0px 0px -32px 0px', threshold: 0 });

    const register = () => {
      root.querySelectorAll('[data-scroll-reveal]').forEach((element) => {
        if (seen.has(element)) return;
        seen.add(element);
        if (motion.matches || element.contains(document.activeElement) || element.getBoundingClientRect().top < window.innerHeight) {
          reveal(element);
        } else {
          element.dataset.revealState = 'waiting';
          pending.add(element);
          observer.observe(element);
        }
      });
    };
    register();

    // Catalog filters and client navigation can add new cards after loading.
    const mutations = new MutationObserver(() => {
      pending.forEach((element) => {
        if (!root.contains(element)) { observer.unobserve(element); pending.delete(element); }
      });
      register();
    });
    mutations.observe(root, { childList: true, subtree: true });

    // Keyboard navigation and automatic heading focus must never wait for motion.
    const onFocus = (event) => {
      pending.forEach((element) => {
        if (element.contains(event.target) || event.target.contains(element)) reveal(element);
      });
    };
    const onMotionChange = () => { if (motion.matches) pending.forEach(reveal); };
    root.addEventListener('focusin', onFocus);
    if (motion.addEventListener) motion.addEventListener('change', onMotionChange);
    else motion.addListener?.(onMotionChange);

    return () => {
      observer.disconnect();
      mutations.disconnect();
      root.removeEventListener('focusin', onFocus);
      if (motion.removeEventListener) motion.removeEventListener('change', onMotionChange);
      else motion.removeListener?.(onMotionChange);
      root.querySelectorAll('[data-scroll-reveal]').forEach((element) => { delete element.dataset.revealState; });
    };
  }, [rootRef]);
}
