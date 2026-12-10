"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import PaperSummary from "@/components/paper-summary";
import PaperUpload from "@/components/paper-upload";
import { useProjects } from "@/components/projects-provider";
import {
  fetchSavedPapers,
  PaperBadges,
  RemoveConfirm,
  removeSavedPaper,
  type SavedPaper,
} from "@/components/saved-papers";
import { ScienceText } from "@/components/science-text";
import {
  arrivalStyle,
  authorLine,
  citationSource,
  citationWords,
  fieldWords,
  foundInLinks,
  kindWords,
  languageWords,
  safeUrl,
} from "@/components/search-results";
import { Button, buttonClasses } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { labelClass } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import {
  fetchSummarizerStatus,
  useBearer,
  type SummarizerStatus,
} from "@/lib/paper-api";
import { formatDate, venueName } from "@/lib/text";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8000";

export default function PaperPageView() {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const { projectId, paperId } = useParams<{
    projectId: string;
    paperId: string;
  }>();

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

  // Keyed by user and paper, so nothing carries over between either.
  return (
    <PaperView
      key={`${userId}:${projectId}:${paperId}`}
      projectId={projectId}
      paperId={paperId}
    />
  );
}

function PaperView({
  projectId,
  paperId,
}: {
  projectId: string;
  paperId: string;
}) {
  const bearer = useBearer();
  const { status, projects, activeId, setActive } = useProjects();

  // Undefined until the list has been read; null when it is not in there.
  const [paper, setPaper] = useState<SavedPaper | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);

  const [summarizer, setSummarizer] = useState<SummarizerStatus | null>(null);
  const [summarizerProblem, setSummarizerProblem] = useState<string | null>(
    null,
  );

  // Opening a paper makes its project the active one, once. Doing it on
  // every change would undo the reader's own choice in the top bar, and
  // two tabs on different projects would switch each other for ever.
  const aligned = useRef(false);
  useEffect(() => {
    if (aligned.current || status !== "ready") return;
    aligned.current = true;
    if (
      activeId !== projectId &&
      projects.some((project) => project.id === projectId)
    ) {
      setActive(projectId);
    }
  }, [status, projects, activeId, projectId, setActive]);

  // Deleting the project from the top bar takes its papers with it.
  const listed = projects.some((project) => project.id === projectId);
  const [wasListed, setWasListed] = useState(false);
  if (listed && !wasListed) setWasListed(true);
  const missing =
    paper === null || (wasListed && status === "ready" && !listed);

  const title = missing ? "Paper not found" : paper?.title;
  useEffect(() => {
    if (title) document.title = `${title} · Scholix`;
  }, [title]);

  // A reload keeps the paper on screen, so work being followed in the
  // cards below is not interrupted.
  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      const outcome = await fetchSavedPapers(
        API,
        bearer,
        projectId,
        controller.signal,
      );
      if (outcome === null || controller.signal.aborted) return;
      if ("error" in outcome) {
        if ("missing" in outcome && outcome.missing) {
          setError(null);
          setPaper(null);
          return;
        }
        setError(outcome.error);
        return;
      }
      setError(null);
      setPaper(outcome.rows.find((row) => row.id === paperId) ?? null);
    }

    void load();
    return () => controller.abort();
  }, [bearer, projectId, paperId, reloads]);

  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      const outcome = await fetchSummarizerStatus(
        API,
        bearer,
        controller.signal,
      );
      if (outcome === null || controller.signal.aborted) return;
      if ("error" in outcome) {
        setSummarizerProblem(outcome.error);
        return;
      }
      setSummarizer(outcome.status);
      setSummarizerProblem(null);
    }

    void load();
    return () => controller.abort();
  }, [bearer]);

  const refresh = useCallback(() => setReloads((count) => count + 1), []);

  if (missing) {
    return (
      <Page wide>
        <PageHeader
          title="Paper not found"
          description="This paper isn't in your library."
        />
        <div>
          <Link href="/" className={buttonClasses("secondary")}>
            Back to Library
          </Link>
        </div>
      </Page>
    );
  }

  return (
    <Page wide>
      <div>
        <Link
          href="/"
          className="inline-flex min-h-11 items-center gap-2 font-medium text-primary hover:underline"
        >
          <svg
            aria-hidden="true"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M19 12H5m6-6-6 6 6 6" />
          </svg>
          Back to Library
        </Link>
      </div>

      {error !== null && (
        <Notice
          tone="danger"
          message={error}
          action={
            <Button
              size="sm"
              onClick={() => {
                setError(null);
                refresh();
              }}
            >
              Retry
            </Button>
          }
        />
      )}

      {paper === undefined && error === null && (
        // The heading, then the two columns the paper fills.
        <div role="status" className="flex flex-col gap-6">
          <span className="sr-only">Loading the paper…</span>
          <div className="flex flex-col gap-3">
            <Skeleton className="h-8 w-3/4" />
            <Skeleton className="h-5 w-1/2" />
          </div>
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <div className="rounded-xl border border-line bg-card lg:col-span-2">
              <div className="border-b border-line px-5 py-4">
                <Skeleton className="h-5 w-24" />
              </div>
              <div className="flex flex-col gap-2 p-5">
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-5/6" />
                <Skeleton className="h-4 w-2/3" />
              </div>
            </div>
            <div className="rounded-xl border border-line bg-card">
              <div className="border-b border-line px-5 py-4">
                <Skeleton className="h-5 w-20" />
              </div>
              <div className="flex flex-col gap-3 p-5">
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-24 w-full rounded-xl" />
              </div>
            </div>
          </div>
        </div>
      )}

      {paper && (
        <>
          <Heading paper={paper} projectId={projectId} />

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <div className="flex min-w-0 flex-col gap-6 lg:col-span-2">
              <Card
                as="section"
                className="app-fade-up"
                style={arrivalStyle(0)}
              >
                <CardHeader title="Summary" />
                <div className="p-5">
                  <PaperSummary
                    apiBase={API}
                    projectId={projectId}
                    paperId={paper.id}
                    paperStatus={paper.status}
                    hasAbstract={(paper.abstract ?? "").trim() !== ""}
                    summarizer={summarizer}
                    summarizerProblem={summarizerProblem}
                  />
                </div>
              </Card>

              <Card
                as="section"
                className="app-fade-up"
                style={arrivalStyle(1)}
              >
                <CardHeader title="Abstract" />
                <div className="p-5">
                  {(paper.abstract ?? "").trim() !== "" ? (
                    // About 70 characters a line, for easier reading.
                    <p className="max-w-[70ch] break-words whitespace-pre-wrap">
                      <ScienceText text={paper.abstract ?? ""} />
                    </p>
                  ) : (
                    <p className="text-muted">No abstract available.</p>
                  )}
                </div>
              </Card>
            </div>

            {/* From lg up, on a window at least 900px tall, this column
                stays in view while the summary is read. It never scrolls
                on its own; anywhere else it flows with the page. */}
            <div className="flex min-w-0 flex-col gap-6 [@media(min-width:64rem)_and_(min-height:900px)]:sticky [@media(min-width:64rem)_and_(min-height:900px)]:top-20 [@media(min-width:64rem)_and_(min-height:900px)]:self-start">
              <Card
                as="section"
                className="app-fade-up"
                style={arrivalStyle(2)}
              >
                <CardHeader title="Full text" />
                <div className="p-5">
                  <PaperUpload
                    apiBase={API}
                    projectId={projectId}
                    paperId={paper.id}
                    hasPdf={paper.has_pdf === true}
                    pages={paper.pages ?? null}
                    latestJobState={paper.latest_job_state ?? null}
                    onChanged={refresh}
                  />
                </div>
              </Card>

              <Card
                as="section"
                className="app-fade-up"
                style={arrivalStyle(3)}
              >
                <CardHeader title="Details" />
                <Details paper={paper} />
              </Card>
            </div>
          </div>
        </>
      )}
    </Page>
  );
}

