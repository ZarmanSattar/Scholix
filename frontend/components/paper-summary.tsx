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
import { Button } from "@/components/ui/button";
import { hintClass, labelClass } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { StatusBadge } from "@/components/ui/status-badge";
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
  type AnchorDetail,
  type Job,
  type Passage,
  type Summary,
  type SummaryAnswer,
  type SummarizerStatus,
} from "@/lib/paper-api";
import { joinWords } from "@/lib/text";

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

const ABSTRACT_BADGE = "Abstract only, not the full text";

const ABSTRACT_TLDR_ONLY =
  "Only a TLDR can be made from an abstract. Attach the PDF for an " +
  "overview or a structured summary.";

const ABSTRACT_NO_SOURCES =
  "Made from the abstract, so it has no page sources. Attach the PDF " +
  "for an overview or a structured summary.";

const NOTHING_TO_SUMMARIZE =
  "There is nothing to summarize yet. Attach a PDF and let it finish " +
  "being read first.";

const FROM_SAVED = "From a saved copy";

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

const OUTDATED_WORDS = new Map<string, string>([
  ["paper", "the PDF"],
  ["parser", "the PDF reader"],
  ["prompt", "the summary instructions"],
  ["model", "the model"],
]);

/** Why an out-of-date summary should be written again. */
function outdatedLine(summary: Summary): string {
  const reasons = textList(summary.outdated).flatMap(
    (reason) => OUTDATED_WORDS.get(reason) ?? [],
  );
  if (reasons.length === 0) {
    return "This summary is out of date. Write it again for an up-to-date summary.";
  }
  const joined = joinWords(reasons);
  return `${joined.charAt(0).toUpperCase()}${joined.slice(1)} changed since this was written. Write it again for an up-to-date summary.`;
}

function levelLabel(level: string): string {
  return LEVELS.find((entry) => entry.key === level)?.label ?? level;
}

/**
 * Whether this summary was one the four fields were ever asked for.
 *
 * Not one made from an abstract: that has no page sources at all, which
 * one line under its text says instead of a badge per field.
 */
function badgesApply(summary: Summary): boolean {
  return summary.level === "structured" && summary.mode !== ABSTRACT_ONLY;
}

/** "local" or "Groq (backup)", never a setting. */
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
      <Notice
        tone="warning"
        message={
          <p className="text-sm">
            We could not check what the summarizer can do just now. {problem}
          </p>
        }
      />
    );
  }
  if (status === null) {
    return <p className={hintClass}>Checking the summarizer…</p>;
  }

  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm">
        New summaries use:{" "}
        <StatusBadge tone="info">{providerWords(status.provider)}</StatusBadge>
      </p>
      {!status.parser_reachable && (
        <Notice
          tone="warning"
          message="Reading PDFs is unavailable right now."
        />
      )}
      {!status.cache_reachable && (
        <Notice
          tone="warning"
          message="Saving summaries is unavailable right now, so a summary may have to be written again."
        />
      )}
    </div>
  );
}

function PassagePanel({
  anchor,
  detail,
  passage,
  problem,
  takeFocus,
  onClose,
}: {
  anchor: string;
  detail: AnchorDetail | undefined;
  passage: Passage | null;
  problem: string | null;
  /** True once after each chip click, and false for any other mount. */
  takeFocus: () => boolean;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (takeFocus()) panel.current?.focus();
  }, [anchor, takeFocus]);

  // "Section · Page n", as much of it as is known. Never the passage id.
  const section = detail?.heading ?? passage?.section ?? detail?.section;
  const page = passage?.page ?? detail?.page;
  const title =
    [section, page ? `Page ${page}` : null].filter(Boolean).join(" · ") ||
    "Source passage";

  return (
    <div
      ref={panel}
      tabIndex={-1}
      role="group"
      aria-label={`Source passage: ${title}`}
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
      className="flex flex-col gap-3 rounded-lg border border-line bg-page p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className={`min-w-0 break-words ${labelClass}`}>{title}</p>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={onClose}
          aria-label="Close the source passage"
        >
          Close
        </Button>
      </div>

      {problem !== null && <Notice tone="danger" message={problem} />}

      {problem === null && passage === null && (
        <p className={hintClass}>Loading the passage…</p>
      )}

      {passage !== null && (
        <>
          {passage.superseded && (
            <Notice
              tone="warning"
              message="This passage comes from an earlier reading of the PDF."
            />
          )}
          <p className="break-words whitespace-pre-wrap">{passage.text}</p>
        </>
      )}
    </div>
  );
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** The details the server sent, by anchor. Anything malformed is missing. */
function detailsById(value: unknown): Map<string, AnchorDetail> {
  const kept = new Map<string, AnchorDetail>();
  if (!Array.isArray(value)) return kept;
  for (const entry of value as unknown[]) {
    if (typeof entry !== "object" || entry === null) continue;
    const raw = entry as Record<string, unknown>;
    const id = textOrNull(raw.id);
    if (id === null) continue;
    kept.set(id, {
      id,
      section: textOrNull(raw.section),
      heading: textOrNull(raw.heading),
      page: typeof raw.page === "number" ? raw.page : null,
      field: textOrNull(raw.field),
    });
  }
  return kept;
}

