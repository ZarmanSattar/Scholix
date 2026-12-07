"use client";

/**
 * The three summaries of one saved paper, and the passages behind them.
 *
 * Nothing is claimed that the server did not say: a field the paper could
 * not support is shown as missing rather than filled in, a summary made
 * from an abstract alone is labelled as one, and every claim's anchors
 * open the stored passage so a reader can check it.
 *
 * The missing-field badges belong to a structured summary and to an
 * abstract-only one. A TLDR and an overview never ask for those four
 * fields, so saying they could not be confirmed would be telling a
 * reader about a question nobody put.
 *
 * All paper text is rendered as plain text. Nothing here sets HTML.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  COMPLETED,
  FAILED,
  CANCELLED,
  isActive,
  jobWords,
  problemFrom,
  textList,
  UNREACHABLE,
  UNREADABLE,
  useBearer,
  useJobWatch,
  wasAborted,
  type Job,
  type Passage,
  type Summary,
  type SummaryAnswer,
  type SummarizerStatus,
} from "@/lib/paper-api";

const FULL_TEXT = "full_text";
const ABSTRACT_ONLY = "abstract_only";

const LEVELS = [
  { key: "tldr", label: "TLDR" },
  { key: "overview", label: "Overview" },
  { key: "structured", label: "Structured" },
] as const;

type Level = (typeof LEVELS)[number]["key"];

const FIELDS: { key: keyof Summary; name: string; label: string }[] = [
  { key: "problem", name: "problem", label: "Problem" },
  { key: "methodology", name: "methodology", label: "Methodology" },
  { key: "results", name: "results", label: "Results" },
  { key: "limitations", name: "limitations", label: "Limitations" },
];

const FIELD_LABELS = new Map<string, string>(
  FIELDS.map((entry) => [entry.name, entry.label]),
);

const ABSTRACT_BADGE = "Abstract only - not the full text";

const ABSTRACT_TLDR_ONLY =
  "Only a TLDR can be made from an abstract. Attach the PDF for an " +
  "overview or a structured summary.";

const NOTHING_TO_SUMMARIZE =
  "There is nothing to summarize yet. Attach a PDF and let it finish " +
  "being read first.";

const FROM_SAVED = "From a saved copy.";

const NOT_CONFIRMED = "Could not be confirmed";
const NOT_IN_PAPER = "Not in this paper";

/**
 * Why one of the four fields is missing.
 *
 * An abstract supports none of them, and a problem or a methodology is
 * only ever shown when a passage backs it up, so a missing one of those
 * is one that could not be confirmed. The other two are simply not in
 * the paper.
 */
function missingWords(name: string, mode: string | null): string {
  if (mode === ABSTRACT_ONLY) return NOT_CONFIRMED;
  if (name === "problem" || name === "methodology") return NOT_CONFIRMED;
  return NOT_IN_PAPER;
}

/** Whether this summary was one the four fields were ever asked for. */
function badgesApply(summary: Summary): boolean {
  return summary.level === "structured" || summary.mode === ABSTRACT_ONLY;
}

/** "Summaries: local" or "Summaries: Groq (backup)", never a setting. */
function providerWords(provider: string): string {
  return provider.toLowerCase().includes("groq") ? "Groq (backup)" : "local";
}

function SummarizerLine({
  status,
  problem,
}: {
  status: SummarizerStatus | null;
  problem: string | null;
}) {
  if (problem !== null) {
    return (
      <p className="text-sm">
        We could not check what the summarizer can do just now. {problem}
      </p>
    );
  }
  if (status === null) {
    return <p className="text-sm">Checking the summarizer…</p>;
  }

  return (
    <div className="flex flex-col gap-1">
      <p className="text-sm">Summaries: {providerWords(status.provider)}</p>
      {!status.parser_reachable && (
        <p className="text-sm">Reading PDFs is unavailable right now.</p>
      )}
      {!status.cache_reachable && (
        <p className="text-sm">
          Saving summaries is unavailable right now, so a summary may have to
          be written again.
        </p>
      )}
    </div>
  );
}