function Heading({
  paper,
  projectId,
}: {
  paper: SavedPaper;
  projectId: string;
}) {
  const link = safeUrl(paper.url);
  const pdf = safeUrl(paper.pdf_url);

  const router = useRouter();
  const bearer = useBearer();
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const removeButton = useRef<HTMLButtonElement | null>(null);

  // A removal can finish after the reader has gone to another page, which
  // must not be taken away from them.
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  async function remove() {
    setRemoving(true);
    setError(null);
    const failed = await removeSavedPaper(API, bearer, projectId, paper.id);
    if (!here.current) return;
    if (failed !== null) {
      setRemoving(false);
      setError(failed);
      return;
    }
    // Replaced, so Back does not lead to a paper that is gone.
    router.replace("/");
  }

  return (
    <div className="flex flex-col gap-3">
      <PageHeader
        title={paper.title}
        description={[
          authorLine(paper.authors),
          paper.year,
          paper.venue ? venueName(paper.venue) : null,
        ]
          .filter((part) => part !== null)
          .join(" · ")}
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PaperBadges paper={paper} />
        <div className="flex flex-wrap items-center gap-2">
          {link && <OutsideButton href={link}>Source page</OutsideButton>}
          {pdf && <OutsideButton href={pdf}>PDF link</OutsideButton>}
          {/* Important marks so the quiet grey beats the ghost variant's
              own text colour. */}
          <Button
            ref={removeButton}
            variant="ghost"
            size="sm"
            aria-expanded={confirming}
            onClick={() => setConfirming(true)}
            className="text-muted! not-disabled:hover:text-danger-text!"
          >
            <svg
              aria-hidden="true"
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M3 6h18" />
              <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
              <path d="M10 11v6" />
              <path d="M14 11v6" />
            </svg>
            Remove from project
          </Button>
        </div>
      </div>
      {confirming && (
        <RemoveConfirm
          title={paper.title}
          removing={removing}
          onRemove={() => void remove()}
          onKeep={() => {
            setConfirming(false);
            setError(null);
            removeButton.current?.focus();
          }}
        />
      )}
      {error !== null && <Notice tone="danger" message={error} />}
    </div>
  );
}

