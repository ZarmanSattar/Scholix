"use client";

import { useEffect } from "react";
import { useAuth } from "@clerk/nextjs";
import { DeleteAccountForm } from "@/components/account-deletion";
import { useAccountGate } from "@/components/account-gate";
import PrivacyPanel from "@/components/privacy-panel";
import { arrivalStyle } from "@/components/search-results";
import { Card, CardHeader } from "@/components/ui/card";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { fetchMe } from "@/lib/account";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8000";

export default function PrivacyView() {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const { markDeleting } = useAccountGate();

  // Search sends people here to follow a deletion it noticed, which may
  // have started in another tab after the gate's own check. Look again on
  // each visit; anything but a deletion changes nothing on this page.
  useEffect(() => {
    if (!isLoaded || !isSignedIn || !userId) return;

    const controller = new AbortController();

    async function check() {
      const result = await fetchMe(API, getToken, controller.signal);
      if (controller.signal.aborted) return;
      if (result?.kind === "deleting") markDeleting(null);
    }

    void check();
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

  return (
    <Page>
      <PageHeader
        title="Privacy"
        description="Export everything Scholix stores about you, or delete your account."
      />

      <Card as="section" className="app-fade-up">
        <CardHeader title="Export your data" />
        <div className="p-5">
          <PrivacyPanel key={userId} apiBase={API} />
        </div>
      </Card>

      {/* The danger zone: a red-tinted border and title. The important
          mark beats Card's own border colour. */}
      <Card
        as="section"
        className="app-fade-up border-danger-dot/40!"
        style={arrivalStyle(1)}
      >
        <CardHeader
          title={<span className="text-danger-text">Delete your account</span>}
        />
        <div className="p-5">
          <DeleteAccountForm
            key={userId}
            apiBase={API}
            onStatus={(status) => markDeleting(status)}
          />
        </div>
      </Card>
    </Page>
  );
}
