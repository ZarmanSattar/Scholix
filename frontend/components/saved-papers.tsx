"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { authorLine } from "@/components/search-results";
import { Button, buttonClasses } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { StatTile } from "@/components/ui/stat-tile";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import {
  isActive,
  SERVICE_DOWN,
  SIGN_IN_FAILED,
  UNREADABLE,
  useBearer,
  wasAborted,
  withTimeout,
} from "@/lib/paper-api";

export type SavedPaper = {
  id: string;
  project_id: string;
  title: string;
  authors: string[];
  year: number | null;
  venue: string | null;
  type: string | null;
  language: string | null;
  fields: string[];
  abstract: string | null;
  doi: string | null;
  arxiv_id: string | null;
  citation_count: number | null;
  citation_source: string | null;
  open_access: boolean | null;
  pdf_url: string | null;
  url: string | null;
  kinds: string[];
  field_tags: string[];
  sources: {
    source: string;
    source_id: string;
    url: string | null;
    year: number | null;
    citation_count: number | null;
  }[];
  status: string;
  created_at: string;
  // Added with the summarizer. An older server that does not send these
  // leaves them undefined, which reads as "no PDF, nothing running".
  has_pdf?: boolean;
  pages?: number | null;
  latest_job_state?: string | null;
};

const STATUS_LABELS = new Map<string, string>([
  ["metadata_only", "Metadata only"],
  ["pending", "Full text pending"],
  ["ready", "Full text ready"],
  ["failed", "Full text failed"],
]);

const STATUS_TONES = new Map<string, StatusTone>([
  ["metadata_only", "neutral"],
  ["pending", "warning"],
  ["ready", "success"],
  ["failed", "danger"],
]);

function unreachable(apiBase: string): string {
  return `Could not reach the server at ${apiBase}. Is the backend running?`;
}

function messageFor(statusCode: number, apiBase: string): string {
  if (statusCode === 401) return SIGN_IN_FAILED;
  if (statusCode === 503) return SERVICE_DOWN;
  if (statusCode === 403) {
    return "Your account is being deleted, so saved papers are unavailable.";
  }
  if (statusCode === 404) return "That project could not be found.";
  return `Something went wrong (HTTP ${statusCode}). The server is at ${apiBase}.`;
}

/** Read one project's papers. Returns null if aborted. */
export function fetchSavedPapers(
  apiBase: string,
  bearer: () => Promise<string | null>,
  projectId: string,
  outer: AbortSignal,
): Promise<{ rows: SavedPaper[] } | { error: string } | null> {
  return withTimeout<{ rows: SavedPaper[] } | { error: string }>(
    outer,
    async (signal) => {
      const token = await bearer();
      if (signal.aborted) return null;
      if (!token) return { error: SIGN_IN_FAILED };

      let response: Response;
      try {
        response = await fetch(
          // Encoded because the paper page takes the id from its address.
          `${apiBase}/api/v1/projects/${encodeURIComponent(projectId)}/papers`,
          {
            method: "GET",
            headers: { Authorization: `Bearer ${token}` },
            signal,
          },
        );
      } catch (caught) {
        if (wasAborted(caught, signal)) return null;
        return { error: unreachable(apiBase) };
      }
      if (signal.aborted) return null;
      if (!response.ok) return { error: messageFor(response.status, apiBase) };

      try {
        return { rows: (await response.json()) as SavedPaper[] };
      } catch {
        return signal.aborted ? null : { error: UNREADABLE };
      }
    },
  );
}

/**
 * Whether the paper's PDF is being read right now.
 *
 * The server sends the state of the latest job of any kind. A paper whose
 * text is ready, or that has no PDF, can only be having a summary written.
 */
function beingRead(paper: SavedPaper): boolean {
  return (
    isActive(paper.latest_job_state) &&
    paper.status !== "ready" &&
    paper.status !== "metadata_only"
  );
}

export function PaperBadges({ paper }: { paper: SavedPaper }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <StatusBadge tone={STATUS_TONES.get(paper.status) ?? "neutral"}>
        {STATUS_LABELS.get(paper.status) ?? paper.status}
      </StatusBadge>
      {beingRead(paper) && (
        <StatusBadge tone="warning">Reading the PDF</StatusBadge>
      )}
    </div>
  );
}

function pdfWords(pages: number | null | undefined): string {
  if (pages === null || pages === undefined) return "PDF";
  return `PDF · ${pages} ${pages === 1 ? "page" : "pages"}`;
}

function Chip({ children }: { children: React.ReactNode }) {
  return (
    <span className="rounded-full border border-line-strong px-2.5 py-0.5 text-[13px] text-muted">
      {children}
    </span>
  );
}

