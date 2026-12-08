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
      <Page>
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
    <Page>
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
        <p role="status" className="text-muted">
          Loading the paper…
        </p>
      )}

      {paper && (
        <>
          <Heading paper={paper} projectId={projectId} />

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <div className="flex min-w-0 flex-col gap-6 lg:col-span-2">
              <Card as="section">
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

              <Card as="section">
                <CardHeader title="Abstract" />
                <div className="p-5">
                  {(paper.abstract ?? "").trim() !== "" ? (
                    <p className="break-words whitespace-pre-wrap">
                      <ScienceText text={paper.abstract ?? ""} />
                    </p>
                  ) : (
                    <p className="text-muted">No abstract available.</p>
                  )}
                </div>
              </Card>
            </div>

            <div className="flex min-w-0 flex-col gap-6">
              <Card as="section">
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

              <Card as="section">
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
        actions={
          <>
            {link && <OutsideButton href={link}>Source page</OutsideButton>}
            {pdf && <OutsideButton href={pdf}>PDF link</OutsideButton>}
            <Button
              ref={removeButton}
              variant="ghost"
              aria-expanded={confirming}
              onClick={() => setConfirming(true)}
            >
              Remove from project
            </Button>
          </>
        }
      />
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
      <PaperBadges paper={paper} />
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
      className={buttonClasses("secondary")}
    >
      {children}
    </a>
  );
}

const NOT_KNOWN = "Not known";

function Details({ paper }: { paper: SavedPaper }) {
  const found = foundInLinks(paper.sources);
  const citations = citationWords(paper);

  const rows: [string, React.ReactNode][] = [
    ["Type", kindWords(paper.kinds) ?? NOT_KNOWN],
    ["Field", fieldWords(paper.field_tags) ?? NOT_KNOWN],
    ["Language", languageWords(paper.language) ?? NOT_KNOWN],
    [
      "Citations",
      citations === null ? NOT_KNOWN : `${citations}${citationSource(paper)}`,
    ],
    [
      "Open access",
      paper.open_access === null ? NOT_KNOWN : paper.open_access ? "Yes" : "No",
    ],
    ["DOI", paper.doi ?? NOT_KNOWN],
    ["arXiv ID", paper.arxiv_id ?? NOT_KNOWN],
    [
      "Found in",
      found.length === 0
        ? NOT_KNOWN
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
    ],
    ["Saved on", formatDate(paper.created_at)],
  ];

  return (
    <dl className="flex flex-col gap-3 p-5">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt className={labelClass}>{label}</dt>
          <dd className="break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
