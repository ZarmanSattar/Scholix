import { useEffect, useState, useSyncExternalStore } from "react";

const QUERY = "(prefers-reduced-motion: reduce)";

function subscribe(onChange: () => void) {
  const media = window.matchMedia(QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

const getSnapshot = () => window.matchMedia(QUERY).matches;
// The server cannot know, so it renders the moving version. The client
// switches to the still one straight after hydration.
const getServerSnapshot = () => false;

/** True when the visitor has asked for reduced motion. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/**
 * A counter that steps from 0 to period - 1 every `ms` milliseconds and
 * wraps round, driving the landing page's looping demos. It stays at 0
 * while `running` is false, and its timer is cleared on unmount.
 */
export function useTick(ms: number, period: number, running: boolean): number {
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      setCount((value) => (value + 1) % period);
    }, ms);
    return () => window.clearInterval(id);
  }, [ms, period, running]);

  return count;
}
