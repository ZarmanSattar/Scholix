"use client";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  checkboxClass,
  errorClass,
  hintClass,
  inputClass,
  labelClass,
  selectClass,
} from "@/components/ui/field";
import { SOURCES } from "@/components/preferences-form";

/** What the server accepts. Only the values that are set are sent. */
export type Filters = {
  year_from?: number;
  year_to?: number;
  types?: string[];
  sources?: string[];
  min_citations?: number;
  open_access?: boolean;
  has_pdf?: boolean;
  field?: string;
  venue?: string;
  language?: string;
};

/** What the form holds while it is being edited. */
export type FilterDraft = {
  yearFrom: string;
  yearTo: string;
  types: string[];
  sources: string[];
  minCitations: string;
  openAccess: boolean;
  hasPdf: boolean;
  field: string;
  venue: string;
  language: string;
};

export const YEAR_MIN = 1900;
export const YEAR_MAX = 2100;
export const CITATIONS_MIN = 1;
export const CITATIONS_MAX = 1000000;
export const VENUE_MAX = 100;

export const KINDS: ReadonlyArray<[string, string]> = [
  ["journal_article", "Journal article"],
  ["conference_paper", "Conference paper"],
  ["preprint", "Preprint"],
  ["review", "Review"],
  ["book", "Book"],
  ["other", "Other"],
];

export const FIELDS: ReadonlyArray<[string, string]> = [
  ["computer_science", "Computer science"],
  ["mathematics", "Mathematics"],
  ["physics", "Physics"],
  ["engineering", "Engineering"],
  ["medicine", "Medicine"],
  ["biology", "Biology"],
  ["chemistry", "Chemistry"],
  ["social_sciences", "Social sciences"],
  ["economics", "Economics"],
  ["psychology", "Psychology"],
];

export const LANGUAGES: ReadonlyArray<[string, string]> = [
  ["en", "English"],
  ["zh", "Chinese"],
  ["es", "Spanish"],
  ["de", "German"],
  ["fr", "French"],
  ["pt", "Portuguese"],
  ["ja", "Japanese"],
  ["ar", "Arabic"],
  ["ru", "Russian"],
  ["ur", "Urdu"],
];

export const KIND_LABELS = new Map<string, string>(KINDS);
export const FIELD_LABELS = new Map<string, string>(FIELDS);
export const LANGUAGE_LABELS = new Map<string, string>(LANGUAGES);

/** How each hidden-paper reason is named to the reader. */
export const FILTER_LABELS = new Map<string, string>([
  ["year", "year"],
  ["type", "type"],
  ["citations", "citations"],
  ["open_access", "open access"],
  ["pdf", "PDF"],
  ["field", "field of study"],
  ["venue", "venue"],
  ["language", "language"],
]);

const SOURCE_LABELS = new Map<string, string>(
  SOURCES.map((entry) => [entry.value as string, entry.label as string]),
);

export function filterSourceLabel(value: string): string {
  return SOURCE_LABELS.get(value) ?? value;
}

export function emptyDraft(enabled: string[]): FilterDraft {
  return {
    yearFrom: "",
    yearTo: "",
    types: [],
    // Everything on means "no source filter at all".
    sources: [...enabled],
    minCitations: "",
    openAccess: false,
    hasPdf: false,
    field: "",
    venue: "",
    language: "",
  };
}

/** Build a draft from saved filter values, keeping only enabled sources. */
export function draftFromFilters(
  filters: Filters,
  enabled: string[],
): FilterDraft {
  const chosen = Array.isArray(filters.sources)
    ? enabled.filter((name) => filters.sources?.includes(name))
    : [...enabled];
  return {
    yearFrom: filters.year_from === undefined ? "" : String(filters.year_from),
    yearTo: filters.year_to === undefined ? "" : String(filters.year_to),
    types: Array.isArray(filters.types) ? [...filters.types] : [],
    sources: chosen,
    minCitations:
      filters.min_citations === undefined ? "" : String(filters.min_citations),
    openAccess: filters.open_access === true,
    hasPdf: filters.has_pdf === true,
    field: typeof filters.field === "string" ? filters.field : "",
    venue: typeof filters.venue === "string" ? filters.venue : "",
    language: typeof filters.language === "string" ? filters.language : "",
  };
}

function wholeNumber(text: string): number | null {
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : null;
}

/** What is wrong, under the field it belongs to. */
export type FilterErrors = Partial<
  Record<"yearFrom" | "yearTo" | "minCitations" | "venue" | "sources", string>
>;

