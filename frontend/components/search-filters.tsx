"use client";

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

export type Checked = {
  filters: Filters | null;
  problems: string[];
};

/**
 * Turn a draft into what the server should receive.
 *
 * Returns no filters at all when something is wrong, so a bad value never
 * reaches the network.
 */
export function checkDraft(draft: FilterDraft, enabled: string[]): Checked {
  const problems: string[] = [];
  const filters: Filters = {};

  const yearFrom = draft.yearFrom.trim();
  const yearTo = draft.yearTo.trim();
  let from: number | null = null;
  let to: number | null = null;

  if (yearFrom !== "") {
    from = wholeNumber(yearFrom);
    if (from === null || from < YEAR_MIN || from > YEAR_MAX) {
      problems.push(`Year from must be between ${YEAR_MIN} and ${YEAR_MAX}.`);
    } else {
      filters.year_from = from;
    }
  }
  if (yearTo !== "") {
    to = wholeNumber(yearTo);
    if (to === null || to < YEAR_MIN || to > YEAR_MAX) {
      problems.push(`Year to must be between ${YEAR_MIN} and ${YEAR_MAX}.`);
    } else {
      filters.year_to = to;
    }
  }
  if (
    filters.year_from !== undefined &&
    filters.year_to !== undefined &&
    filters.year_from > filters.year_to
  ) {
    problems.push("Year from must not be later than year to.");
  }

  if (draft.types.length > 0) filters.types = [...draft.types];

  const citations = draft.minCitations.trim();
  if (citations !== "") {
    const value = wholeNumber(citations);
    if (value === null || value < CITATIONS_MIN || value > CITATIONS_MAX) {
      problems.push(
        `Minimum citations must be a whole number between ${CITATIONS_MIN} and ${CITATIONS_MAX}.`,
      );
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
      problems.push(`Venue must be ${VENUE_MAX} characters or fewer.`);
    } else {
      filters.venue = venue;
    }
  }

  const ticked = enabled.filter((name) => draft.sources.includes(name));
  if (enabled.length > 0 && ticked.length === 0) {
    problems.push("Tick at least one source.");
  } else if (ticked.length < enabled.length) {
    // Only narrow when something has actually been left out.
    filters.sources = ticked;
  }

  if (problems.length > 0) return { filters: null, problems };
  return { filters, problems: [] };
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

export default function SearchFilters({
  draft,
  enabled,
  problems,
  onChange,
  onClear,
}: {
  draft: FilterDraft;
  enabled: string[];
  problems: string[];
  onChange: (next: FilterDraft) => void;
  onClear: () => void;
}) {
  function set<K extends keyof FilterDraft>(key: K, value: FilterDraft[K]) {
    onChange({ ...draft, [key]: value });
  }

  function toggleIn(key: "types" | "sources", value: string) {
    const current = draft[key];
    const next = current.includes(value)
      ? current.filter((entry) => entry !== value)
      : [...current, value];
    onChange({ ...draft, [key]: next });
  }

  return (
    <div className="flex flex-col gap-4 border border-black p-3">
      <div className="flex flex-wrap gap-4">
        <label className="flex flex-col gap-1">
          <span className="font-medium">Year from</span>
          <input
            type="text"
            inputMode="numeric"
            value={draft.yearFrom}
            maxLength={4}
            onChange={(event) => set("yearFrom", event.target.value)}
            className="w-24 border border-black bg-white px-2 py-1"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">Year to</span>
          <input
            type="text"
            inputMode="numeric"
            value={draft.yearTo}
            maxLength={4}
            onChange={(event) => set("yearTo", event.target.value)}
            className="w-24 border border-black bg-white px-2 py-1"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">Minimum citations</span>
          <input
            type="text"
            inputMode="numeric"
            value={draft.minCitations}
            maxLength={7}
            onChange={(event) => set("minCitations", event.target.value)}
            className="w-32 border border-black bg-white px-2 py-1"
          />
        </label>
      </div>

      <fieldset className="flex flex-col gap-1">
        <legend className="font-medium">Paper type</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {KINDS.map(([value, label]) => (
            <label key={value} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={draft.types.includes(value)}
                onChange={() => toggleIn("types", value)}
                className="accent-black"
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
        <span className="text-sm">None ticked means any type.</span>
      </fieldset>

      <fieldset className="flex flex-col gap-1">
        <legend className="font-medium">Sources</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {enabled.map((value) => (
            <label key={value} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={draft.sources.includes(value)}
                onChange={() => toggleIn("sources", value)}
                className="accent-black"
              />
              <span>{filterSourceLabel(value)}</span>
            </label>
          ))}
        </div>
        <span className="text-sm">
          Only sources switched on in Preferences can be searched. All ticked
          searches them all.
        </span>
      </fieldset>

      <div className="flex flex-wrap gap-4">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={draft.openAccess}
            onChange={(event) => set("openAccess", event.target.checked)}
            className="accent-black"
          />
          <span>Open access only</span>
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={draft.hasPdf}
            onChange={(event) => set("hasPdf", event.target.checked)}
            className="accent-black"
          />
          <span>Has a PDF link</span>
        </label>
      </div>

      <div className="flex flex-wrap gap-4">
        <label className="flex flex-col gap-1">
          <span className="font-medium">Field of study</span>
          <select
            value={draft.field}
            onChange={(event) => set("field", event.target.value)}
            className="border border-black bg-white px-2 py-1"
          >
            <option value="">Any field</option>
            {FIELDS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="font-medium">Language</span>
          <select
            value={draft.language}
            onChange={(event) => set("language", event.target.value)}
            className="border border-black bg-white px-2 py-1"
          >
            <option value="">Any language</option>
            {LANGUAGES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="font-medium">Venue contains</span>
          <input
            type="text"
            value={draft.venue}
            maxLength={VENUE_MAX}
            onChange={(event) => set("venue", event.target.value)}
            className="border border-black bg-white px-2 py-1"
          />
        </label>
      </div>

      {problems.length > 0 && (
        <ul className="border border-black p-3">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}

      <div>
        <button
          type="button"
          onClick={onClear}
          className="border border-black bg-white px-4 py-1"
        >
          Clear filters
        </button>
      </div>
    </div>
  );
}
