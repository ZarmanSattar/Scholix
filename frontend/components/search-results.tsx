"use client";

import { useState } from "react";
import { SOURCES } from "@/components/preferences-form";
import {
  FIELD_LABELS,
  FILTER_LABELS,
  KIND_LABELS,
  LANGUAGE_LABELS,
} from "@/components/search-filters";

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

function Outside({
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
      className="underline"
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

export function citationLine(paper: Paper): string {
  if (paper.citation_count === null) return "Citations: unknown";
  const named = paper.citation_source
    ? ` (${sourceLabel(paper.citation_source)})`
    : "";
  return `Citations: ${paper.citation_count}${named}`;
}

export function accessLine(value: boolean | null): string {
  if (value === true) return "Open access: yes";
  if (value === false) return "Open access: no";
  return "Open access: unknown";
}

/** Never claim a kind, field or language the sources did not give. */
export function kindLine(kinds: string[]): string {
  if (kinds.length === 0) return "Type: unknown";
  return `Type: ${kinds.map((k) => KIND_LABELS.get(k) ?? k).join(", ")}`;
}

export function fieldLine(tags: string[]): string {
  if (tags.length === 0) return "Field: unknown";
  return `Field: ${tags.map((t) => FIELD_LABELS.get(t) ?? t).join(", ")}`;
}

export function languageLine(value: string | null): string {
  if (!value) return "Language: unknown";
  const key = value.trim().toLowerCase();
  return `Language: ${LANGUAGE_LABELS.get(key) ?? value}`;
}

/** Cut near the limit without splitting a word. */
export function shorten(text: string): string {
  if (text.length <= ABSTRACT_LIMIT) return text;
  const slice = text.slice(0, ABSTRACT_LIMIT);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace > ABSTRACT_LIMIT - 60 ? slice.slice(0, lastSpace) : slice;
  return `${cut.trimEnd()}…`;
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

  const detail = parts.join(" — ");
  if (entry.retry_after_seconds === null) return detail;
  return `${detail} (wait about ${entry.retry_after_seconds} seconds)`;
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
    return <p className="text-sm">No abstract available</p>;
  }

  const long = text.length > ABSTRACT_LIMIT;
  return (
    <div className="text-sm">
      <p>{open || !long ? text : shorten(text)}</p>
      {long && (
        <button
          type="button"
          onClick={() => setOpen((current) => !current)}
          className="mt-1 underline"
        >
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

export function SourceStatusList({ sources }: { sources: SourceStatus[] }) {
  return (
    <ul className="flex flex-col gap-1 border-t border-black pt-3">
      {sources.map((entry) => {
        const applied = filteredAtSourceLine(entry);
        return (
          <li key={entry.source} className="text-sm">
            <span className="font-medium">{sourceLabel(entry.source)}</span>
            {": "}
            {statusDetail(entry)}
            {applied !== null && ` — ${applied}`}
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
    <div className="flex flex-col gap-1 border border-black p-3">
      <p className="font-medium">Hidden by filters: {hidden.total}</p>
      {hidden.reasons.length > 0 && (
        <ul className="text-sm">
          {hidden.reasons.map((reason) => (
            <li key={reason.filter}>{hiddenReasonLine(reason)}</li>
          ))}
        </ul>
      )}
      <p className="text-sm">{HIDDEN_NOTE}</p>
    </div>
  );
}

function SaveButton({
  paper,
  save,
}: {
  paper: Paper;
  save: SaveControl;
}) {
  const state = save.stateFor(paper);
  const problem = save.errorFor(paper);
  const busy = state === "saving";
  const done = state === "saved";

  return (
    <div className="mt-2 flex flex-wrap items-center gap-3">
      <button
        // Never a submit button: saving must not start a search.
        type="button"
        onClick={() => save.onSave(paper)}
        disabled={busy || done}
        className="border border-black bg-black px-4 py-1 text-white disabled:bg-white disabled:text-black"
      >
        {busy ? "Saving…" : done ? "Saved" : "Save"}
      </button>
      {/* After a failure the button reads "Save" again, so it can be tried
          once more. */}
      {problem !== null && <span className="text-sm">{problem}</span>}
    </div>
  );
}

function ResultCard({
  paper,
  save,
  relevance,
}: {
  paper: Paper;
  save?: SaveControl;
  relevance?: RelevanceInfo;
}) {
  const link = safeUrl(paper.url);
  const pdf = safeUrl(paper.pdf_url);

  return (
    <li className="border border-black p-3">
      {relevance !== undefined && (
        <p className="text-sm font-medium">
          Relevance rank {relevance.rank}
          {/* Said plainly, because a paper with no abstract was placed on
              less evidence than the others. */}
          {relevance.missingAbstract && " · Ranked without abstract"}
        </p>
      )}

      <h3 className="font-medium">
        {link ? <Outside href={link}>{paper.title}</Outside> : paper.title}
      </h3>

      <p className="text-sm">{authorLine(paper.authors)}</p>

      <p className="text-sm">
        {paper.year === null ? "Year unknown" : paper.year}
        {" · "}
        {paper.venue ?? "Venue unknown"}
      </p>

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
        {pdf ? <Outside href={pdf}>PDF</Outside> : "PDF: unknown"}
      </p>

      <p className="text-sm">
        Found in:{" "}
        {foundInLinks(paper.sources).map((entry, index) => (
          <span key={entry.key}>
            {index > 0 && ", "}
            {entry.href ? (
              <Outside href={entry.href}>{entry.name}</Outside>
            ) : (
              entry.name
            )}
          </span>
        ))}
      </p>

      <div className="mt-2">
        <Abstract text={paper.abstract} />
      </div>

      {save !== undefined && <SaveButton paper={paper} save={save} />}
    </li>
  );
}

export function ResultList({
  results,
  save,
  relevance,
}: {
  results: Paper[];
  save?: SaveControl;
  relevance?: Map<string, RelevanceInfo>;
}) {
  return (
    <ul className="flex flex-col gap-3">
      {results.map((paper) => (
        <ResultCard
          key={paper.id}
          paper={paper}
          save={save}
          relevance={relevance?.get(paper.id)}
        />
      ))}
    </ul>
  );
}