export type Checked = {
  filters: Filters | null;
  errors: FilterErrors;
};

/**
 * Turn a draft into what the server should receive.
 *
 * Returns no filters at all when something is wrong, so a bad value never
 * reaches the network.
 */
export function checkDraft(draft: FilterDraft, enabled: string[]): Checked {
  const errors: FilterErrors = {};
  const filters: Filters = {};

  const yearFrom = draft.yearFrom.trim();
  const yearTo = draft.yearTo.trim();
  let from: number | null = null;
  let to: number | null = null;

  if (yearFrom !== "") {
    from = wholeNumber(yearFrom);
    if (from === null || from < YEAR_MIN || from > YEAR_MAX) {
      errors.yearFrom = `Year from must be between ${YEAR_MIN} and ${YEAR_MAX}.`;
    } else {
      filters.year_from = from;
    }
  }
  if (yearTo !== "") {
    to = wholeNumber(yearTo);
    if (to === null || to < YEAR_MIN || to > YEAR_MAX) {
      errors.yearTo = `Year to must be between ${YEAR_MIN} and ${YEAR_MAX}.`;
    } else {
      filters.year_to = to;
    }
  }
  if (
    filters.year_from !== undefined &&
    filters.year_to !== undefined &&
    filters.year_from > filters.year_to
  ) {
    errors.yearFrom = "Year from must not be later than year to.";
  }

  if (draft.types.length > 0) filters.types = [...draft.types];

  const citations = draft.minCitations.trim();
  if (citations !== "") {
    const value = wholeNumber(citations);
    if (value === null || value < CITATIONS_MIN || value > CITATIONS_MAX) {
      errors.minCitations = `Minimum citations must be a whole number between ${CITATIONS_MIN} and ${CITATIONS_MAX.toLocaleString("en-US")}.`;
    } else {
      filters.min_citations = value;
    }
  }

  if (draft.openAccess) filters.open_access = true;
  if (draft.hasPdf) filters.has_pdf = true;
  if (draft.field !== "") filters.field = draft.field;
  if (draft.language !== "") filters.language = draft.language;

  const venue = draft.venue.trim().replace(/\s+/g, " ");
  if (venue !== "") {
    if (venue.length > VENUE_MAX) {
      errors.venue = `Venue must be ${VENUE_MAX} characters or fewer.`;
    } else {
      filters.venue = venue;
    }
  }

  const ticked = enabled.filter((name) => draft.sources.includes(name));
  if (enabled.length > 0 && ticked.length === 0) {
    errors.sources = "Tick at least one source.";
  } else if (ticked.length < enabled.length) {
    // Only narrow when something has actually been left out.
    filters.sources = ticked;
  }

  return { filters: Object.keys(errors).length > 0 ? null : filters, errors };
}

/** How many filters the reader has switched on. */
export function countFilters(filters: Filters): number {
  let count = 0;
  if (filters.year_from !== undefined || filters.year_to !== undefined) count += 1;
  if (filters.types !== undefined) count += 1;
  if (filters.sources !== undefined) count += 1;
  if (filters.min_citations !== undefined) count += 1;
  if (filters.open_access !== undefined) count += 1;
  if (filters.has_pdf !== undefined) count += 1;
  if (filters.field !== undefined) count += 1;
  if (filters.venue !== undefined) count += 1;
  if (filters.language !== undefined) count += 1;
  return count;
}

/** A tick box and its words: one 44px row, all of it clickable. */
const ROW_CLASS = "flex min-h-11 cursor-pointer items-center gap-2 pr-2";

function errorId(field: keyof FilterErrors): string {
  return `filter-error-${field}`;
}

function FieldError({
  field,
  errors,
}: {
  field: keyof FilterErrors;
  errors: FilterErrors;
}) {
  if (errors[field] === undefined) return null;
  return (
    <span id={errorId(field)} className={errorClass}>
      {errors[field]}
    </span>
  );
}

