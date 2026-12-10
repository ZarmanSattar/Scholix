"use client";

import { useAuth } from "@clerk/nextjs";
import SearchPanel from "@/components/search-panel";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8000";

export default function SearchView() {
  const { isLoaded, isSignedIn, userId, sessionId } = useAuth();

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

  return (
    <Page wide>
      <PageHeader
        title="Search"
        description="Find papers across your enabled sources and save them to the current project."
      />

      {/* Keyed by user, so one user never sees another's results. */}
      <SearchPanel
        key={userId}
        apiBase={API}
        userId={userId}
        sessionId={sessionId ?? null}
      />

      <footer className="border-t border-line pt-4 text-sm text-muted">
        <p>
          Data sources:{" "}
          <a
            href="https://www.semanticscholar.org/?utm_source=api"
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline"
          >
            Semantic Scholar
          </a>
          , OpenAlex, arXiv, Crossref.
        </p>
        <p>Thank you to arXiv for use of its open access interoperability.</p>
      </footer>
    </Page>
  );
}