/** "2 Method · p.3", as much of it as is known. Never the passage id. */
function chipLabel(detail: AnchorDetail | undefined): string {
  const parts: string[] = [];
  if (detail?.heading) parts.push(detail.heading);
  if (detail && detail.page !== null) parts.push(`p.${detail.page}`);
  return parts.length > 0 ? parts.join(" · ") : "Source passage";
}

function chipName(detail: AnchorDetail | undefined): string {
  const parts: string[] = [];
  if (detail?.heading) parts.push(detail.heading);
  if (detail && detail.page !== null) parts.push(`page ${detail.page}`);
  return parts.length > 0
    ? `Open source passage: ${parts.join(", ")}`
    : "Open source passage";
}

/** " (1)", " (2)" and so on for chips that would otherwise read the same. */
function repeatMarks(labels: string[]): string[] {
  const seen = new Map<string, number>();
  return labels.map((label) => {
    if (labels.filter((other) => other === label).length < 2) return "";
    const ordinal = (seen.get(label) ?? 0) + 1;
    seen.set(label, ordinal);
    return ` (${ordinal})`;
  });
}

function SourceChips({
  label,
  anchors,
  details,
  openAnchor,
  opened,
  panel,
}: {
  label: string;
  anchors: string[];
  details: Map<string, AnchorDetail>;
  openAnchor: (anchor: string) => void;
  opened: string | null;
  panel: React.ReactNode;
}) {
  if (anchors.length === 0) return null;

  const labels = anchors.map((anchor) => chipLabel(details.get(anchor)));
  const marks = repeatMarks(labels);

  return (
    <div className="flex flex-col gap-2">
      <p className="text-[13px] font-semibold text-primary">{label}</p>
      <ul className="flex flex-wrap gap-2">
        {anchors.map((anchor, index) => (
          <li key={anchor}>
            <button
              type="button"
              onClick={() => openAnchor(anchor)}
              aria-label={`${chipName(details.get(anchor))}${marks[index]}`}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-accent bg-tint/40 px-3 py-1 text-left text-[13px] text-ink hover:bg-tint"
            >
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
                className="shrink-0"
              >
                <path d="M14 3H6v18h12V7zM14 3v4h4" />
              </svg>
              {`${labels[index]}${marks[index]}`}
            </button>
          </li>
        ))}
      </ul>
      {opened !== null && anchors.includes(opened) && panel}
    </div>
  );
}

