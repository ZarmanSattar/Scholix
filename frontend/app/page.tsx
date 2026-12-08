"use client";

import { useAuth } from "@clerk/nextjs";
import ProjectsPanel from "@/components/projects-panel";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8000";

export default function LibraryPage() {
  const { isLoaded, isSignedIn, userId } = useAuth();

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
        title="Library"
        description="Your projects and the papers saved in them."
      />
      <ProjectsPanel key={userId} apiBase={API} userId={userId} />
    </Page>
  );
}
