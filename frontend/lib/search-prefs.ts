/**
 * Small things the search page remembers.
 *
 * The decomposition choice and the search agreement are remembered per
 * user. The searches finished in this tab are remembered per sign-in
 * session, and the last one, with its results, per user and project. All
 * are conveniences, so every access is guarded and a failure simply means
 * nothing is remembered.
 */

import type { Filters } from "@/components/search-filters";
import type { SearchReply } from "@/components/search-results";

const DECOMPOSE_PREFIX = "scholix:decompose:";
const HISTORY_PREFIX = "scholix:recent-searches:";
const AGREED_PREFIX = "scholix:search-agreed:";
const LAST_PREFIX = "scholix:last-search:";

/** How many finished searches this tab offers back as suggestions. */
export const MAX_HISTORY = 20;

export function decomposeKey(userId: string): string {
  return `${DECOMPOSE_PREFIX}${userId}`;
}

/** Off unless this user has turned it on. */
export function readDecompose(userId: string): boolean {
  try {
    return window.localStorage.getItem(decomposeKey(userId)) === "on";
  } catch {
    return false;
  }
}

function writeDecompose(userId: string, on: boolean): void {
  try {
    window.localStorage.setItem(decomposeKey(userId), on ? "on" : "off");
  } catch {
    // Nothing to do: the choice just will not be remembered.
  }
}

// Read through useSyncExternalStore, so the server renders the default and
// the browser swaps in the remembered choice without a hydration mismatch.
const decomposeListeners = new Set<() => void>();

export function subscribeDecompose(listener: () => void): () => void {
  decomposeListeners.add(listener);
  return () => {
    decomposeListeners.delete(listener);
  };
}

export function setDecompose(userId: string, on: boolean): void {
  writeDecompose(userId, on);
  for (const listener of decomposeListeners) listener();
}

export function historyKey(sessionId: string): string {
  return `${HISTORY_PREFIX}${sessionId}`;
}

export function readHistory(sessionId: string | null): string[] {
  if (!sessionId) return [];
  try {
    const raw = window.sessionStorage.getItem(historyKey(sessionId));
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((value): value is string => typeof value === "string")
      .slice(0, MAX_HISTORY);
  } catch {
    return [];
  }
}

/** Remember a finished search, newest first, without repeats. */
export function rememberSearch(
  sessionId: string | null,
  query: string,
): string[] {
  const tidy = query.trim();
  if (!sessionId || tidy === "") return readHistory(sessionId);

  const kept = [
    tidy,
    ...readHistory(sessionId).filter(
      (entry) => entry.toLowerCase() !== tidy.toLowerCase(),
    ),
  ].slice(0, MAX_HISTORY);

  try {
    window.sessionStorage.setItem(historyKey(sessionId), JSON.stringify(kept));
  } catch {
    // Remembering is optional.
  }
  return kept;
}

// ---------------------------------------------------------- the agreement

/** What this user has agreed to send, or null if nothing is stored. */
export function readAgreement(userId: string): string[] | null {
  try {
    const raw = window.localStorage.getItem(`${AGREED_PREFIX}${userId}`);
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((value): value is string => typeof value === "string");
  } catch {
    return null;
  }
}

export function writeAgreement(userId: string, values: string[]): void {
  try {
    window.localStorage.setItem(
      `${AGREED_PREFIX}${userId}`,
      JSON.stringify(values),
    );
  } catch {
    // Remembering is optional: the page keeps its own copy.
  }
}

// -------------------------------------------------------- the last search

export type LastSearch = {
  query: string;
  filters: Filters;
  reply: SearchReply;
  /** Whether the results were in relevance order. */
  sorted: boolean;
};

// With no project yet, the search is kept under a name of its own.
function lastKey(userId: string, projectId: string | null): string {
  return `${LAST_PREFIX}${userId}:${projectId ?? "none"}`;
}

// Kept apart from the results, so leaving the page rewrites one number.
function scrollKey(userId: string, projectId: string | null): string {
  return `${lastKey(userId, projectId)}:scroll`;
}

function dropLastSearches(prefix: string): void {
  try {
    for (const key of Object.keys(window.sessionStorage)) {
      if (key.startsWith(prefix)) window.sessionStorage.removeItem(key);
    }
  } catch {
    // Nothing to clean up if storage is unavailable.
  }
}

export function readLastSearch(
  userId: string,
  projectId: string | null,
): LastSearch | null {
  try {
    const raw = window.sessionStorage.getItem(lastKey(userId, projectId));
    if (raw === null) return null;
    const held = JSON.parse(raw) as LastSearch;
    return typeof held?.query === "string" &&
      typeof held.filters === "object" &&
      held.filters !== null &&
      Array.isArray(held.reply?.results)
      ? held
      : null;
  } catch {
    return null;
  }
}

export function writeLastSearch(
  userId: string,
  projectId: string | null,
  last: LastSearch,
): void {
  const key = lastKey(userId, projectId);
  const text = JSON.stringify(last);
  try {
    window.sessionStorage.setItem(key, text);
  } catch {
    // Full: make room by dropping the other projects' searches, and this
    // project's older one, which must not come back in its place.
    dropLastSearches(LAST_PREFIX);
    try {
      window.sessionStorage.setItem(key, text);
    } catch {
      // Remembering is optional.
    }
  }
}

export function clearLastSearch(
  userId: string,
  projectId: string | null,
): void {
  dropLastSearches(lastKey(userId, projectId));
}

/** How far down the results the reader was. */
export function readLastScroll(
  userId: string,
  projectId: string | null,
): number {
  try {
    return Number(
      window.sessionStorage.getItem(scrollKey(userId, projectId)) ?? 0,
    );
  } catch {
    return 0;
  }
}

export function writeLastScroll(
  userId: string,
  projectId: string | null,
  top: number,
): void {
  try {
    window.sessionStorage.setItem(
      scrollKey(userId, projectId),
      String(Math.round(top)),
    );
  } catch {
    // Remembering is optional.
  }
}

/** Drop everything the search page kept for a user who is being deleted. */
export function forgetSearches(userId: string): void {
  dropLastSearches(`${LAST_PREFIX}${userId}:`);
  try {
    window.localStorage.removeItem(`${AGREED_PREFIX}${userId}`);
    window.localStorage.removeItem(decomposeKey(userId));
  } catch {
    // Nothing to clean up if storage is unavailable.
  }
}

/**
 * Pick the suggestions to offer for what has been typed.
 *
 * The filtering happens here, in the browser: the typed text is never
 * sent anywhere for suggestions.
 */
export function matchSuggestions(
  typed: string,
  terms: string[],
  history: string[],
  limit = 5,
): string[] {
  const needle = typed.trim().toLowerCase();
  if (needle.length < 2) return [];

  const seen = new Set<string>([needle]);
  const starts: string[] = [];
  const contains: string[] = [];

  // Recent searches first, then the reader's own terms.
  for (const candidate of [...history, ...terms]) {
    const text = candidate.trim();
    if (text === "") continue;
    const lowered = text.toLowerCase();
    if (seen.has(lowered)) continue;
    if (lowered === needle) continue;

    if (lowered.startsWith(needle)) {
      seen.add(lowered);
      starts.push(text);
    } else if (lowered.includes(needle)) {
      seen.add(lowered);
      contains.push(text);
    }
    if (starts.length >= limit) break;
  }

  return [...starts, ...contains].slice(0, limit);
}