export default function SearchFilters({
  draft,
  enabled,
  errors,
  onChange,
  onClear,
}: {
  draft: FilterDraft;
  enabled: string[];
  errors: FilterErrors;
  onChange: (next: FilterDraft) => void;
  onClear: () => void;
}) {
  function set<K extends keyof FilterDraft>(key: K, value: FilterDraft[K]) {
    onChange({ ...draft, [key]: value });
  }

  /** Ties a field to its own error while it has one. */
  function invalid(field: keyof FilterErrors) {
    return errors[field] === undefined
      ? {}
      : { "aria-invalid": true, "aria-describedby": errorId(field) };
  }

  function toggleIn(key: "types" | "sources", value: string) {
    const current = draft[key];
    const next = current.includes(value)
      ? current.filter((entry) => entry !== value)
      : [...current, value];
    onChange({ ...draft, [key]: next });
  }

  return (
    <Card className="grid grid-cols-1 gap-x-6 gap-y-4 p-5 md:grid-cols-2">
      <div className="contents">
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-1.5">
            <span className={labelClass}>Year from</span>
            <input
              type="text"
              inputMode="numeric"
              value={draft.yearFrom}
              maxLength={4}
              onChange={(event) => set("yearFrom", event.target.value)}
              className={inputClass}
              {...invalid("yearFrom")}
            />
          </label>
          <FieldError field="yearFrom" errors={errors} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-1.5">
            <span className={labelClass}>Year to</span>
            <input
              type="text"
              inputMode="numeric"
              value={draft.yearTo}
              maxLength={4}
              onChange={(event) => set("yearTo", event.target.value)}
              className={inputClass}
              {...invalid("yearTo")}
            />
          </label>
          <FieldError field="yearTo" errors={errors} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-1.5">
            <span className={labelClass}>Minimum citations</span>
            <input
              type="text"
              inputMode="numeric"
              value={draft.minCitations}
              maxLength={7}
              onChange={(event) => set("minCitations", event.target.value)}
              className={inputClass}
              {...invalid("minCitations")}
            />
          </label>
          <FieldError field="minCitations" errors={errors} />
        </div>
      </div>

      <fieldset className="flex min-w-0 flex-col gap-1.5 md:col-span-2">
        <legend className={`mb-1.5 ${labelClass}`}>Paper type</legend>
        <div className="flex flex-wrap gap-x-4">
          {KINDS.map(([value, label]) => (
            <label key={value} className={ROW_CLASS}>
              <input
                type="checkbox"
                checked={draft.types.includes(value)}
                onChange={() => toggleIn("types", value)}
                className={checkboxClass}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
        <span className={hintClass}>None ticked means any type.</span>
      </fieldset>

      <fieldset className="flex min-w-0 flex-col gap-1.5 md:col-span-2">
        <legend className={`mb-1.5 ${labelClass}`}>Sources</legend>
        <div className="flex flex-wrap gap-x-4">
          {enabled.map((value) => (
            <label key={value} className={ROW_CLASS}>
              <input
                type="checkbox"
                checked={draft.sources.includes(value)}
                onChange={() => toggleIn("sources", value)}
                className={checkboxClass}
                {...invalid("sources")}
              />
              <span>{filterSourceLabel(value)}</span>
            </label>
          ))}
        </div>
        <span className={hintClass}>
          Only sources switched on in Preferences can be searched. Leave all
          ticked to search every source.
        </span>
        <FieldError field="sources" errors={errors} />
      </fieldset>

      <div className="flex flex-wrap gap-x-4 md:col-span-2">
        <label className={ROW_CLASS}>
          <input
            type="checkbox"
            checked={draft.openAccess}
            onChange={(event) => set("openAccess", event.target.checked)}
            className={checkboxClass}
          />
          <span>Open access only</span>
        </label>
        <label className={ROW_CLASS}>
          <input
            type="checkbox"
            checked={draft.hasPdf}
            onChange={(event) => set("hasPdf", event.target.checked)}
            className={checkboxClass}
          />
          <span>Has a PDF link</span>
        </label>
      </div>

      <div className="contents">
        <label className="flex flex-col gap-1.5">
          <span className={labelClass}>Field of study</span>
          <select
            value={draft.field}
            onChange={(event) => set("field", event.target.value)}
            className={selectClass}
          >
            <option value="">Any field</option>
            {FIELDS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1.5">
          <span className={labelClass}>Language</span>
          <select
            value={draft.language}
            onChange={(event) => set("language", event.target.value)}
            className={selectClass}
          >
            <option value="">Any language</option>
            {LANGUAGES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>

        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-1.5">
            <span className={labelClass}>Venue contains</span>
            <input
              type="text"
              value={draft.venue}
              maxLength={VENUE_MAX}
              onChange={(event) => set("venue", event.target.value)}
              className={inputClass}
              {...invalid("venue")}
            />
          </label>
          <FieldError field="venue" errors={errors} />
        </div>
      </div>

      <div className="md:col-span-2">
        <Button type="button" variant="secondary" onClick={onClear}>
          Clear filters
        </Button>
      </div>
    </Card>
  );
}