function PassagePanel({
  anchor,
  passage,
  problem,
  onClose,
}: {
  anchor: string;
  passage: Passage | null;
  problem: string | null;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    panel.current?.focus();
  }, [anchor]);

  const where =
    passage === null
      ? null
      : `${passage.section ?? "Section unknown"} · ${
          passage.page === null ? "Page unknown" : `Page ${passage.page}`
        }`;

  return (
    <div
      ref={panel}
      tabIndex={-1}
      role="group"
      aria-label={`Source passage ${anchor}`}
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
      className="mt-2 flex flex-col gap-2 border border-black p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-medium">Source passage {anchor}</p>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close the source passage"
          className="border border-black bg-white px-3 py-1 text-sm"
        >
          Close
        </button>
      </div>

      {problem !== null && <p className="text-sm">{problem}</p>}

      {problem === null && passage === null && (
        <p className="text-sm">Loading the passage…</p>
      )}

      {passage !== null && (
        <>
          {where !== null && <p className="text-sm">{where}</p>}
          {passage.superseded && (
            <p className="text-sm">
              This passage comes from an earlier reading of the PDF.
            </p>
          )}
          <p className="text-sm whitespace-pre-wrap">{passage.text}</p>
        </>
      )}
    </div>
  );
}

function SummaryBody({
  summary,
  mode,
  fromSaved,
  openAnchor,
}: {
  summary: Summary;
  mode: string | null;
  fromSaved: boolean;
  openAnchor: (anchor: string) => void;
}) {
  // Only shown where the four fields were actually asked for.
  const missing = badgesApply(summary)
    ? textList(summary.incomplete_fields)
    : [];
  const anchors = textList(summary.source_anchors);
  const structured = summary.level === "structured";

  return (
    <div className="mt-2 flex flex-col gap-2 border border-black p-3">
      <div className="flex flex-wrap items-center gap-2">
        {summary.mode === ABSTRACT_ONLY && (
          <span className="border border-black px-2 py-0.5 text-sm">
            {ABSTRACT_BADGE}
          </span>
        )}
        {summary.provider === "groq" && (
          <span className="border border-black px-2 py-0.5 text-sm">
            Groq (backup)
          </span>
        )}
        {fromSaved && <span className="text-sm">{FROM_SAVED}</span>}
      </div>

      <p className="text-sm whitespace-pre-wrap">{summary.summary_text}</p>

      {structured &&
        FIELDS.map((entry) => {
          const value = summary[entry.key];
          if (typeof value !== "string" || value.trim() === "") return null;
          return (
            <div key={entry.name} className="text-sm">
              <p className="font-medium">{entry.label}</p>
              <p className="whitespace-pre-wrap">{value}</p>
            </div>
          );
        })}

      {missing.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {missing.map((name) => (
            <li
              key={name}
              className="border border-black px-2 py-0.5 text-sm"
            >
              {FIELD_LABELS.get(name) ?? name}: {missingWords(name, mode)}
            </li>
          ))}
        </ul>
      )}

      {anchors.length > 0 && (
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium">Source passages</p>
          <ul className="flex flex-wrap gap-2">
            {anchors.map((anchor) => (
              <li key={anchor}>
                <button
                  type="button"
                  onClick={() => openAnchor(anchor)}
                  aria-label={`Open source passage ${anchor}`}
                  className="border border-black bg-white px-2 py-0.5 text-sm"
                >
                  {anchor}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="text-sm">
        Written by {summary.provider}, model {summary.model}
      </p>
    </div>
  );
}

export default function PaperSummary({
  apiBase,
  projectId,
  paperId,
  paperStatus,
  hasAbstract,
  summarizer,
  summarizerProblem,
}: {
  apiBase: string;
  projectId: string;
  paperId: string;
  paperStatus: string;
  hasAbstract: boolean;
  summarizer: SummarizerStatus | null;
  summarizerProblem: string | null;
}) {
  const bearer = useBearer();

  const [open, setOpen] = useState(false);
  const [listState, setListState] = useState<
    "idle" | "loading" | "ready" | "error"
  >("idle");
  const [listProblem, setListProblem] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);

  const [summaries, setSummaries] = useState<Record<string, Summary>>({});
  // Which levels were handed back as a saved copy rather than just written.
  const [saved, setSaved] = useState<Record<string, boolean>>({});
  const [shown, setShown] = useState<string | null>(null);

  const [requesting, setRequesting] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [serverMode, setServerMode] = useState<string | null>(null);

  const [jobId, setJobId] = useState<string | null>(null);
  const [jobLevel, setJobLevel] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const [anchor, setAnchor] = useState<string | null>(null);
  const [passage, setPassage] = useState<Passage | null>(null);
  const [passageProblem, setPassageProblem] = useState<string | null>(null);

  // The level a finished job just wrote, so the re-read list can tell a
  // new summary apart from a saved one.
  const written = useRef<string | null>(null);
  const requestAbort = useRef<AbortController | null>(null);
  const passageAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    const request = requestAbort;
    const passageRead = passageAbort;
    return () => {
      request.current?.abort();
      passageRead.current?.abort();
    };
  }, []);

  const settled = useCallback((job: Job) => {
    if (job.kind !== "summarize") return;
    if (job.state === COMPLETED) {
      written.current = job.level;
      if (job.level !== null) setShown(job.level);
      setReloads((count) => count + 1);
    }
  }, []);

  const watch = useJobWatch({
    apiBase,
    jobId,
    restartKey: attempt,
    bearer,
    onSettled: settled,
  });

  const job = watch.job;
  const working = job !== null && isActive(job.state);

  // ------------------------------------------------------------ the list

  useEffect(() => {
    if (!open) return;

    const controller = new AbortController();
    const signal = controller.signal;

    async function load() {
      setListState("loading");
      setListProblem(null);

      const token = await bearer();
      if (signal.aborted) return;
      if (!token) {
        setListState("error");
        setListProblem("Your sign-in was not accepted. Please sign in again.");
        return;
      }

      let response: Response;
      try {
        response = await fetch(
          `${apiBase}/api/v1/projects/${projectId}/papers/${paperId}/summaries`,
          {
            method: "GET",
            headers: { Authorization: `Bearer ${token}` },
            signal,
          },
        );
      } catch (caught) {
        if (wasAborted(caught, signal)) return;
        setListState("error");
        setListProblem(UNREACHABLE);
        return;
      }
      if (signal.aborted) return;

      if (!response.ok) {
        const refused = await problemFrom(response);
        if (signal.aborted) return;
        setListState("error");
        setListProblem(refused.message);
        return;
      }

      let rows: Summary[];
      try {
        rows = (await response.json()) as Summary[];
      } catch {
        if (signal.aborted) return;
        setListState("error");
        setListProblem(UNREADABLE);
        return;
      }
      if (signal.aborted) return;

      // The server sends the newest of each level, so one per level.
      const byLevel: Record<string, Summary> = {};
      const fromStore: Record<string, boolean> = {};
      for (const row of rows) {
        if (typeof row?.level !== "string") continue;
        byLevel[row.level] = row;
        fromStore[row.level] = row.level !== written.current;
      }
      written.current = null;

      setSummaries(byLevel);
      setSaved(fromStore);
      setListState("ready");
      setShown((current) => {
        if (current !== null && byLevel[current] !== undefined) return current;
        const first = LEVELS.find((entry) => byLevel[entry.key] !== undefined);
        return first?.key ?? current;
      });
    }

    void load();
    return () => controller.abort();
  }, [open, reloads, apiBase, projectId, paperId, bearer]);

  // ----------------------------------------------------------- requesting

  async function request(level: Level, force: boolean) {
    requestAbort.current?.abort();
    const controller = new AbortController();
    requestAbort.current = controller;
    const signal = controller.signal;

    setRequesting(level);
    setProblem(null);
    setShown(level);

    const token = await bearer();
    if (signal.aborted) return;
    if (!token) {
      setRequesting(null);
      setProblem("Your sign-in was not accepted. Please sign in again.");
      return;
    }

    let response: Response;
    try {
      response = await fetch(
        `${apiBase}/api/v1/projects/${projectId}/papers/${paperId}/summaries`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ level, force }),
          signal,
        },
      );
    } catch (caught) {
      if (wasAborted(caught, signal)) return;
      setRequesting(null);
      setProblem(UNREACHABLE);
      return;
    }
    if (signal.aborted) return;

    if (!response.ok) {
      const refused = await problemFrom(response);
      if (signal.aborted) return;
      setRequesting(null);
      setProblem(refused.message);
      return;
    }

    let answer: SummaryAnswer;
    try {
      answer = (await response.json()) as SummaryAnswer;
    } catch {
      if (signal.aborted) return;
      setRequesting(null);
      setProblem(UNREADABLE);
      return;
    }
    if (signal.aborted) return;

    setRequesting(null);
    if (typeof answer.mode === "string") setServerMode(answer.mode);

    if (answer.summary !== null && answer.summary !== undefined) {
      // Already written: shown at once, and said to be a saved copy.
      const ready = answer.summary;
      setSummaries((current) => ({ ...current, [level]: ready }));
      setSaved((current) => ({ ...current, [level]: true }));
      setJobId(null);
      setJobLevel(null);
      return;
    }

    if (answer.job_id !== null && answer.job_id !== undefined) {
      setJobLevel(level);
      setJobId(answer.job_id);
      setAttempt((count) => count + 1);
      return;
    }

    setProblem("The server did not say what it was going to do. Try again.");
  }

  async function act(what: "cancel" | "retry") {
    if (jobId === null) return;

    setRequesting(what);
    setProblem(null);

    const token = await bearer();
    if (!token) {
      setRequesting(null);
      setProblem("Your sign-in was not accepted. Please sign in again.");
      return;
    }

    let response: Response;
    try {
      response = await fetch(`${apiBase}/api/v1/jobs/${jobId}/${what}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      setRequesting(null);
      setProblem(UNREACHABLE);
      return;
    }

    setRequesting(null);

    if (!response.ok) {
      const refused = await problemFrom(response);
      setProblem(refused.message);
    }

    // Either way, reading the job again says where it stands now.
    setAttempt((count) => count + 1);
  }

  // ------------------------------------------------------------ passages

  async function openAnchor(wanted: string) {
    passageAbort.current?.abort();
    const controller = new AbortController();
    passageAbort.current = controller;
    const signal = controller.signal;

    setAnchor(wanted);
    setPassage(null);
    setPassageProblem(null);

    const token = await bearer();
    if (signal.aborted) return;
    if (!token) {
      setPassageProblem(
        "Your sign-in was not accepted. Please sign in again.",
      );
      return;
    }

    let response: Response;
    try {
      response = await fetch(
        `${apiBase}/api/v1/projects/${projectId}/papers/${paperId}` +
          `/passages/${encodeURIComponent(wanted)}`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${token}` },
          signal,
        },
      );
    } catch (caught) {
      if (wasAborted(caught, signal)) return;
      setPassageProblem(UNREACHABLE);
      return;
    }
    if (signal.aborted) return;

    if (!response.ok) {
      const refused = await problemFrom(response);
      if (signal.aborted) return;
      setPassageProblem(refused.message);
      return;
    }

    try {
      const row = (await response.json()) as Passage;
      if (signal.aborted) return;
      setPassage(row);
    } catch {
      if (signal.aborted) return;
      setPassageProblem(UNREADABLE);
    }
  }

  // -------------------------------------------------------------- render

  const derived =
    paperStatus === "ready"
      ? FULL_TEXT
      : hasAbstract
        ? ABSTRACT_ONLY
        : null;
  const mode = serverMode ?? derived;

  const current = shown === null ? undefined : summaries[shown];
  const busy = requesting !== null || working;
  const abstractOnly = mode === ABSTRACT_ONLY;

  return (
    <div className="mt-3 flex flex-col gap-2 border-t border-black pt-3">
      <div className="flex flex-wrap items-center gap-3">
        <h5 className="font-medium">Summary</h5>
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          aria-label={open ? "Hide the summaries" : "Show the summaries"}
          className="border border-black bg-white px-4 py-1"
        >
          {open ? "Hide" : "Summaries"}
        </button>
      </div>

      {open && (
        <div className="flex flex-col gap-2">
          <SummarizerLine
            status={summarizer}
            problem={summarizerProblem}
          />

          {mode === null && <p className="text-sm">{NOTHING_TO_SUMMARIZE}</p>}

          {abstractOnly && (
            <p className="text-sm">
              <span className="border border-black px-2 py-0.5">
                {ABSTRACT_BADGE}
              </span>
            </p>
          )}

          <div className="flex flex-wrap items-center gap-3">
            {LEVELS.map((entry) => {
              const blocked =
                mode === null || (abstractOnly && entry.key !== "tldr");
              const held = summaries[entry.key] !== undefined;
              return (
                <button
                  key={entry.key}
                  type="button"
                  onClick={() => void request(entry.key, false)}
                  disabled={busy || blocked}
                  aria-label={`Show the ${entry.label} summary`}
                  aria-pressed={shown === entry.key}
                  className={
                    shown === entry.key
                      ? "border-2 border-black bg-black px-4 py-1 text-white disabled:bg-white disabled:text-black"
                      : "border border-black bg-white px-4 py-1 disabled:text-black"
                  }
                >
                  {entry.label}
                  {held ? " · saved" : ""}
                </button>
              );
            })}

            {current !== undefined && (
              <button
                type="button"
                onClick={() => void request(current.level as Level, true)}
                disabled={busy}
                aria-label="Write this summary again"
                className="border border-black bg-white px-4 py-1 disabled:text-black"
              >
                Write again
              </button>
            )}
          </div>

          {abstractOnly && <p className="text-sm">{ABSTRACT_TLDR_ONLY}</p>}

          {listState === "loading" && <p className="text-sm">Loading…</p>}

          {listState === "error" && listProblem !== null && (
            <div className="flex flex-col gap-2 border border-black p-3">
              <p className="text-sm">{listProblem}</p>
              <div>
                <button
                  type="button"
                  onClick={() => setReloads((count) => count + 1)}
                  className="border border-black bg-white px-4 py-1"
                >
                  Retry
                </button>
              </div>
            </div>
          )}

          {job !== null && (
            <div className="flex flex-col gap-2 border border-black p-3">
              <p className="text-sm" aria-live="polite">
                {jobWords("summarize", job.state)}
                {jobLevel !== null && ` (${jobLevel})`}
              </p>

              {job.state === FAILED && job.error_message !== null && (
                <p className="text-sm">{job.error_message}</p>
              )}

              <div className="flex flex-wrap items-center gap-3">
                {isActive(job.state) && (
                  <button
                    type="button"
                    onClick={() => void act("cancel")}
                    disabled={requesting !== null}
                    aria-label="Cancel writing this summary"
                    className="border border-black bg-white px-4 py-1 disabled:text-black"
                  >
                    Cancel
                  </button>
                )}
                {(job.state === FAILED || job.state === CANCELLED) && (
                  <button
                    type="button"
                    onClick={() => void act("retry")}
                    disabled={requesting !== null}
                    aria-label="Write this summary again"
                    className="border border-black bg-white px-4 py-1 disabled:text-black"
                  >
                    Retry
                  </button>
                )}
              </div>
            </div>
          )}

          {watch.error !== null && <p className="text-sm">{watch.error}</p>}

          {problem !== null && (
            <p className="border border-black p-3 text-sm">{problem}</p>
          )}

          {current !== undefined && (
            <SummaryBody
              summary={current}
              mode={mode}
              fromSaved={saved[current.level] === true}
              openAnchor={(value) => void openAnchor(value)}
            />
          )}

          {listState === "ready" &&
            current === undefined &&
            mode !== null &&
            problem === null &&
            job === null && (
              <p className="text-sm">
                No summary yet. Choose a level above to ask for one.
              </p>
            )}

          {anchor !== null && (
            <PassagePanel
              anchor={anchor}
              passage={passage}
              problem={passageProblem}
              onClose={() => {
                passageAbort.current?.abort();
                setAnchor(null);
                setPassage(null);
                setPassageProblem(null);
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}