export default function SavedPapers({
  apiBase,
  projectId,
  projectName,
}: {
  apiBase: string;
  projectId: string;
  projectName: string;
}) {
  const bearer = useBearer();

  const [papers, setPapers] = useState<SavedPaper[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const [removing, setRemoving] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  // The project a reply belongs to, so a late answer for the project the
  // reader has just left cannot replace the new list.
  const wantedRef = useRef(projectId);

  useEffect(() => {
    const controller = new AbortController();
    wantedRef.current = projectId;

    async function start() {
      const outcome = await fetchSavedPapers(
        apiBase,
        bearer,
        projectId,
        controller.signal,
      );
      if (outcome === null || controller.signal.aborted) return;
      // Only answer for the project still being shown.
      if (wantedRef.current !== projectId) return;
      if ("error" in outcome) {
        setError(outcome.error);
        setPapers([]);
        return;
      }
      setError(null);
      setPapers(outcome.rows);
    }

    void start();
    return () => controller.abort();
  }, [apiBase, bearer, projectId, reloads]);

  async function remove(paperId: string) {
    setConfirming(null);
    setRemoving(paperId);
    setError(null);

    // Leaving the page does not stop a removal, so nothing aborts this
    // signal; only the time limit applies.
    const outcome = await withTimeout<{ done: true } | { error: string }>(
      new AbortController().signal,
      async (signal) => {
        const token = await bearer();
        if (signal.aborted) return null;
        if (!token) return { error: SIGN_IN_FAILED };

        let response: Response;
        try {
          response = await fetch(
            `${apiBase}/api/v1/projects/${projectId}/papers/${paperId}`,
            {
              method: "DELETE",
              headers: { Authorization: `Bearer ${token}` },
              signal,
            },
          );
        } catch {
          return { error: unreachable(apiBase) };
        }

        // A paper that is already gone is simply gone.
        if (!response.ok && response.status !== 404) {
          return { error: messageFor(response.status, apiBase) };
        }
        return { done: true };
      },
    );

    setRemoving(null);
    if (outcome === null) return;
    if ("error" in outcome) {
      setError(outcome.error);
      return;
    }
    setPapers((rows) => (rows ?? []).filter((row) => row.id !== paperId));
  }

  const rows = papers ?? [];
  // A failed load leaves an empty list, which must not be counted as one.
  const loaded = papers !== null && (error === null || rows.length > 0);

  return (
    <>
      {papers === null && error === null && (
        <p role="status" className="text-muted">
          Loading saved papers…
        </p>
      )}

      {error !== null && (
        <Notice
          tone="danger"
          message={error}
          action={
            <Button
              size="sm"
              onClick={() => {
                setError(null);
                setPapers(null);
                setReloads((count) => count + 1);
              }}
            >
              Retry
            </Button>
          }
        />
      )}

      {loaded && (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatTile label="Saved papers" value={rows.length} />
            <StatTile
              label="PDFs attached"
              value={rows.filter((row) => row.has_pdf === true).length}
            />
            <StatTile
              label="Full text ready"
              value={rows.filter((row) => row.status === "ready").length}
            />
            <StatTile label="Being read" value={rows.filter(beingRead).length} />
          </div>

          <Card as="section">
            <CardHeader
              title="Saved papers"
              description={`${rows.length} ${
                rows.length === 1 ? "paper" : "papers"
              } in ${projectName}`}
            />

            {rows.length === 0 && (
              <div className="flex flex-col items-start gap-4 p-5">
                <p>No saved papers yet. Save papers from the Search page.</p>
                <Link href="/search" className={buttonClasses("secondary")}>
                  Find papers
                </Link>
              </div>
            )}

            {rows.length > 0 && (
              <ul className="divide-y divide-line">
                {rows.map((paper) => (
                  <li key={paper.id} className="flex flex-col gap-3 px-5 py-4">
                    <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between md:gap-6">
                      <div className="flex min-w-0 flex-col gap-1">
                        <h3 className="text-base font-semibold break-words text-ink">
                          <Link
                            href={`/papers/${projectId}/${paper.id}`}
                            className="hover:underline"
                          >
                            {paper.title}
                          </Link>
                        </h3>
                        <p className="text-sm text-muted">
                          {authorLine(paper.authors)}
                        </p>
                        <p className="text-sm text-muted">
                          {paper.year ?? "Year unknown"}
                          {" · "}
                          {paper.venue ?? "Venue unknown"}
                        </p>
                        {(paper.open_access === true ||
                          paper.has_pdf === true) && (
                          <div className="mt-1 flex flex-wrap gap-2">
                            {paper.open_access === true && (
                              <Chip>Open access</Chip>
                            )}
                            {paper.has_pdf === true && (
                              <Chip>{pdfWords(paper.pages)}</Chip>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <PaperBadges paper={paper} />
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Remove ${paper.title}`}
                          onClick={() => setConfirming(paper.id)}
                          disabled={removing !== null}
                        >
                          Remove
                        </Button>
                      </div>
                    </div>

                    {confirming === paper.id && (
                      <Notice
                        tone="warning"
                        message={
                          <p>
                            Remove &quot;{paper.title}&quot; from this project?
                            The paper stays available in search.
                          </p>
                        }
                        action={
                          <div className="flex flex-wrap gap-2">
                            <Button
                              variant="danger"
                              size="sm"
                              onClick={() => void remove(paper.id)}
                              disabled={removing !== null}
                            >
                              Yes, remove it
                            </Button>
                            <Button
                              size="sm"
                              onClick={() => setConfirming(null)}
                            >
                              Keep it
                            </Button>
                          </div>
                        }
                      />
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
    </>
  );
}
