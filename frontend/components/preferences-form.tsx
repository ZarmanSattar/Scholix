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
  | { kind: "error"; message: string };

function selected(profile: Profile): Record<string, boolean> {
  const enabled = new Set(profile.enabled_sources);
  return Object.fromEntries(
    SOURCES.map((source) => [source.value, enabled.has(source.value)]),
  );
}

function sourceLabel(value: string): string {
  return SOURCES.find((source) => source.value === value)?.label ?? value;
}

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
  const [stored, setStored] = useState<Profile | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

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
        message: "Your sign-in was not accepted. Please sign in again.",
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
        message: `Could not reach the server at ${apiBase}. Is the backend running?`,
      });
      return;
    }

    if (signal.aborted) return;

    if (!response.ok) {
      let message: string;
      if (response.status === 422) {
        message =
          "Some of these values were not accepted. The role can be up to 100 characters, the institution up to 200, and there can be at most 20 interests of up to 80 characters each.";
      } else if (response.status === 401) {
        message = "Your sign-in was not accepted. Please sign in again.";
      } else if (response.status === 503) {
        message =
          "The sign-in service is unavailable. Please try again in a moment.";
      } else {
        message = `Something went wrong saving your preferences (HTTP ${response.status}).`;
      }
      setStatus({ kind: "error", message });
      return;
    }

    try {
      const cleaned = (await response.json()) as Profile;
      if (signal.aborted) return;
      // Show exactly what the server stored, not what was typed.
      setStored(cleaned);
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
      className="max-w-xl"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="flex flex-col gap-4">
        <label className="flex flex-col gap-1.5">
          <span className={labelClass}>Academic role</span>
          <input
            type="text"
            value={academicRole}
            maxLength={100}
            onChange={(event) => setAcademicRole(event.target.value)}
            className={inputClass}
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className={labelClass}>Institution</span>
          <input
            type="text"
            value={institution}
            maxLength={200}
            onChange={(event) => setInstitution(event.target.value)}
            className={inputClass}
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className={labelClass}>Research interests</span>
          <input
            type="text"
            value={interests}
            onChange={(event) => setInterests(event.target.value)}
            className={inputClass}
          />
          <span className={hintClass}>
            Separate with commas. At most 20, each up to 80 characters.
          </span>
        </label>

        <label className="flex flex-col gap-1.5">
          <span className={labelClass}>Citation style</span>
          <select
            value={citationStyle}
            onChange={(event) => setCitationStyle(event.target.value)}
            className={selectClass}
          >
            {CITATION_STYLES.map((style) => (
              <option key={style} value={style}>
                {style}
              </option>
            ))}
          </select>
        </label>

        <fieldset className="mt-2 flex flex-col gap-2">
          <legend className={`mb-2 ${labelClass}`}>Sources</legend>
          {SOURCES.map((source) => (
            <label key={source.value} className="flex items-center gap-2">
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
              />
              <span>{source.label}</span>
            </label>
          ))}
          <span className={hintClass}>Queries go only to enabled providers.</span>
          {noneEnabled && (
            <Notice
              tone="warning"
              message="No providers are enabled, so searches will return nothing."
            />
          )}
        </fieldset>

        <div className="mt-2 flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
          {status.kind === "saved" && <Notice tone="success" message="Saved" />}
        </div>

        {status.kind === "error" && (
          <Notice tone="danger" message={status.message} />
        )}

        {status.kind === "saved" && stored && (
          <dl className="mt-2 grid grid-cols-[minmax(0,12rem)_1fr] gap-x-4 gap-y-2 border-t border-line pt-6">
            <dt className={labelClass}>Saved role</dt>
            <dd>{stored.academic_role ?? "Not set"}</dd>

            <dt className={labelClass}>Saved institution</dt>
            <dd>{stored.institution ?? "Not set"}</dd>

            <dt className={labelClass}>Saved interests</dt>
            <dd>
              {stored.research_interests.length > 0
                ? stored.research_interests.join(", ")
                : "Not set"}
            </dd>

            <dt className={labelClass}>Saved citation style</dt>
            <dd>{stored.citation_style}</dd>

            <dt className={labelClass}>Saved sources</dt>
            <dd>
              {stored.enabled_sources.length > 0
                ? stored.enabled_sources.map(sourceLabel).join(", ")
                : "None"}
            </dd>
          </dl>
        )}
      </div>
    </form>
  );
}
