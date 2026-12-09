"use client";

import { useEffect, useState } from "react";

/** How far down the page, in pixels, before the button appears. */
const SHOW_AFTER = 1200;

/**
 * A round button fixed at the bottom right that scrolls back to the top.
 *
 * It is not on the page at all until the reader has scrolled past
 * SHOW_AFTER, so while hidden it can be neither seen nor reached with the
 * keyboard. The scroll is smooth unless the reader has asked for reduced
 * motion. When it was pressed from the keyboard, `onTop` runs as it
 * starts, so the keyboard can be put somewhere useful before the button
 * goes away.
 */
export default function BackToTop({ onTop }: { onTop?: () => void }) {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    let frame = 0;
    const check = () => {
      frame = 0;
      setShown(window.scrollY > SHOW_AFTER);
    };
    const onScroll = () => {
      if (frame === 0) frame = window.requestAnimationFrame(check);
    };
    // The page may open already scrolled down.
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame !== 0) window.cancelAnimationFrame(frame);
    };
  }, []);

  if (!shown) return null;

  return (
    <button
      type="button"
      aria-label="Back to top"
      title="Back to top"
      onClick={(event) => {
        // Only a keyboard press hands the keyboard on: a tap must not, for
        // example, open the on-screen keyboard on a phone.
        const fromKeys = event.currentTarget.matches(":focus-visible");
        const still = window.matchMedia(
          "(prefers-reduced-motion: reduce)",
        ).matches;
        window.scrollTo({ top: 0, behavior: still ? "auto" : "smooth" });
        if (fromKeys) onTop?.();
      }}
      // Bottom right. Below md it sits just above the tab bar; from md up
      // it is raised clear of the Next.js dev badge.
      className="fixed right-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-30 md:right-6 md:bottom-24 inline-flex size-11 cursor-pointer items-center justify-center rounded-full border border-line-strong bg-white text-ink shadow-sm hover:bg-page"
    >
      <svg
        aria-hidden="true"
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M12 19V5" />
        <path d="m5 12 7-7 7 7" />
      </svg>
    </button>
  );
}
