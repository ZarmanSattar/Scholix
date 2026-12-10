"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { useAccountGate } from "@/components/account-gate";
import PreferencesForm from "@/components/preferences-form";
import { Notice } from "@/components/ui/notice";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { fetchMe, type MeResult } from "@/lib/account";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8000";

// The result carries the user it belongs to, so a profile is never shown
// to anyone but the user it was loaded for.
type Entry = { userId: string; result: MeResult };

export default function PreferencesView() {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const { markDeleting } = useAccountGate();
  const [entry, setEntry] = useState<Entry | null>(null);

  // Loaded on every visit, so the form always starts from the saved values.
  useEffect(() => {
    if (!isLoaded || !isSignedIn || !userId) return;

    const controller = new AbortController();

    async function load(currentUserId: string) {
      const result = await fetchMe(API, getToken, controller.signal);
      if (result === null || controller.signal.aborted) return;
      if (result.kind === "deleting") {
        markDeleting(null);
        return;
      }
      setEntry({ userId: currentUserId, result });
    }

    void load(userId);
    return () => controller.abort();
  }, [isLoaded, isSignedIn, userId, getToken, markDeleting]);

  if (!isLoaded) {
    return (
      <Page wide>
        <p>Loading…</p>
      </Page>
    );
  }

  if (!isSignedIn || !userId) {
    return (
      <Page wide>
        <p>Sign in to continue.</p>
      </Page>
    );
  }

  const result = entry !== null && entry.userId === userId ? entry.result : null;

  return (
    <Page wide>
      <PageHeader
        title="Preferences"
        description="Your role, research interests, citation style and the sources Scholix searches."
      />

      {result === null && (
        // The form's two cards, one column below lg.
        <div
          role="status"
          className="grid max-w-xl grid-cols-1 items-stretch gap-6 lg:max-w-none lg:grid-cols-2"
        >
          <span className="sr-only">Loading your profile…</span>
          {[0, 1].map((card) => (
            <div
              key={card}
              className="rounded-xl border border-line bg-card"
            >
              <div className="border-b border-line px-5 py-4">
                <Skeleton className="h-5 w-32" />
              </div>
              <div className="flex flex-col gap-4 p-5">
                {[0, 1, 2].map((field) => (
                  <div key={field} className="flex flex-col gap-1.5">
                    <Skeleton className="h-4 w-28" />
                    <Skeleton className="h-11 w-full rounded-lg" />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {result?.kind === "error" && (
        <Notice tone="danger" message={result.message} />
      )}

      {result?.kind === "ready" && (
        // The form draws its own cards, one per group; they fade up as one.
        <div className="app-fade-up">
          <PreferencesForm key={userId} apiBase={API} profile={result.profile} />
        </div>
      )}
    </Page>
  );
}
