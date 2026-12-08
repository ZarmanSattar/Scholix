"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { useAccountGate } from "@/components/account-gate";
import PreferencesForm from "@/components/preferences-form";
import { Card } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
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
      <Page>
        <p>Loading…</p>
      </Page>
    );
  }

  if (!isSignedIn || !userId) {
    return (
      <Page>
        <p>Sign in to continue.</p>
      </Page>
    );
  }

  const result = entry !== null && entry.userId === userId ? entry.result : null;

  return (
    <Page>
      <PageHeader
        title="Preferences"
        description="Your role, research interests, citation style and the sources Scholix searches."
      />

      {result === null && (
        <p role="status" className="text-muted">
          Loading your profile…
        </p>
      )}

      {result?.kind === "error" && (
        <Notice tone="danger" message={result.message} />
      )}

      {result?.kind === "ready" && (
        <Card className="p-5">
          <PreferencesForm key={userId} apiBase={API} profile={result.profile} />
        </Card>
      )}
    </Page>
  );
}
