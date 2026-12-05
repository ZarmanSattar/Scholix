"use client";

import { useAuth } from "@clerk/nextjs";
import SearchPanel from "@/components/search-panel";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8000";

export default function SearchPage() {
  const { isLoaded, isSignedIn, userId, sessionId } = useAuth();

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

  return (
    <div className="p-6">
      <h1 className="mb-6 text-2xl font-medium">Search</h1>

      <div className="max-w-3xl">
        {/* Keyed by user, so one user never sees another's results. */}
        <SearchPanel
          key={userId}
          apiBase={API}
          userId={userId}
          sessionId={sessionId ?? null}
        />
      </div>

      <footer className="mt-10 max-w-3xl border-t border-black pt-4 text-sm">
        <p>
          Data sources:{" "}
          <a
            href="https://www.semanticscholar.org/?utm_source=api"
            target="_blank"
            rel="noopener noreferrer"
            className="underline"
          >
            Semantic Scholar
          </a>
          , OpenAlex, arXiv, Crossref.
        </p>
        <p>Thank you to arXiv for use of its open access interoperability.</p>
      </footer>
    </div>
  );
}
