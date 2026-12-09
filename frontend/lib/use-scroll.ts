import { useSyncExternalStore } from "react";

export type ScrollState = {
  /** Pixels scrolled from the top of the page. */
  y: number;
  /** How far down the page is scrolled, from 0 to 1. */
  progress: number;
  /** True after scrolling down past 160px, until any scroll up. */
  hidden: boolean;
};

const TOP: ScrollState = { y: 0, progress: 0, hidden: false };

/*
 * One window scroll listener is shared by every component that uses the
 * hook. It reads the position at most once per animation frame and only
 * tells the components when something changed. The server snapshot is
 * always the top of the page, so the first client render matches it.
 */
let current = TOP;
let lastY = 0;
let frame = 0;
const listeners = new Set<() => void>();

function read() {
  frame = 0;
  const y = Math.max(0, window.scrollY);
  const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
  const progress = Math.min(1, y / max);

  let hidden = current.hidden;
  if (y > lastY && y > 160) hidden = true;
  if (y < lastY || y < 80) hidden = false;
  lastY = y;

  if (y === current.y && progress === current.progress && hidden === current.hidden) {
    return;
  }
  current = { y, progress, hidden };
  listeners.forEach((listener) => listener());
}

function schedule() {
  if (!frame) frame = requestAnimationFrame(read);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    schedule();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      current = TOP;
      lastY = 0;
    }
  };
}

const getSnapshot = () => current;
const getServerSnapshot = () => TOP;

export function useScroll(): ScrollState {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
