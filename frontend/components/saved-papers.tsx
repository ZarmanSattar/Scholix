"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { authorLine, YearVenue } from "@/components/search-results";
import { Button, buttonClasses } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { inputClass, labelClass, selectClass } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { moveFocus } from "@/lib/focus";
import {
  isActive,
  SERVICE_DOWN,
  SIGN_IN_FAILED,
  SOMETHING_WRONG,
  UNREACHABLE,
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
  // One entry per summary level the paper has, in level order. Missing
  // from an older server, which reads as "no summaries".
  summaries?: { level: string; current: boolean }[];
};

// The same names the paper page uses for each summary level.
const LEVEL_LABELS = new Map<string, string>([
  ["tldr", "TLDR"],
  ["overview", "Overview"],
  ["structured", "Structured"],
]);

/** One plain chip per summary level, saying whether it is up to date. */
function SummaryChips({
  summaries,
}: {
  summaries: SavedPaper["summaries"];
}) {
  if (!summaries || summaries.length === 0) return null;
  return (
    <div className="mt-1 flex flex-wrap gap-2">
      {summaries.map((entry) => (
        <StatusBadge
          key={entry.level}
          tone={entry.current ? "success" : "warning"}
        >
          {`${LEVEL_LABELS.get(entry.level) ?? entry.level} · ${
            entry.current ? "up to date" : "out of date"
          }`}
        </StatusBadge>
      ))}
    </div>
  );
}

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

function messageFor(statusCode: number): string {
  if (statusCode === 401) return SIGN_IN_FAILED;
  if (statusCode === 503) return SERVICE_DOWN;
  if (statusCode === 403) {
    return "Your account is being deleted, so saved papers are unavailable.";
  }
  if (statusCode === 404) return "That project could not be found.";
  return SOMETHING_WRONG;
}

/** `missing` means the address does not lead to one of the reader's projects. */
type PapersOutcome =
  | { rows: SavedPaper[] }
  | { error: string; missing?: boolean };

/** Read one project's papers. Returns null if aborted. */
export function fetchSavedPapers(
  apiBase: string,
  bearer: () => Promise<string | null>,
  projectId: string,
  outer: AbortSignal,
): Promise<PapersOutcome | null> {
  return withTimeout<PapersOutcome>(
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
        return { error: UNREACHABLE };
      }
      if (signal.aborted) return null;
      if (!response.ok) {
        return {
          error: messageFor(response.status),
          missing: response.status === 404 || response.status === 422,
        };
      }

      try {
        return { rows: (await response.json()) as SavedPaper[] };
      } catch {
        return signal.aborted ? null : { error: UNREADABLE };
      }
    },
  );
}

/**
 * Remove one paper. Returns an error to show, or null once it is gone.
 *
 * Leaving the page does not stop a removal, so only the time limit does.
 */
export async function removeSavedPaper(
  apiBase: string,
  bearer: () => Promise<string | null>,
  projectId: string,
  paperId: string,
): Promise<string | null> {
  const outcome = await withTimeout<{ error: string | null }>(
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
        return { error: UNREACHABLE };
      }

      // A paper that is already gone is simply gone.
      return {
        error:
          response.ok || response.status === 404
            ? null
            : messageFor(response.status),
      };
    },
  );
  return outcome?.error ?? null;
}

/** The question asked before a paper is removed. */
export function RemoveConfirm({
  title,
  removing,
  onRemove,
  onKeep,
}: {
  title: string;
  removing: boolean;
  onRemove: () => void;
  onKeep: () => void;
}) {
  // Marked busy rather than disabled while removing, because a disabled
  // button would drop the keyboard on to nothing.
  return (
    <Notice
      tone="warning"
      message={
        <p className="break-words">
          Remove “{title}”? Its PDF and summaries are deleted too.
        </p>
      }
      action={
        <div className="flex flex-wrap gap-2">
          <Button
            variant="danger"
            size="sm"
            aria-disabled={removing}
            onClick={() => {
              if (!removing) onRemove();
            }}
          >
            {removing ? "Removing…" : "Yes, remove it"}
          </Button>
          <Button
            size="sm"
            aria-disabled={removing}
            onClick={() => {
              if (!removing) onKeep();
            }}
          >
            Keep it
          </Button>
        </div>
      }
    />
  );
}

