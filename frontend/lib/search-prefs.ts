/**
 * Small things the search page remembers.
 *
 * The decomposition choice is remembered per user, and the searches
 * finished in this tab are remembered per sign-in session. Both are
 * conveniences, so every access is guarded and a failure simply means
 * nothing is remembered.
 */

const DECOMPOSE_PREFIX = "scholix:decompose:";
const HISTORY_PREFIX = "scholix:recent-searches:";

/** How many finished searches this tab offers back as suggestions. */
export const MAX_HISTORY = 20;

export function decomposeKey(userId: string): string {
  return `${DECOMPOSE_PREFIX}${userId}`;
}

/** On unless this user has turned it off. */
export function readDecompose(userId: string): boolean {
  try {
    return window.localStorage.getItem(decomposeKey(userId)) !== "off";
  } catch {
    return true;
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
