"use client";

import { useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { Button } from "@/components/ui/button";
import {
  checkboxClass,
  hintClass,
  inputClass,
  labelClass,
  selectClass,
} from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { moveFocus } from "@/lib/focus";
import {
  SERVICE_DOWN,
  SIGN_IN_FAILED,
  SOMETHING_WRONG,
  UNREACHABLE,
} from "@/lib/paper-api";

export type Profile = {
  academic_role: string | null;
  institution: string | null;
  research_interests: string[];
  citation_style: string;
  enabled_sources: string[];
};

export const CITATION_STYLES = ["IEEE", "APA", "MLA"] as const;

export const SOURCES = [
  { value: "semantic_scholar", label: "Semantic Scholar" },
  { value: "openalex", label: "OpenAlex" },
  { value: "arxiv", label: "arXiv" },
  { value: "crossref", label: "Crossref" },
] as const;

type Status =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved" }
  // With the field the server refused, when it named one.
  | { kind: "error"; message: string; field?: string };

const MAX_ROLE = 100;
const MAX_INSTITUTION = 200;
const MAX_INTERESTS = 20;
const MAX_INTEREST = 80;

const REFUSED = new Map<string, string>([
  ["academic_role", `Academic role can be at most ${MAX_ROLE} characters.`],
  ["institution", `Institution can be at most ${MAX_INSTITUTION} characters.`],
  [
    "research_interests",
    `Research interests can list at most ${MAX_INTERESTS} entries.`,
  ],
  ["citation_style", "Citation style was not accepted. Choose another one."],
  ["enabled_sources", "Sources were not accepted. Check the ticked ones."],
]);

const ERROR_ID = "preferences-error";

/** Turn a 422 into one sentence about the first field it names. */
async function refusal(
  response: Response,
): Promise<{ message: string; field?: string }> {
  try {
    const body = (await response.json()) as {
      detail?: { loc?: unknown[] }[];
    };
    // Reads like ["body", "research_interests", 3].
    const loc = body.detail?.[0]?.loc ?? [];
    const field = String(loc[1]);
    if (field === "research_interests" && loc.length > 2) {
      return {
        message: `Each interest can be at most ${MAX_INTEREST} characters.`,
        field,
      };
    }
    const message = REFUSED.get(field);
    if (message !== undefined) return { message, field };
  } catch {
    // Fall through to the general message.
  }
  return { message: SOMETHING_WRONG };
}

function selected(profile: Profile): Record<string, boolean> {
  const enabled = new Set(profile.enabled_sources);
  return Object.fromEntries(
    SOURCES.map((source) => [source.value, enabled.has(source.value)]),
  );
}

// A fieldset drawn as a card. Its legend is the card title: floated so it
// sits inside the padding, pulled out to the edges so its hairline spans
// the card like CardHeader's, and cleared by the body that follows.
const groupCardClass =
  "h-full min-w-0 rounded-xl border border-line bg-card p-5";
const groupClass =
  "float-left -mx-5 -mt-5 mb-5 w-[calc(100%+2.5rem)] border-b border-line px-5 py-4 text-[17px] font-semibold text-ink";

export default function PreferencesForm({
  apiBase,
  profile,
}: {
  apiBase: string;
  profile: Profile;
}) {
  const { getToken } = useAuth();

  const [academicRole, setAcademicRole] = useState(profile.academic_role ?? "");
  const [institution, setInstitution] = useState(profile.institution ?? "");
  const [interests, setInterests] = useState(
    profile.research_interests.join(", "),
  );
  const [citationStyle, setCitationStyle] = useState(profile.citation_style);
  const [sources, setSources] = useState(() => selected(profile));

  const [status, setStatus] = useState<Status>({ kind: "idle" });

  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  const form = useRef<HTMLFormElement | null>(null);
  const notice = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (status.kind === "saved" || status.kind === "error") {
      moveFocus(notice.current, form.current);
    }
  }, [status]);

  /** Ties a field to the error while the server's refusal is about it. */
  function invalid(field: string) {
    return status.kind === "error" && status.field === field
      ? { "aria-invalid": true, "aria-describedby": ERROR_ID }
      : {};
  }

  const enabledSources = SOURCES.filter((source) => sources[source.value]).map(
    (source) => source.value,
  );
  const noneEnabled = enabledSources.length === 0;
  const saving = status.kind === "saving";

  async function save() {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const signal = controller.signal;

    setStatus({ kind: "saving" });

    let token: string | null = null;
    try {
      token = await getToken();
    } catch {
      // Never surface or log the token or the underlying error.
      token = null;
    }

    if (signal.aborted) return;

    if (!token) {
      setStatus({
        kind: "error",
        message: SIGN_IN_FAILED,
      });
      return;
    }

    const body = {
      academic_role: academicRole.trim() === "" ? null : academicRole.trim(),
      institution: institution.trim() === "" ? null : institution.trim(),
      research_interests: interests
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item !== ""),
      citation_style: citationStyle,
      enabled_sources: enabledSources,
    };

    let response: Response;
    try {
      response = await fetch(`${apiBase}/api/v1/me`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch (error) {
      if (signal.aborted || (error as Error)?.name === "AbortError") return;
      setStatus({
        kind: "error",
        message: UNREACHABLE,
      });
      return;
    }

    if (signal.aborted) return;

    if (!response.ok) {
      if (response.status === 422) {
        const refused = await refusal(response);
        if (signal.aborted) return;
        setStatus({ kind: "error", ...refused });
        return;
      }
      setStatus({
        kind: "error",
        message:
          response.status === 401
            ? SIGN_IN_FAILED
            : response.status === 503
              ? SERVICE_DOWN
              : SOMETHING_WRONG,
      });
      return;
    }

    try {
      const cleaned = (await response.json()) as Profile;
      if (signal.aborted) return;
      // Show exactly what the server stored, not what was typed.
      setAcademicRole(cleaned.academic_role ?? "");
      setInstitution(cleaned.institution ?? "");
      setInterests(cleaned.research_interests.join(", "));
      setCitationStyle(cleaned.citation_style);
      setSources(selected(cleaned));
      setStatus({ kind: "saved" });
    } catch {
      if (signal.aborted) return;
      setStatus({
        kind: "error",
        message: "Your preferences were saved, but the reply was unreadable.",
      });
    }
  }

  return (
    <form
      ref={form}
      // Two columns from lg up need the page's full width.
      className="max-w-xl lg:max-w-none"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="flex flex-col gap-6">
        {/* One column below lg; side by side from lg up. */}
        <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-2">
          <fieldset className={groupCardClass}>
            <legend className={groupClass}>About you</legend>
            <div className="clear-both flex flex-col gap-4">
              <label className="flex flex-col gap-1.5">
                <span className={labelClass}>Academic role</span>
                <input
                  type="text"
                  value={academicRole}
                  maxLength={MAX_ROLE}
                  placeholder="e.g. PhD student"
                  onChange={(event) => setAcademicRole(event.target.value)}
                  className={inputClass}
                  {...invalid("academic_role")}
                />
              </label>

              <label className="flex flex-col gap-1.5">
                <span className={labelClass}>Institution</span>
                <input
                  type="text"
                  value={institution}
                  maxLength={MAX_INSTITUTION}
                  placeholder="e.g. COMSATS University Islamabad"
                  onChange={(event) => setInstitution(event.target.value)}
                  className={inputClass}
                  {...invalid("institution")}
                />
              </label>

              <label className="flex flex-col gap-1.5">
                <span className={labelClass}>Research interests</span>
                <input
                  type="text"
                  value={interests}
                  placeholder="e.g. graph neural networks"
                  onChange={(event) => setInterests(event.target.value)}
                  className={inputClass}
                  {...invalid("research_interests")}
                />
                <span className={hintClass}>
                  Separate with commas. At most {MAX_INTERESTS}, each up to{" "}
                  {MAX_INTEREST} characters.
                </span>
              </label>

              <label className="flex flex-col gap-1.5">
                <span className={labelClass}>Citation style</span>
                <select
                  value={citationStyle}
                  onChange={(event) => setCitationStyle(event.target.value)}
                  className={selectClass}
                  {...invalid("citation_style")}
                >
                  {CITATION_STYLES.map((style) => (
                    <option key={style} value={style}>
                      {style}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </fieldset>

          <fieldset className={groupCardClass}>
            <legend className={groupClass}>Search sources</legend>
            <div className="clear-both flex flex-col gap-2">
              {SOURCES.map((source) => (
                // The whole row ticks the box; a ticked row is tinted.
                <label
                  key={source.value}
                  className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3 transition-colors duration-150 ${
                    sources[source.value]
                      ? "border-primary bg-tint/40"
                      : "border-line hover:bg-page"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={sources[source.value]}
                    onChange={(event) =>
                      setSources((current) => ({
                        ...current,
                        [source.value]: event.target.checked,
                      }))
                    }
                    className={checkboxClass}
                    {...invalid("enabled_sources")}
                  />
                  <span>{source.label}</span>
                </label>
              ))}
              <span className={hintClass}>Queries go only to enabled sources.</span>
              {noneEnabled && (
                <Notice
                  tone="warning"
                  message="No sources are enabled, so searches will return nothing."
                />
              )}
            </div>
          </fieldset>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
          {status.kind === "saved" && (
            <Notice ref={notice} tone="success" message="Saved" />
          )}
        </div>

        {status.kind === "error" && (
          <Notice
            ref={notice}
            tone="danger"
            message={<span id={ERROR_ID}>{status.message}</span>}
          />
        )}
      </div>
    </form>
  );
}