function removeButtonId(paperId: string): string {
  return `remove-${paperId}`;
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

/** Which papers the stat tiles narrow the list to. */
type Show = "all" | "pdf" | "ready" | "reading";

type Sort = "recent" | "title" | "year";

const SORTS: ReadonlyArray<[Sort, string]> = [
  ["recent", "Recently saved"],
  ["title", "Title A–Z"],
  ["year", "Year (newest first)"],
];

const SHOWS: ReadonlyArray<{
  key: Show;
  label: string;
  keep: (paper: SavedPaper) => boolean;
}> = [
  { key: "all", label: "Saved papers", keep: () => true },
  { key: "pdf", label: "PDFs attached", keep: (row) => row.has_pdf === true },
  { key: "ready", label: "Full text ready", keep: (row) => row.status === "ready" },
  { key: "reading", label: "Reading now", keep: beingRead },
];

/** Whether every word typed appears in the title or the authors. */
function matches(paper: SavedPaper, typed: string): boolean {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = `${paper.title} ${paper.authors.join(" ")}`.toLowerCase();
  return words.every((word) => text.includes(word));
}

function savedTime(paper: SavedPaper): number {
  const time = Date.parse(paper.created_at);
  return Number.isNaN(time) ? 0 : time;
}

function sortPapers(rows: SavedPaper[], sort: Sort): SavedPaper[] {
  const copy = [...rows];
  if (sort === "title") {
    copy.sort((left, right) =>
      left.title.localeCompare(right.title, undefined, { sensitivity: "base" }),
    );
  } else if (sort === "year") {
    // Papers with no year go last.
    copy.sort(
      (left, right) =>
        (right.year ?? Number.NEGATIVE_INFINITY) -
        (left.year ?? Number.NEGATIVE_INFINITY),
    );
  } else {
    copy.sort((left, right) => savedTime(right) - savedTime(left));
  }
  return copy;
}

/**
 * A stat tile that is also a filter. It looks like the other tiles, and
 * the chosen one is marked by a border and tint as well as aria-pressed.
 */
function FilterTile({
  label,
  value,
  pressed,
  onPress,
}: {
  label: string;
  value: number;
  pressed: boolean;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onPress}
      className={`cursor-pointer rounded-xl border px-5 py-4 text-left ${
        pressed
          ? "border-primary bg-tint/40 ring-1 ring-primary"
          : "border-line bg-card hover:bg-page"
      }`}
    >
      <span className="block text-sm text-muted">{label}</span>
      <span className="block text-[28px] leading-tight font-bold text-ink">
        {value}
      </span>
    </button>
  );
}