function OutsideButton({
  href,
  children,
}: {
  href: string;
  children: React.ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={buttonClasses("secondary", "sm")}
    >
      {children}
      <svg
        aria-hidden="true"
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
        <path d="M15 3h6v6" />
        <path d="M10 14 21 3" />
      </svg>
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

/**
 * Each detail as its label, the name it goes by in the "Not known" line,
 * and its value, or null when the sources did not give one.
 */
type DetailRow = {
  label: string;
  missingName: string;
  value: React.ReactNode | null;
};

function Details({ paper }: { paper: SavedPaper }) {
  const found = foundInLinks(paper.sources);
  const citations = citationWords(paper);

  const rows: DetailRow[] = [
    { label: "Type", missingName: "type", value: kindWords(paper.kinds) },
    { label: "Field", missingName: "field", value: fieldWords(paper.field_tags) },
    {
      label: "Language",
      missingName: "language",
      value: languageWords(paper.language),
    },
    {
      label: "Citations",
      missingName: "citations",
      value: citations === null ? null : `${citations}${citationSource(paper)}`,
    },
    {
      label: "Open access",
      missingName: "open access",
      value:
        paper.open_access === null ? null : paper.open_access ? "Yes" : "No",
    },
    { label: "DOI", missingName: "DOI", value: paper.doi || null },
    { label: "arXiv ID", missingName: "arXiv ID", value: paper.arxiv_id || null },
    {
      label: "Found in",
      missingName: "where it was found",
      value:
        found.length === 0
          ? null
          : found.map((entry, index) => (
              <span key={entry.key}>
                {index > 0 && ", "}
                {entry.href ? (
                  <a
                    href={entry.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary underline"
                  >
                    {entry.name}
                  </a>
                ) : (
                  entry.name
                )}
              </span>
            )),
    },
    {
      label: "Saved on",
      missingName: "date saved",
      value: formatDate(paper.created_at),
    },
  ];

  const known = rows.filter((row) => row.value !== null && row.value !== "");
  const missing = rows.filter((row) => row.value === null || row.value === "");

  return (
    <div className="flex flex-col gap-3 p-5">
      <dl className="flex flex-col gap-3">
        {known.map((row) => (
          <div key={row.label}>
            <dt className={labelClass}>{row.label}</dt>
            <dd className="break-words">{row.value}</dd>
          </div>
        ))}
      </dl>
      {/* Gathered on one line, rather than a row of "Not known" each. */}
      {missing.length > 0 && (
        <p className="text-sm text-muted">
          Not known: {missing.map((row) => row.missingName).join(", ")}
        </p>
      )}
    </div>
  );
}
