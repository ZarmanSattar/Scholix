"use client";

import Link from "next/link";
import { useAuth } from "@clerk/nextjs";
import { ProjectCreateForm } from "@/components/project-switcher";
import { useProjects } from "@/components/projects-provider";
import SavedPapers from "@/components/saved-papers";
import { Button, buttonClasses } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8000";

export default function LibraryView() {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const { status, error, active, reload } = useProjects();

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

  if (status !== "ready") {
    return (
      <Page wide>
        <PageHeader title="Library" />
        {status === "loading" ? (
          <Card role="status">
            <span className="sr-only">Loading your projects…</span>
            {[0, 1, 2].map((row) => (
              <div
                key={row}
                className="flex flex-col gap-2 border-b border-line px-5 py-4 last:border-b-0"
              >
                <Skeleton className="h-5 w-2/3" />
                <Skeleton className="h-4 w-1/3" />
              </div>
            ))}
          </Card>
        ) : (
          <Notice
            tone="danger"
            message={error}
            action={
              <Button size="sm" onClick={reload}>
                Retry
              </Button>
            }
          />
        )}
      </Page>
    );
  }

  // There is always an active project once there are any at all.
  if (active === null) {
    return (
      <Page wide>
        <PageHeader title="Library" />
        <Card as="section" className="app-fade-up">
          <CardHeader title="Start your first project" />
          <div className="flex max-w-xl flex-col gap-4 p-5">
            <p>A project keeps the papers for one piece of research together.</p>
            <ProjectCreateForm />
          </div>
        </Card>
      </Page>
    );
  }

  return (
    <Page wide>
      <PageHeader
        title="Library"
        description={`Papers saved in ${active.name}.`}
        actions={
          <Link href="/search" className={buttonClasses("secondary")}>
            Find papers
          </Link>
        }
      />
      {/* Keyed by user and project, so switching starts a fresh list rather
          than showing the previous one's papers. */}
      <SavedPapers
        key={userId + active.id}
        apiBase={API}
        projectId={active.id}
      />
    </Page>
  );
}
