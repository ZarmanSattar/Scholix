"use client";

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import PreferencesForm, { type Profile } from "@/components/preferences-form";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8000";

type State =
  | { status: "loading" }
  | { status: "ready"; userId: string; profile: Profile }
  | { status: "error"; message: string };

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

      {/* The userId guard keeps a stale response from rendering for a new
          user, and the key remounts the form so no field keeps the previous
          user's value. */}
      {state.status === "ready" && state.userId === userId && (
        <PreferencesForm
          key={userId}
          apiBase={API}
          profile={state.profile}
        />
      )}
    </div>
  );
}
