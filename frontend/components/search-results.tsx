"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { SOURCES } from "@/components/preferences-form";
import { mathSpans, ScienceText } from "@/components/science-text";
import {
  FIELD_LABELS,
  FILTER_LABELS,
  KIND_LABELS,
  LANGUAGE_LABELS,
} from "@/components/search-filters";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { Spinner } from "@/components/ui/spinner";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { moveFocus } from "@/lib/focus";
import { venueName } from "@/lib/text";

export type SourceStatus = {
  source: string;
  status: "ok" | "rate_limited" | "timeout" | "error";
  result_count: number;
  cached: boolean;
  retry_after_seconds: number | null;
  message: string | null;
  filtered_at_source: string[];
};

export type PaperSource = {
  source: string;
  source_id: string;
  url: string | null;
  year: number | null;
  citation_count: number | null;
};

export type Paper = {
  id: string;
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
  sources: PaperSource[];
};

export type HiddenReason = {
  filter: string;
  unknown: number;
  not_matching: number;
};

export type HiddenReport = {
  total: number;
  reasons: HiddenReason[];
};

export type DecompositionReport = {
  status: "off" | "used" | "reduced" | "not_needed";
  reason: string | null;
  subqueries: string[];
  sent_to: string[];
  seconds: number;
  model: string;
};

export type SearchReply = {
  query: string;
  ranking: string;
  partial: boolean;
  sources: SourceStatus[];
  results: Paper[];
  filters_active: boolean;
  hidden: HiddenReport;
  decomposition: DecompositionReport;
};

export type SaveState = "idle" | "saving" | "saved" | "error";

/**
 * How a result card offers saving. Left out entirely when there is no
 * project to save into, which hides the buttons.
 */
export type SaveControl = {
  stateFor: (paper: Paper) => SaveState;
  errorFor: (paper: Paper) => string | null;
  /** The saved paper's own page, when it is known. */
  hrefFor: (paper: Paper) => string | null;
  onSave: (paper: Paper) => void;
};

/** Shown while the results are in the order the sources gave. */
export const SOURCE_ORDER_NOTE =
  "Order taken from each source's own ranking.";

/** Shown once the results have been put in relevance order. */
export const RELEVANCE_NOTE =
  "Relevance order for your query, worked out on this computer. A rank is " +
  "a position in this list, not a confidence score.";

export type RelevanceInfo = {
  rank: number;
  missingAbstract: boolean;
};

export const HIDDEN_NOTE =
  "This counts only what Scholix hid after reading the replies. It does not " +
  "include anything a source left out before replying.";

const ABSTRACT_LIMIT = 300;
const MAX_AUTHORS = 6;

const LABELS = new Map<string, string>(
  SOURCES.map((entry) => [entry.value as string, entry.label as string]),
);

export function sourceLabel(value: string): string {
  return LABELS.get(value) ?? value;
}

/** Keep only addresses that are safe to put in an href. */
export function safeUrl(value: string | null | undefined): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return value;
  } catch {
    return null;
  }
}

/**
 * Padding on an inline link adds to the area that takes a click but not to
 * the line it sits on, so the text does not move. Each one brings the link
 * to at least 32px tall at its text size.
 */
const TITLE_HIT = "py-1.5";
const SMALL_HIT = "py-2";

function Outside({
  href,
  className = "text-primary underline",
  children,
}: {
  href: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
    >
      {children}
    </a>
  );
}

export function authorLine(authors: string[]): string {
  if (authors.length === 0) return "Authors unknown";
  if (authors.length <= MAX_AUTHORS) return authors.join(", ");
  const shown = authors.slice(0, MAX_AUTHORS).join(", ");
  return `${shown} and ${authors.length - MAX_AUTHORS} more`;
}

/*
 * What the sources gave, in words, or null when they gave nothing. A kind,
 * field or language is never claimed for them.
 */

export function citationWords(paper: Paper): string | null {
  return paper.citation_count === null
    ? null
    : paper.citation_count.toLocaleString("en-US");
}

/** Who counted the citations, as " (OpenAlex)", or nothing. */
export function citationSource(paper: Paper): string {
  return paper.citation_source
    ? ` (${sourceLabel(paper.citation_source)})`
    : "";
}

export function kindWords(kinds: string[]): string | null {
  return kinds.map((k) => KIND_LABELS.get(k) ?? k).join(", ") || null;
}