export default function SavedPapers({
  apiBase,
  projectId,
}: {
  apiBase: string;
  projectId: string;
}) {
  const bearer = useBearer();

  const [papers, setPapers] = useState<SavedPaper[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const [removing, setRemoving] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  // Narrowing and ordering happen here only: nothing is asked of the server.
  const [typed, setTyped] = useState("");
  const [sort, setSort] = useState<Sort>("recent");
  const [show, setShow] = useState<Show>("all");

  const rows = papers ?? [];
  const keep = SHOWS.find((entry) => entry.key === show)?.keep ?? (() => true);
  const visible = sortPapers(
    rows.filter((row) => keep(row) && matches(row, typed)),
    sort,
  );
  const narrowed = show !== "all" || typed.trim() !== "";

  const list = useRef<HTMLUListElement | null>(null);
  const heading = useRef<HTMLSpanElement | null>(null);
  const searchBox = useRef<HTMLInputElement | null>(null);
  // Where the keyboard goes once the question is off the screen: a paper's
  // Remove button, or the list heading for null.
  const focusNext = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const next = focusNext.current;
    if (next === undefined) return;
    focusNext.current = undefined;
    const button =
      next === null ? null : document.getElementById(removeButtonId(next));
    moveFocus(button ?? heading.current, list.current);
  });

  /** The paper in the row below this one on screen, if there is one. */
  function rowBelow(paperId: string): string | null {
    const index = visible.findIndex((row) => row.id === paperId);
    return visible[index + 1]?.id ?? null;
  }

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
    setRemoving(paperId);
    setError(null);

    const failed = await removeSavedPaper(apiBase, bearer, projectId, paperId);

    setRemoving(null);
    if (failed !== null) {
      setError(failed);
      return;
    }
    focusNext.current = rowBelow(paperId);
    setConfirming(null);
    setPapers((rows) => (rows ?? []).filter((row) => row.id !== paperId));
  }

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
          {/* Each tile shows only its papers; pressing the chosen one again
              goes back to all of them. */}
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {SHOWS.map((entry) => (
              <FilterTile
                key={entry.key}
                label={entry.label}
                value={rows.filter(entry.keep).length}
                pressed={show === entry.key}
                onPress={() =>
                  setShow(show === entry.key ? "all" : entry.key)
                }
              />
            ))}
          </div>

          <Card as="section">
            <CardHeader
              title={
                <span ref={heading} tabIndex={-1}>
                  Papers
                </span>
              }
            />

            {rows.length === 0 && (
              <div className="flex flex-col items-start gap-4 p-5">
                <p>
                  No papers in this project yet. Find some and save them
                  here.
                </p>
                <Link href="/search" className={buttonClasses("primary")}>
                  Find papers
                </Link>
              </div>
            )}

            {rows.length > 0 && (
              <div className="flex flex-col gap-3 border-b border-line px-5 py-4">
                <div className="flex flex-wrap items-end gap-3">
                  <label className="flex min-w-0 flex-1 basis-60 flex-col gap-1.5">
                    <span className={labelClass}>Search your papers</span>
                    <input
                      ref={searchBox}
                      type="search"
                      value={typed}
                      placeholder="Title or author"
                      onChange={(event) => setTyped(event.target.value)}
                      className={inputClass}
                    />
                  </label>
                  <label className="flex flex-col gap-1.5">
                    <span className={labelClass}>Sort by</span>
                    <select
                      value={sort}
                      onChange={(event) => setSort(event.target.value as Sort)}
                      className={`${selectClass} w-auto!`}
                    >
                      {SORTS.map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {/* Said aloud as the list narrows, since typing gives no
                    other sign of it. */}
                <p className="text-sm text-muted" aria-live="polite">
                  {narrowed
                    ? `Showing ${visible.length} of ${rows.length}`
                    : `${rows.length} ${rows.length === 1 ? "paper" : "papers"}`}
                </p>
              </div>
            )}

            {rows.length > 0 && visible.length === 0 && (
              <div className="flex flex-wrap items-center gap-3 p-5">
                <p>No papers match.</p>
                <Button
                  onClick={() => {
                    setTyped("");
                    setShow("all");
                    // This button goes away, so the keyboard goes back to
                    // the search box.
                    searchBox.current?.focus();
                  }}
                >
                  Clear
                </Button>
              </div>
            )}

            {visible.length > 0 && (
              <ul ref={list} className="divide-y divide-line">
                {visible.map((paper) => (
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
                        <YearVenue year={paper.year} venue={paper.venue} />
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
                        <SummaryChips summaries={paper.summaries} />
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <PaperBadges paper={paper} />
                        <Button
                          id={removeButtonId(paper.id)}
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
                      <RemoveConfirm
                        title={paper.title}
                        removing={removing === paper.id}
                        onRemove={() => void remove(paper.id)}
                        onKeep={() => {
                          focusNext.current = paper.id;
                          setConfirming(null);
                        }}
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
