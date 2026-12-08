/**
 * Which project the reader is working in.
 *
 * Remembering the choice is a convenience, so every access is guarded: in
 * a private window, or with site data blocked, reading and writing simply
 * do nothing and the caller falls back to the newest project.
 */

const KEY_PREFIX = "scholix:active-project:";

/** Sent on window whenever a choice is stored, for this tab's listeners. */
export const ACTIVE_PROJECT_EVENT = "scholix:active-project";

export type ActiveProjectDetail = { userId: string; projectId: string };

export function activeProjectKey(userId: string): string {
  return `${KEY_PREFIX}${userId}`;
}

export function readActiveProjectId(userId: string): string | null {
  try {
    return window.localStorage.getItem(activeProjectKey(userId));
  } catch {
    return null;
  }
}

export function writeActiveProjectId(userId: string, projectId: string): void {
  try {
    window.localStorage.setItem(activeProjectKey(userId), projectId);
    window.dispatchEvent(
      new CustomEvent<ActiveProjectDetail>(ACTIVE_PROJECT_EVENT, {
        detail: { userId, projectId },
      }),
    );
  } catch {
    // Nothing to do: the choice just will not be remembered.
  }
}

/**
 * Pick the project to work in from the ones the reader still owns.
 *
 * The remembered project wins if it is still there; otherwise the newest
 * one does, and that choice is written back so both pages agree.
 */
export function resolveActiveProject(
  userId: string,
  projectIds: string[],
): string | null {
  const stored = readActiveProjectId(userId);
  const chosen =
    stored !== null && projectIds.includes(stored)
      ? stored
      : (projectIds[0] ?? null);

  if (chosen !== null && chosen !== stored) {
    writeActiveProjectId(userId, chosen);
  }
  return chosen;
}