export function fieldWords(tags: string[]): string | null {
  return tags.map((t) => FIELD_LABELS.get(t) ?? t).join(", ") || null;
}

export function languageWords(value: string | null): string | null {
  if (!value) return null;
  return LANGUAGE_LABELS.get(value.trim().toLowerCase()) ?? value;
}

/** "2017 · Nature", leaving out what is missing, on one line. */
export function YearVenue({
  year,
  venue,
}: {
  year: number | null;
  venue: string | null;
}) {
  const name = venue ? venueName(venue) : null;
  if (year === null && name === null) return null;
  return (
    <p className="truncate text-sm text-muted" title={name ?? undefined}>
      {[year, name].filter((part) => part !== null).join(" · ")}
    </p>
  );
}

/** Cut near the limit without splitting a word or a piece of math. */
export function shorten(text: string): string {
  if (text.length <= ABSTRACT_LIMIT) return text;
  const lastSpace = text.slice(0, ABSTRACT_LIMIT).lastIndexOf(" ");
  let end = lastSpace > ABSTRACT_LIMIT - 60 ? lastSpace : ABSTRACT_LIMIT;
  const split = mathSpans(text).find(
    (span) => span.start < end && end < span.end,
  );
  // Math right at the start is kept whole, or nothing would be left.
  if (split !== undefined) end = split.start > 0 ? split.start : split.end;
  return `${text.slice(0, end).trimEnd()}…`;
}

export type FoundInLink = {
  key: string;
  name: string;
  href: string | null;
};

/**
 * One entry per contributing record, keeping them all.
 *
 * When a source contributed more than once its entries are numbered, so
 * "OpenAlex, OpenAlex" reads "OpenAlex (1), OpenAlex (2)". A source that
 * appears once is left unnumbered. The key carries the position as well as
 * the ids, so it stays unique even if a source repeats the same record id.
 */
export function foundInLinks(sources: PaperSource[]): FoundInLink[] {
  const totals = new Map<string, number>();
  for (const entry of sources) {
    totals.set(entry.source, (totals.get(entry.source) ?? 0) + 1);
  }

  const seen = new Map<string, number>();
  return sources.map((entry, index) => {
    const ordinal = (seen.get(entry.source) ?? 0) + 1;
    seen.set(entry.source, ordinal);
    const name = sourceLabel(entry.source);
    const repeated = (totals.get(entry.source) ?? 0) > 1;
    return {
      key: `${entry.source}:${entry.source_id}:${index}`,
      name: repeated ? `${name} (${ordinal})` : name,
      href: safeUrl(entry.url),
    };
  });
}

/** The text after a source's name in its status line. */
export function statusDetail(entry: SourceStatus): string {
  const parts: string[] = [];
  if (entry.status === "ok") {
    parts.push(
      `${entry.result_count} ${entry.result_count === 1 ? "result" : "results"}`,
    );
    if (entry.cached) parts.push("cached");
  } else if (entry.message) {
    parts.push(entry.message);
  } else {
    parts.push(entry.status);
  }

  return parts.join(" — ");
}

/** Which filters this source applied itself, in plain words. */
export function filteredAtSourceLine(entry: SourceStatus): string | null {
  const names = entry.filtered_at_source ?? [];
  if (names.length === 0) return null;
  const words = names.map((name) => FILTER_LABELS.get(name) ?? name);
  return `filtered by source: ${words.join(", ")}`;
}

export function hiddenReasonLine(reason: HiddenReason): string {
  const label = FILTER_LABELS.get(reason.filter) ?? reason.filter;
  const parts: string[] = [];
  if (reason.unknown > 0) parts.push(`${reason.unknown} unknown`);
  if (reason.not_matching > 0) {
    parts.push(`${reason.not_matching} not matching`);
  }
  return `${label}: ${parts.join(", ")}`;
}

