"use client";

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import PreferencesForm, { type Profile } from "@/components/preferences-form";
import ProjectsPanel from "@/components/projects-panel";
import PrivacyPanel from "@/components/privacy-panel";
import {
  DeleteAccountForm,
  DeletionProgress,
  type DeletionStatus,
} from "@/components/account-deletion";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8000";

type Result =
  | { kind: "ready"; profile: Profile }
  | { kind: "error"; message: string }
  // The account is being deleted: nothing else belongs on screen. A null
  // status means it still has to be fetched.
  | { kind: "deleting"; status: DeletionStatus | null };

// The result carries the user it belongs to, so neither a profile nor a
// deletion is ever shown to anyone but the user it was loaded for.
type Entry = { userId: string; result: Result };

export default function Home() {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const [entry, setEntry] = useState<Entry | null>(null);

  const load = useCallback(
    async (currentUserId: string, signal: AbortSignal) => {
      const settle = (result: Result) => {
        if (signal.aborted) return;
        setEntry({ userId: currentUserId, result });
      };

      let token: string | null = null;
      try {
        token = await getToken();
      } catch {
        // Never surface or log the token or the underlying error.
        token = null;
      }

      if (signal.aborted) return;

      if (!token) {
        settle({
          kind: "error",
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
        settle({
          kind: "error",
          message: `Could not reach the server at ${API}. Is the backend running?`,
        });
        return;
      }

      if (signal.aborted) return;

      // The account is mid-deletion, so the dashboard no longer applies.
      if (response.status === 403) {
        settle({ kind: "deleting", status: null });
        return;
      }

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
        settle({ kind: "error", message });
        return;
      }

      try {
        const profile = (await response.json()) as Profile;
        settle({ kind: "ready", profile });
      } catch {
        settle({
          kind: "error",
          message: "The server sent a response we could not read.",
        });
      }
    },
    [getToken],
  );

  useEffect(() => {
    if (!isLoaded || !isSignedIn || !userId) return;

    const controller = new AbortController();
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

  if (!isSignedIn || !userId) {
    return (
      <div className="p-6">
        <p>Sign in to continue.</p>
      </div>
    );
  }

  // Anything belonging to a previous user reads as "still loading", so no
  // stale profile or deletion can appear after the signed-in user changes.
  const result = entry !== null && entry.userId === userId ? entry.result : null;

  if (result?.kind === "deleting") {
    return (
      <div className="p-6">
        <h1 className="mb-6 text-2xl font-medium">Dashboard</h1>
        <div className="max-w-xl">
          <DeletionProgress
            key={userId}
            apiBase={API}
            userId={userId}
            initialStatus={result.status}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="p-6">
      <h1 className="mb-6 text-2xl font-medium">Dashboard</h1>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
        {/* Projects load independently, so a profile failure cannot hide
            this section. */}
        <section>
          <h2 className="mb-4 text-xl font-medium">Projects</h2>
          <ProjectsPanel key={userId} apiBase={API} userId={userId} />
        </section>

        <section>
          <h2 className="mb-4 text-xl font-medium">Preferences</h2>

          {result === null && <p>Loading your profile…</p>}

          {result?.kind === "error" && (
            <p className="border border-black p-3">{result.message}</p>
          )}

          {result?.kind === "ready" && (
            <PreferencesForm
              key={userId}
              apiBase={API}
              profile={result.profile}
            />
          )}
        </section>

        <section>
          <h2 className="mb-4 text-xl font-medium">Privacy</h2>
          <div className="flex flex-col gap-4">
            <PrivacyPanel key={`export-${userId}`} apiBase={API} />
            <DeleteAccountForm
              key={`delete-${userId}`}
              apiBase={API}
              onStatus={(status) =>
                setEntry({ userId, result: { kind: "deleting", status } })
              }
            />
          </div>
        </section>
      </div>
    </div>
  );
}