function SummaryBody({
  summary,
  mode,
  fromSaved,
  openAnchor,
  opened,
  panel,
}: {
  summary: Summary;
  mode: string | null;
  fromSaved: boolean;
  openAnchor: (anchor: string) => void;
  opened: string | null;
  panel: React.ReactNode;
}) {
  // Only shown where the four fields were actually asked for.
  const missing = badgesApply(summary)
    ? textList(summary.incomplete_fields)
    : [];
  const anchors = textList(summary.source_anchors);
  const structured = summary.level === "structured";

  const details = detailsById(summary.anchor_details);
  // Only the four fields this summary has text for are on screen, so a
  // source for any other one is listed with the rest instead of lost.
  const shownFields = structured
    ? FIELDS.filter((entry) => textOrNull(summary[entry.key]) !== null)
    : [];
  const fieldOf = (anchor: string) => details.get(anchor)?.field ?? null;
  const grouped =
    structured &&
    summary.mode !== ABSTRACT_ONLY &&
    anchors.some((anchor) => fieldOf(anchor) !== null);
  const others = grouped
    ? anchors.filter(
        (anchor) => !shownFields.some((entry) => entry.name === fieldOf(anchor)),
      )
    : anchors;

  return (
    <div className="flex flex-col gap-6">
      {summary.current === false && (
        <Notice tone="neutral" message={outdatedLine(summary)} />
      )}

      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        {fromSaved && summary.current !== false && (
          <StatusBadge tone="neutral">{FROM_SAVED}</StatusBadge>
        )}
      </div>

      {/* About 70 characters a line, for easier reading. */}
      <p className="max-w-[70ch] text-base break-words whitespace-pre-wrap">
        {summary.summary_text}
      </p>

      {summary.mode === ABSTRACT_ONLY && (
        <p className={hintClass}>{ABSTRACT_NO_SOURCES}</p>
      )}

      {structured &&
        FIELDS.map((entry) => {
          const value = summary[entry.key];
          if (typeof value !== "string" || value.trim() === "") return null;
          return (
            <div key={entry.name} className="flex flex-col gap-2">
              <p className="text-[13px] font-semibold text-primary">
                {entry.label}
              </p>
              <p className="max-w-[70ch] text-base break-words whitespace-pre-wrap">
                {value}
              </p>
              {grouped && (
                <SourceChips
                  label="Sources"
                  anchors={anchors.filter(
                    (anchor) => fieldOf(anchor) === entry.name,
                  )}
                  details={details}
                  openAnchor={openAnchor}
                  opened={opened}
                  panel={panel}
                />
              )}
            </div>
          );
        })}

      {missing.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {missing.map((name) => (
            <li key={name}>
              <StatusBadge
                tone={
                  missingWords(name, mode) === NOT_IN_PAPER
                    ? "neutral"
                    : "warning"
                }
              >
                {`${FIELD_LABELS.get(name) ?? name}: ${missingWords(name, mode)}`}
              </StatusBadge>
            </li>
          ))}
        </ul>
      )}

      <SourceChips
        label={grouped ? "Other sources" : "Source passages"}
        anchors={others}
        details={details}
        openAnchor={openAnchor}
        opened={opened}
        panel={panel}
      />

      <p className={hintClass}>
        Written by {providerWords(summary.provider)} · model {summary.model}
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

  // The panel moves between chip lists, and a new summary can move it too.
  // Only a click may take the keyboard there.
  const focusPanel = useRef(false);
  const takeFocus = useCallback(() => {
    const wanted = focusPanel.current;
    focusPanel.current = false;
    return wanted;
  }, []);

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
  }, [reloads, apiBase, projectId, paperId, bearer]);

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

    if (wanted !== anchor) focusPanel.current = true;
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

  const panel = anchor !== null && (
    <PassagePanel
      anchor={anchor}
      detail={detailsById(
        Object.values(summaries).flatMap((entry) =>
          Array.isArray(entry.anchor_details) ? entry.anchor_details : [],
        ),
      ).get(anchor)}
      passage={passage}
      problem={passageProblem}
      takeFocus={takeFocus}
      onClose={() => {
        passageAbort.current?.abort();
        setAnchor(null);
        setPassage(null);
        setPassageProblem(null);
      }}
    />
  );
  // Whether the summary on screen has a chip for the open passage.
  const panelHasChip =
    anchor !== null &&
    current !== undefined &&
    textList(current.source_anchors).includes(anchor);

  return (
    <div className="flex flex-col gap-4">
      <SummarizerLine
        status={summarizer}
        problem={summarizerProblem}
      />

      {mode === null && <Notice tone="info" message={NOTHING_TO_SUMMARIZE} />}

      {/* The one place this badge shows: for the paper, or for a summary
          on screen that was made from the abstract before the PDF. */}
      {(abstractOnly || current?.mode === ABSTRACT_ONLY) && (
        <p className="text-sm">
          <StatusBadge tone="warning">{ABSTRACT_BADGE}</StatusBadge>
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex flex-wrap gap-1 rounded-lg bg-tint/50 p-1">
          {LEVELS.map((entry) => {
            const blocked =
              mode === null || (abstractOnly && entry.key !== "tldr");
            const held = summaries[entry.key];
            const outdated = held?.current === false;
            const tabName = `Show the ${entry.label} summary${
              held ? (outdated ? ", out of date" : ", up to date") : ""
            }`;
            return (
              <button
                key={entry.key}
                type="button"
                onClick={() => {
                  // Asking the server for an out-of-date level would start
                  // writing it, which is what "Write again" is for.
                  if (outdated) {
                    setProblem(null);
                    setShown(entry.key);
                    return;
                  }
                  void request(entry.key, false);
                }}
                disabled={busy || blocked}
                aria-label={tabName}
                title={tabName}
                aria-pressed={shown === entry.key}
                className={`min-h-11 cursor-pointer rounded-md px-4 text-sm font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-60 ${
                  shown === entry.key
                    ? "bg-primary text-white"
                    : "text-ink not-disabled:hover:bg-tint"
                }`}
              >
                {/* Filled when up to date, hollow when out of date, so
                    the shape says it as well as the colour. */}
                {held && (
                  <span
                    aria-hidden="true"
                    className={`mr-1.5 inline-block size-2 rounded-full align-middle ${
                      outdated
                        ? "border-2 border-neutral-dot"
                        : "bg-success-dot"
                    }`}
                  />
                )}
                {entry.label}
              </button>
            );
          })}
        </div>

        {current !== undefined && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="ml-auto"
            onClick={() => void request(current.level as Level, true)}
            disabled={busy}
            aria-label={`Write again: ${levelLabel(current.level)} summary`}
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
              <path d="M21 12a9 9 0 0 1-15.5 6.2L3 16" />
              <path d="M3 21v-5h5" />
              <path d="M3 12a9 9 0 0 1 15.5-6.2L21 8" />
              <path d="M21 3v5h-5" />
            </svg>
            Write again
          </Button>
        )}
      </div>

      {abstractOnly && <p className={hintClass}>{ABSTRACT_TLDR_ONLY}</p>}

      {listState === "loading" && <p className={hintClass}>Loading…</p>}

      {listState === "error" && listProblem !== null && (
        <Notice
          tone="danger"
          message={listProblem}
          action={
            <Button
              type="button"
              variant="secondary"
              onClick={() => setReloads((count) => count + 1)}
            >
              Retry
            </Button>
          }
        />
      )}

      {/* Always mounted, so a change of job state is announced even when
          the box below is not shown. */}
      <p className="sr-only" aria-live="polite">
        {job !== null &&
          `${jobWords("summarize", job.state)}${
            jobLevel !== null ? ` (${levelLabel(jobLevel)})` : ""
          }`}
      </p>

      {/* A finished job says nothing the summary on screen does not. */}
      {job !== null && !(job.state === COMPLETED && current !== undefined) && (
        <div className="flex flex-col gap-3 rounded-lg border border-line bg-page p-4">
          <p className="flex items-center gap-2 text-sm">
            {/* Decoration only, while the job runs: the words say it. */}
            {isActive(job.state) && (
              <span
                aria-hidden="true"
                className="app-pulse-dot size-2 shrink-0 rounded-full bg-primary"
              />
            )}
            <span>
              {jobWords("summarize", job.state)}
              {jobLevel !== null && ` (${levelLabel(jobLevel)})`}
            </span>
          </p>

          {/* An indeterminate bar while the job runs; never for a failed,
              cancelled or finished one. */}
          {isActive(job.state) && (
            <div
              aria-hidden="true"
              className="h-[3px] w-full overflow-hidden rounded-full bg-tint"
            >
              <div className="app-bar h-full rounded-full bg-primary" />
            </div>
          )}

          {job.state === FAILED && job.error_message !== null && (
            <Notice tone="danger" message={job.error_message} />
          )}

          <div className="flex flex-wrap items-center gap-3">
            {isActive(job.state) && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => void act("cancel")}
                disabled={requesting !== null}
                aria-label="Cancel writing this summary"
              >
                Cancel
              </Button>
            )}
            {(job.state === FAILED || job.state === CANCELLED) && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => void act("retry")}
                disabled={requesting !== null}
                aria-label={`Retry writing the ${levelLabel(
                  jobLevel ?? "",
                )} summary`}
              >
                Retry
              </Button>
            )}
          </div>
        </div>
      )}

      {watch.error !== null && <Notice tone="danger" message={watch.error} />}

      {problem !== null && <Notice tone="danger" message={problem} />}

      {current !== undefined && (
        <SummaryBody
          summary={current}
          mode={mode}
          fromSaved={saved[current.level] === true}
          openAnchor={(value) => void openAnchor(value)}
          opened={anchor}
          panel={panel}
        />
      )}

      {listState === "ready" &&
        current === undefined &&
        mode !== null &&
        problem === null &&
        job === null && (
          <p className={hintClass}>
            No summary yet. Choose a level above to ask for one.
          </p>
        )}

      {/* Left open from a level that is no longer the one shown. */}
      {!panelHasChip && panel}
    </div>
  );
}