function Abstract({ text }: { text: string | null }) {
  const [open, setOpen] = useState(false);

  if (text === null || text.trim() === "") {
    return <p className="text-muted">No abstract available</p>;
  }

  const long = text.length > ABSTRACT_LIMIT;
  return (
    <div className="text-base">
      <p className="break-words">
        <ScienceText text={open || !long ? text : shorten(text)} />
      </p>
      {long && (
        <button
          type="button"
          onClick={() => setOpen((current) => !current)}
          aria-expanded={open}
          // 32px tall to tap, with negative margins so the spacing around
          // it stays what it was.
          className="-mt-0.5 -mb-1.5 flex min-h-8 w-fit cursor-pointer items-center text-sm text-primary underline"
        >
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

const SOURCE_TONES: Record<SourceStatus["status"], StatusTone> = {
  ok: "success",
  rate_limited: "warning",
  timeout: "danger",
  error: "danger",
};

/** A rate-limited source is left out: it gets a line of its own. */
export function SourceStatusList({ sources }: { sources: SourceStatus[] }) {
  const shown = sources.filter((entry) => entry.status !== "rate_limited");
  if (shown.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-2">
      {shown.map((entry) => {
        const applied = filteredAtSourceLine(entry);
        return (
          <li key={entry.source}>
            <StatusBadge tone={SOURCE_TONES[entry.status]}>
              {`${sourceLabel(entry.source)}: ${statusDetail(entry)}${
                applied !== null ? ` — ${applied}` : ""
              }`}
            </StatusBadge>
          </li>
        );
      })}
    </ul>
  );
}

export function HiddenSummary({ hidden }: { hidden: HiddenReport }) {
  if (hidden.total === 0) return null;

  // When every paper was hidden, the empty-results box says so. Saying it
  // here as well would repeat the same sentence twice on one screen.
  return (
    <Card className="flex flex-col gap-1 p-5">
      <p className="font-medium text-ink">Hidden by filters: {hidden.total}</p>
      {hidden.reasons.length > 0 && (
        <ul className="text-sm">
          {hidden.reasons.map((reason) => (
            <li key={reason.filter}>{hiddenReasonLine(reason)}</li>
          ))}
        </ul>
      )}
      <p className="text-sm text-muted">{HIDDEN_NOTE}</p>
    </Card>
  );
}

/**
 * The top of a result card: the title, with Save at its right. Below 640px
 * Save sits on its own full-width row above the title. A failed save shows
 * its message under the title row, where there is room for it.
 */
function CardTop({
  paper,
  save,
  title,
}: {
  paper: Paper;
  save: SaveControl;
  title: React.ReactNode;
}) {
  const state = save.stateFor(paper);
  const problem = save.errorFor(paper);
  const busy = state === "saving";
  const done = state === "saved";
  const href = done ? save.hrefFor(paper) : null;

  const wrapper = useRef<HTMLDivElement | null>(null);
  const savedMark = useRef<HTMLSpanElement | null>(null);
  const notice = useRef<HTMLDivElement | null>(null);
  // Only a press of this button may move the keyboard to its answer.
  const asked = useRef(false);

  useEffect(() => {
    if (!asked.current || (state !== "saved" && state !== "error")) return;
    asked.current = false;
    moveFocus(
      state === "saved" ? savedMark.current : notice.current,
      wrapper.current,
    );
  }, [state]);

  return (
    <>
      {/* The title comes first for screen readers and the keyboard; only
          on narrow screens is Save drawn above it. */}
      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-start sm:justify-between">
        {title}
        {/* 44px tall whether it holds Save or the Saved badge. */}
        <div ref={wrapper} className="flex min-h-11 shrink-0 items-center">
          {done ? (
            <span ref={savedMark} tabIndex={-1} role="status">
              {href !== null ? (
                <Link
                  href={href}
                  aria-label={`Saved. Open ${paper.title}`}
                  className="rounded-full hover:underline"
                >
                  <StatusBadge tone="success">Saved</StatusBadge>
                </Link>
              ) : (
                <StatusBadge tone="success">Saved</StatusBadge>
              )}
            </span>
          ) : (
            <Button
              // Never a submit button: saving must not start a search.
              type="button"
              variant="secondary"
              // Full width on a phone, its own width from 640px up; 44px
              // tall either way.
              className="w-full sm:w-auto"
              onClick={() => {
                asked.current = true;
                save.onSave(paper);
              }}
              disabled={busy}
            >
              {/* The plus gives way to a spinner while saving. */}
              {busy ? (
                <Spinner />
              ) : (
                <svg
                  aria-hidden="true"
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                >
                  <path d="M12 5v14M5 12h14" />
                </svg>
              )}
              {busy ? "Saving…" : "Save"}
            </Button>
          )}
        </div>
      </div>
      {/* After a failure the button reads "Save" again, so it can be tried
          once more. */}
      {problem !== null && (
        <Notice ref={notice} tone="danger" message={problem} />
      )}
    </>
  );
}

/**
 * The fade-up delay for the item at this place in a list: 40ms apart for
 * the first six, none after that, so a long list does not crawl in.
 */
export function arrivalStyle(index: number): React.CSSProperties {
  return {
    "--app-delay": `${index < 6 ? index * 40 : 0}ms`,
  } as React.CSSProperties;
}

function ResultCard({
  paper,
  save,
  relevance,
  index,
}: {
  paper: Paper;
  save?: SaveControl;
  relevance?: RelevanceInfo;
  index: number;
}) {
  const link = safeUrl(paper.url);
  const pdf = safeUrl(paper.pdf_url);
  const citations = citationWords(paper);
  // Shown as one plain line, joined with " · ".
  const meta = [
    kindWords(paper.kinds),
    fieldWords(paper.field_tags),
    languageWords(paper.language),
    paper.open_access === null
      ? null
      : paper.open_access
        ? "Open access"
        : "Not open access",
  ].filter((part): part is string => part !== null && part !== "");

  const title = (
    // Focusable from code only, so "Show more" can bring the keyboard to
    // the first of the newly shown results.
    <h3
      tabIndex={-1}
      className="min-w-0 text-[17px] font-semibold break-words text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:flex-1"
    >
      {link ? (
        <Outside href={link} className={`${TITLE_HIT} hover:underline`}>
          {paper.title}
        </Outside>
      ) : (
        paper.title
      )}
    </h3>
  );

  return (
    <li className="app-fade-up" style={arrivalStyle(index)}>
      <Card className="flex flex-col gap-2 p-5">
        {save !== undefined ? (
          <CardTop paper={paper} save={save} title={title} />
        ) : (
          title
        )}

        <p className="text-sm text-muted">{authorLine(paper.authors)}</p>

        <YearVenue year={paper.year} venue={paper.venue} />

        {meta.length > 0 && (
          <p className="text-sm text-muted">{meta.join(" · ")}</p>
        )}

        {(citations !== null || pdf) && (
          <p className="text-sm">
            {citations !== null &&
              `${citations} ${
                paper.citation_count === 1 ? "citation" : "citations"
              }${citationSource(paper)}`}
            {citations !== null && pdf && " · "}
            {pdf && (
              <Outside href={pdf} className={`${SMALL_HIT} text-primary underline`}>
                PDF
              </Outside>
            )}
          </p>
        )}

        <Abstract text={paper.abstract} />

        <p className="text-sm text-muted">
          Found in:{" "}
          {foundInLinks(paper.sources).map((entry, index) => (
            <span key={entry.key}>
              {index > 0 && ", "}
              {entry.href ? (
                <Outside
                  href={entry.href}
                  className={`${SMALL_HIT} text-primary underline`}
                >
                  {entry.name}
                </Outside>
              ) : (
                entry.name
              )}
            </span>
          ))}
        </p>

        {relevance !== undefined && (
          <div className="flex flex-wrap gap-2">
            <StatusBadge tone="info">
              {`Relevance rank ${relevance.rank}`}
            </StatusBadge>
            {/* Said plainly, because a paper with no abstract was placed on
                less evidence than the others. */}
            {relevance.missingAbstract && (
              <StatusBadge tone="neutral">Ranked without abstract</StatusBadge>
            )}
          </div>
        )}

      </Card>
    </li>
  );
}

/** Asks the list to move the keyboard to one result's title. */
export type FocusRequest = { index: number; tick: number };

export function ResultList({
  results,
  save,
  relevance,
  focus,
}: {
  results: Paper[];
  save?: SaveControl;
  relevance?: Map<string, RelevanceInfo>;
  focus?: FocusRequest | null;
}) {
  const list = useRef<HTMLUListElement | null>(null);

  // Runs once the newly shown results are on the page.
  useEffect(() => {
    if (focus === null || focus === undefined) return;
    const item = list.current?.children.item(focus.index);
    const heading = item?.querySelector<HTMLElement>("h3");
    heading?.focus();
  }, [focus]);

  return (
    <ul ref={list} className="flex flex-col gap-4">
      {results.map((paper, index) => (
        <ResultCard
          key={paper.id}
          index={index}
          paper={paper}
          save={save}
          relevance={relevance?.get(paper.id)}
        />
      ))}
    </ul>
  );
}
