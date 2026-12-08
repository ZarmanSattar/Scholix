import type { Profile } from "@/components/preferences-form";

export type MeResult =
  | { kind: "ready"; profile: Profile }
  // The account is being deleted, so nothing else applies.
  | { kind: "deleting" }
  | { kind: "error"; message: string };

const SIGN_IN_FAILED = "Your sign-in was not accepted. Please sign in again.";

/** Load the signed-in user's profile. Returns null if aborted. */
export async function fetchMe(
  apiBase: string,
  getToken: () => Promise<string | null>,
  signal: AbortSignal,
): Promise<MeResult | null> {
  let token: string | null = null;
  try {
    token = await getToken();
  } catch {
    // Never surface or log the token or the underlying error.
    token = null;
  }

  if (signal.aborted) return null;
  if (!token) return { kind: "error", message: SIGN_IN_FAILED };

  let response: Response;
  try {
    response = await fetch(`${apiBase}/api/v1/me`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      signal,
    });
  } catch (error) {
    if (signal.aborted || (error as Error)?.name === "AbortError") return null;
    return {
      kind: "error",
      message: `Could not reach the server at ${apiBase}. Is the backend running?`,
    };
  }

  if (signal.aborted) return null;

  if (response.status === 403) return { kind: "deleting" };

  if (!response.ok) {
    let message: string;
    if (response.status === 401) {
      message = SIGN_IN_FAILED;
    } else if (response.status === 503) {
      message =
        "The sign-in service is unavailable. Please try again in a moment.";
    } else {
      message = `Something went wrong loading your profile (HTTP ${response.status}).`;
    }
    return { kind: "error", message };
  }

  try {
    const profile = (await response.json()) as Profile;
    if (signal.aborted) return null;
    return { kind: "ready", profile };
  } catch {
    if (signal.aborted) return null;
    return {
      kind: "error",
      message: "The server sent a response we could not read.",
    };
  }
}
