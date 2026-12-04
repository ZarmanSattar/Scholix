"use client";

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@clerk/nextjs";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8000";

type Profile = {
  academic_role: string | null;
  institution: string | null;
  research_interests: string[];
  citation_style: string | null;
  enabled_sources: string[];
};

type State =
  | { status: "loading" }
  | { status: "ready"; userId: string; profile: Profile }
  | { status: "error"; message: string };

const NOT_SET = "Not set";

function text(value: string | null | undefined): string {
  return value && value.trim() !== "" ? value : NOT_SET;
}

function list(values: unknown): string {
  return Array.isArray(values) && values.length > 0
    ? values.join(", ")
    : NOT_SET;
}

export default function Home() {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const [state, setState] = useState<State>({ status: "loading" });

  const load = useCallback(
    async (currentUserId: string, signal: AbortSignal) => {
      let token: string | null = null;
      try {
        token = await getToken();
      } catch {
        // Never surface or log the token or the underlying error.
        token = null;
      }

      if (signal.aborted) return;

      if (!token) {
        setState({
          status: "error",
          message: "Your sign-in was not accepted. Please sign in again.",
        });
        return;
      }

      let response: Response;
      try {
        response = await fetch(`${API}/api/v1/me`, {
          method: "GET",
          headers: { Authorization: `Bearer ${token}` },
          signal,
        });
      } catch (error) {
        if (signal.aborted || (error as Error)?.name === "AbortError") return;
        setState({
          status: "error",
          message: `Could not reach the server at ${API}. Is the backend running?`,
        });
        return;
      }

      if (signal.aborted) return;

      if (!response.ok) {
        let message: string;
        if (response.status === 401) {
          message = "Your sign-in was not accepted. Please sign in again.";
        } else if (response.status === 503) {
          message =
            "The sign-in service is unavailable. Please try again in a moment.";
        } else {
          message = `Something went wrong loading your profile (HTTP ${response.status}).`;
        }
        setState({ status: "error", message });
        return;
      }

      try {
        const profile = (await response.json()) as Profile;
        if (signal.aborted) return;
        setState({ status: "ready", userId: currentUserId, profile });
      } catch {
        if (signal.aborted) return;
        setState({
          status: "error",
          message: "The server sent a response we could not read.",
        });
      }
    },
    [getToken],
  );

  useEffect(() => {
    if (!isLoaded) {
      setState({ status: "loading" });
      return;
    }

    if (!isSignedIn || !userId) {
      // Drop any profile belonging to a previous session.
      setState({ status: "loading" });
      return;
    }

    const controller = new AbortController();
    // Clear the previous user's data before the new request starts.
    setState({ status: "loading" });
    void load(userId, controller.signal);

    return () => controller.abort();
  }, [isLoaded, isSignedIn, userId, load]);

  if (!isLoaded) {
    return (
      <div className="p-6">
        <p>Loading…</p>
      </div>
    );
  }

  if (!isSignedIn) {
    return (
      <div className="p-6">
        <p>Sign in to continue.</p>
      </div>
    );
  }

  return (
    <div className="p-6">
      <h1 className="mb-4 text-xl font-medium">Your profile</h1>

      {state.status === "loading" && <p>Loading your profile…</p>}

      {state.status === "error" && (
        <p className="border border-black p-3">{state.message}</p>
      )}

      {/* The userId guard keeps a stale response from rendering for a new user. */}
      {state.status === "ready" && state.userId === userId && (
        <dl className="grid grid-cols-[12rem_1fr] gap-y-2 border-t border-black pt-4">
          <dt className="font-medium">Academic role</dt>
          <dd>{text(state.profile.academic_role)}</dd>

          <dt className="font-medium">Institution</dt>
          <dd>{text(state.profile.institution)}</dd>

          <dt className="font-medium">Research interests</dt>
          <dd>{list(state.profile.research_interests)}</dd>

          <dt className="font-medium">Citation style</dt>
          <dd>{text(state.profile.citation_style)}</dd>

          <dt className="font-medium">Enabled sources</dt>
          <dd>{list(state.profile.enabled_sources)}</dd>
        </dl>
      )}
    </div>
  );
}
