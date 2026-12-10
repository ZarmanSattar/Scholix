"use client";

import { useEffect, useSyncExternalStore } from "react";

/*
 * Light or dark, for the signed-in app.
 *
 * The inline script in app/layout.tsx sets data-theme on <html> before
 * the first paint, from the saved choice or else the system setting. This
 * button only flips that attribute and saves the choice. Every toggle on
 * the page reads the attribute itself, so two of them never disagree.
 */

export const THEME_KEY = "scholix-theme";

type Theme = "light" | "dark";

function readTheme(): Theme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function subscribe(onChange: () => void): () => void {
  const watcher = new MutationObserver(onChange);
  watcher.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  return () => watcher.disconnect();
}

function savedTheme(): Theme | null {
  try {
    const value = window.localStorage.getItem(THEME_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

function saveTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Private mode or storage turned off: the choice lasts this visit.
  }
}

function SunIcon() {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
    </svg>
  );
}

export default function ThemeToggle({
  variant,
}: {
  /** "sidebar": icon and words, in the dark side nav. "bar": icon only. */
  variant: "sidebar" | "bar";
}) {
  // The server cannot know the theme, so it renders the light one. The
  // icon and words are picked by CSS, so only aria-label waits for
  // hydration.
  const theme = useSyncExternalStore<Theme>(subscribe, readTheme, () => "light");
  const next: Theme = theme === "dark" ? "light" : "dark";

  // With no saved choice, keep following the system setting.
  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const follow = () => {
      if (savedTheme() === null) {
        document.documentElement.dataset.theme = query.matches
          ? "dark"
          : "light";
      }
    };
    query.addEventListener("change", follow);
    return () => query.removeEventListener("change", follow);
  }, []);

  const label = `Switch to ${next} theme`;
  const icons = (
    <>
      {/* Moon in light (what a click turns on), sun in dark. Chosen from
          the attribute, so the right one shows from the first paint. Both
          share one cell and crossfade over 150ms. */}
      <span className="grid shrink-0">
        <span className="col-start-1 row-start-1 flex transition-opacity duration-150 [[data-theme=dark]_&]:opacity-0">
          <MoonIcon />
        </span>
        <span className="col-start-1 row-start-1 flex opacity-0 transition-opacity duration-150 [[data-theme=dark]_&]:opacity-100">
          <SunIcon />
        </span>
      </span>
    </>
  );

  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => {
        document.documentElement.dataset.theme = next;
        saveTheme(next);
      }}
      className={
        variant === "sidebar"
          ? "flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-lg px-3 text-[15px] font-medium text-nav hover:bg-white/10"
          : "inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg text-ink hover:bg-page"
      }
    >
      {icons}
      {variant === "sidebar" && (
        <>
          <span className="[[data-theme=dark]_&]:hidden">Dark theme</span>
          <span className="hidden [[data-theme=dark]_&]:inline">
            Light theme
          </span>
        </>
      )}
    </button>
  );
}
