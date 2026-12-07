"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import PaperSummary from "@/components/paper-summary";
import PaperUpload from "@/components/paper-upload";
import {
  accessLine,
  authorLine,
  citationLine,
  fieldLine,
  foundInLinks,
  kindLine,
  languageLine,
  safeUrl,
} from "@/components/search-results";
import {
  problemFrom,
  UNREACHABLE,
  UNREADABLE,
  type SummarizerStatus,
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

function signInFailed(): string {
  return "Your sign-in was not accepted. Please sign in again.";
}

function serviceDown(): string {
  return "The sign-in service is unavailable. Please try again in a moment.";
}

function unreachable(apiBase: string): string {
  return `Could not reach the server at ${apiBase}. Is the backend running?`;
}

function messageFor(statusCode: number, apiBase: string): string {
  if (statusCode === 401) return signInFailed();
  if (statusCode === 503) return serviceDown();
  if (statusCode === 403) {
    return "Your account is being deleted, so saved papers are unavailable.";
  }
  if (statusCode === 404) return "That project could not be found.";
  return `Something went wrong (HTTP ${statusCode}). The server is at ${apiBase}.`;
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
  const { getToken } = useAuth();

  const [papers, setPapers] = useState<SavedPaper[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const [removing, setRemoving] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  // What the summarizer can do, asked once for the whole list rather
  // than once per card.
  const [summarizer, setSummarizer] = useState<SummarizerStatus | null>(null);
  const [summarizerProblem, setSummarizerProblem] = useState<string | null>(
    null,
  );

  const abortRef = useRef<AbortController | null>(null);
  // The project a reply belongs to, so a late answer for the project the
  // reader has just left cannot replace the new list.
  const wantedRef = useRef(projectId);

  useEffect(() => {
    const aborts = abortRef;
    return () => aborts.current?.abort();
  }, []);

  const token = useCallback(async (): Promise<string | null> => {
    try {
      return await getToken();
    } catch {
      // Never surface or log the token or the underlying error.
      return null;
    }
  }, [getToken]);

  const fetchPapers = useCallback(
    async (
      wanted: string,
      signal: AbortSignal,
    ): Promise<{ rows: SavedPaper[] } | { error: string } | null> => {
      const bearer = await token();
      if (signal.aborted) return null;
      if (!bearer) return { error: signInFailed() };

      let response: Response;
      try {
        response = await fetch(
          `${apiBase}/api/v1/projects/${wanted}/papers`,
          {
            method: "GET",
            headers: { Authorization: `Bearer ${bearer}` },
            signal,
          },
        );
      } catch (caught) {
        if (signal.aborted || (caught as Error)?.name === "AbortError") {
          return null;
        }
        return { error: unreachable(apiBase) };
      }

      if (signal.aborted) return null;
      if (!response.ok) return { error: messageFor(response.status, apiBase) };

      try {
        const rows = (await response.json()) as SavedPaper[];
        if (signal.aborted) return null;
        return { rows };
      } catch {
        if (signal.aborted) return null;
        return { error: "The server sent a response we could not read." };
      }
    },
    [apiBase, token],
  );

  useEffect(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    wantedRef.current = projectId;

    async function start() {
      const outcome = await fetchPapers(projectId, controller.signal);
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
  }, [fetchPapers, projectId, reloads]);

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;

    async function readStatus() {
      const bearer = await token();
      if (signal.aborted) return;
      if (!bearer) {
        setSummarizerProblem(signInFailed());
        return;
      }

      let response: Response;
      try {
        response = await fetch(`${apiBase}/api/v1/summarizer/status`, {
          method: "GET",
          headers: { Authorization: `Bearer ${bearer}` },
          signal,
        });
      } catch (caught) {
        if (signal.aborted || (caught as Error)?.name === "AbortError") return;
        setSummarizerProblem(UNREACHABLE);
        return;
      }
      if (signal.aborted) return;

      if (!response.ok) {
        const refused = await problemFrom(response);
        if (signal.aborted) return;
        setSummarizerProblem(refused.message);
        return;
      }

      try {
        const read = (await response.json()) as SummarizerStatus;
        if (signal.aborted) return;
        setSummarizer(read);
        setSummarizerProblem(null);
      } catch {
        if (signal.aborted) return;
        setSummarizerProblem(UNREADABLE);
      }
    }

    void readStatus();
    return () => controller.abort();
  }, [apiBase, token]);

  // Read the list again without emptying it first, so a card that has
  // just finished its work keeps its place on the page.
  const refresh = useCallback(() => {
    setReloads((count) => count + 1);
  }, []);

  async function remove(paperId: string) {
    setConfirming(null);
    setRemoving(paperId);
    setError(null);

    const bearer = await token();
    if (!bearer) {
      setRemoving(null);
      setError(signInFailed());
      return;
    }

    let response: Response;
    try {
      response = await fetch(
        `${apiBase}/api/v1/projects/${projectId}/papers/${paperId}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${bearer}` },
        },
      );
    } catch {
      setRemoving(null);
      setError(unreachable(apiBase));
      return;
    }

    setRemoving(null);

    // A paper that is already gone is simply gone.
    if (!response.ok && response.status !== 404) {
      setError(messageFor(response.status, apiBase));
      return;
    }

    setPapers((rows) => (rows ?? []).filter((row) => row.id !== paperId));
  }

  const rows = papers ?? [];
  const pending = rows.find((row) => row.id === confirming);

  return (
    <div className="flex flex-col gap-3">
      <h3 className="font-medium">Saved papers in {projectName}</h3>

      {papers === null && error === null && <p>Loading saved papers…</p>}

      {error !== null && (
        <div className="flex flex-col gap-2 border border-black p-3">
          <p>{error}</p>
          <div>
            <button
              type="button"
              onClick={() => {
                setError(null);
                setPapers(null);
                setReloads((count) => count + 1);
              }}
              className="border border-black bg-white px-4 py-1"
            >
              Retry
            </button>
          </div>
        </div>
      )}

      {papers !== null && error === null && (
        <p>
          {rows.length} {rows.length === 1 ? "paper" : "papers"}
        </p>
      )}

      {papers !== null && error === null && rows.length === 0 && (
        <p>No saved papers yet. Save papers from the Search page.</p>
      )}

      {pending !== undefined && (
        <div className="flex flex-col gap-2 border border-black p-3">
          <p>
            Remove &quot;{pending.title}&quot; from this project? The paper
            stays available in search.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void remove(pending.id)}
              disabled={removing !== null}
              className="border border-black bg-black px-4 py-1 text-white disabled:bg-white disabled:text-black"
            >
              Yes, remove it
            </button>
            <button
              type="button"
              onClick={() => setConfirming(null)}
              className="border border-black bg-white px-4 py-1"
            >
              Keep it
            </button>
          </div>
        </div>
      )}

      {rows.length > 0 && (
        <ul className="flex flex-col gap-3">
          {rows.map((paper) => {
            const link = safeUrl(paper.url);
            const pdf = safeUrl(paper.pdf_url);
            return (
              <li key={paper.id} className="border border-black p-3">
                <h4 className="font-medium">
                  {link ? (
                    <a
                      href={link}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline"
                    >
                      {paper.title}
                    </a>
                  ) : (
                    paper.title
                  )}
                </h4>

                <p className="text-sm">{authorLine(paper.authors)}</p>

                <p className="text-sm">
                  {paper.year === null ? "Year unknown" : paper.year}
                  {" · "}
                  {paper.venue ?? "Venue unknown"}
                </p>

                {/* The same wording as a search result card, from the same
                    helpers, so "unknown" reads identically on both pages. */}
                <p className="text-sm">
                  {kindLine(paper.kinds)}
                  {" · "}
                  {fieldLine(paper.field_tags)}
                  {" · "}
                  {languageLine(paper.language)}
                </p>

                <p className="text-sm">
                  {citationLine(paper)}
                  {" · "}
                  {accessLine(paper.open_access)}
                  {" · "}
                  {pdf ? (
                    <a
                      href={pdf}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline"
                    >
                      PDF
                    </a>
                  ) : (
                    "PDF: unknown"
                  )}
                </p>

                <p className="text-sm">
                  Found in:{" "}
                  {foundInLinks(paper.sources).map((entry, index) => (
                    <span key={entry.key}>
                      {index > 0 && ", "}
                      {entry.href ? (
                        <a
                          href={entry.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="underline"
                        >
                          {entry.name}
                        </a>
                      ) : (
                        entry.name
                      )}
                    </span>
                  ))}
                </p>

                <p className="text-sm">
                  {STATUS_LABELS.get(paper.status) ?? paper.status}
                </p>

                <div className="mt-2">
                  <button
                    type="button"
                    onClick={() => setConfirming(paper.id)}
                    disabled={removing !== null}
                    className="border border-black bg-white px-4 py-1 disabled:text-black"
                  >
                    Remove
                  </button>
                </div>

                <PaperUpload
                  apiBase={apiBase}
                  projectId={projectId}
                  paperId={paper.id}
                  hasPdf={paper.has_pdf === true}
                  pages={paper.pages ?? null}
                  latestJobState={paper.latest_job_state ?? null}
                  onChanged={refresh}
                />

                <PaperSummary
                  apiBase={apiBase}
                  projectId={projectId}
                  paperId={paper.id}
                  paperStatus={paper.status}
                  hasAbstract={(paper.abstract ?? "").trim() !== ""}
                  summarizer={summarizer}
                  summarizerProblem={summarizerProblem}
                />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
