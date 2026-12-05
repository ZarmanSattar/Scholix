"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import {
  type Filters,
  countFilters,
  filterSourceLabel,
} from "@/components/search-filters";

const MAX_NAME = 60;

export type Preset = {
  id: string;
  name: string;
  filters: Filters;
  created_at: string;
};

type Status = { kind: "error" | "note"; text: string } | null;

function signInFailed(): string {
  return "Your sign-in was not accepted. Please sign in again.";
}

function serviceDown(): string {
  return "The sign-in service is unavailable. Please try again in a moment.";
}

function unreachable(apiBase: string): string {
  return `Could not reach the server at ${apiBase}. Is the backend running?`;
}

/** Read the server's own message, so its wording is the one shown. */
async function detailOf(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { detail?: unknown };
    if (typeof body.detail === "string") return body.detail;
  } catch {
    // Fall through to the general message.
  }
  return fallback;
}

export default function FilterPresets({
  apiBase,
  enabled,
  current,
  onApply,
}: {
  apiBase: string;
  enabled: string[];
  current: Filters | null;
  onApply: (filters: Filters) => void;
}) {
  const { getToken } = useAuth();

  const [presets, setPresets] = useState<Preset[] | null>(null);
  const [chosen, setChosen] = useState("");
  const [name, setName] = useState("");
  const [working, setWorking] = useState(false);
  const [status, setStatus] = useState<Status>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const aborts = abortRef;
    return () => aborts.current?.abort();
  }, []);

  const token = useCallback(async (): Promise<string | null> => {
    try {
      return await getToken();
    } catch {
      // Never surface or log the token or the underlying error.
      return null;
    }
  }, [getToken]);

  /** Fetch the presets and hand back the outcome, touching no state. */
  const fetchPresets = useCallback(
    async (
      signal: AbortSignal,
    ): Promise<{ rows: Preset[] } | { error: string } | null> => {
      const bearer = await token();
      if (signal.aborted) return null;
      if (!bearer) return { error: signInFailed() };

      let response: Response;
      try {
        response = await fetch(`${apiBase}/api/v1/filter-presets`, {
          method: "GET",
          headers: { Authorization: `Bearer ${bearer}` },
          signal,
        });
      } catch (caught) {
        if (signal.aborted || (caught as Error)?.name === "AbortError") {
          return null;
        }
        return { error: unreachable(apiBase) };
      }

      if (signal.aborted) return null;

      if (!response.ok) {
        if (response.status === 401) return { error: signInFailed() };
        if (response.status === 503) return { error: serviceDown() };
        return {
          error: `Could not load your presets (HTTP ${response.status}).`,
        };
      }

      try {
        const rows = (await response.json()) as Preset[];
        if (signal.aborted) return null;
        return { rows };
      } catch {
        if (signal.aborted) return null;
        return { error: "The server sent a response we could not read." };
      }
    },
    [apiBase, token],
  );

  useEffect(() => {
    const controller = new AbortController();
    abortRef.current = controller;

    async function start() {
      const outcome = await fetchPresets(controller.signal);
      if (outcome === null || controller.signal.aborted) return;
      if ("error" in outcome) {
        setStatus({ kind: "error", text: outcome.error });
        return;
      }
      setPresets(outcome.rows);
    }

    void start();
    return () => controller.abort();
  }, [fetchPresets]);

  function fresh(): AbortSignal {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    return controller.signal;
  }

  async function save() {
    const trimmed = name.trim().replace(/\s+/g, " ");
    if (trimmed === "") {
      setStatus({ kind: "error", text: "Give the preset a name." });
      return;
    }
    if (current === null) {
      setStatus({
        kind: "error",
        text: "Fix the filters above before saving them.",
      });
      return;
    }
    if (countFilters(current) === 0) {
      setStatus({ kind: "error", text: "Set at least one filter to save." });
      return;
    }

    const signal = fresh();
    setWorking(true);
    setStatus(null);

    const bearer = await token();
    if (signal.aborted) return;
    if (!bearer) {
      setWorking(false);
      setStatus({ kind: "error", text: signInFailed() });
      return;
    }

    let response: Response;
    try {
      response = await fetch(`${apiBase}/api/v1/filter-presets`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearer}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: trimmed, filters: current }),
        signal,
      });
    } catch (caught) {
      if (signal.aborted || (caught as Error)?.name === "AbortError") return;
      setWorking(false);
      setStatus({ kind: "error", text: unreachable(apiBase) });
      return;
    }

    if (signal.aborted) return;
    setWorking(false);

    if (!response.ok) {
      const fallback =
        response.status === 401
          ? signInFailed()
          : response.status === 503
            ? serviceDown()
            : `Could not save the preset (HTTP ${response.status}).`;
      // A 409 carries the server's own wording, which is the clearest.
      setStatus({ kind: "error", text: await detailOf(response, fallback) });
      return;
    }

    try {
      const created = (await response.json()) as Preset;
      if (signal.aborted) return;
      setPresets((rows) =>
        [...(rows ?? []), created].sort((left, right) =>
          left.name.toLowerCase().localeCompare(right.name.toLowerCase()),
        ),
      );
      setName("");
      setStatus({ kind: "note", text: `Saved "${created.name}".` });
    } catch {
      if (signal.aborted) return;
      setStatus({
        kind: "error",
        text: "The preset may have been saved, but the reply was unreadable.",
      });
    }
  }

  async function remove(id: string) {
    const signal = fresh();
    setWorking(true);
    setStatus(null);
    setConfirming(null);

    const bearer = await token();
    if (signal.aborted) return;
    if (!bearer) {
      setWorking(false);
      setStatus({ kind: "error", text: signInFailed() });
      return;
    }

    let response: Response;
    try {
      response = await fetch(`${apiBase}/api/v1/filter-presets/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${bearer}` },
        signal,
      });
    } catch (caught) {
      if (signal.aborted || (caught as Error)?.name === "AbortError") return;
      setWorking(false);
      setStatus({ kind: "error", text: unreachable(apiBase) });
      return;
    }

    if (signal.aborted) return;
    setWorking(false);

    if (!response.ok && response.status !== 404) {
      const fallback =
        response.status === 401
          ? signInFailed()
          : response.status === 503
            ? serviceDown()
            : `Could not delete the preset (HTTP ${response.status}).`;
      setStatus({ kind: "error", text: await detailOf(response, fallback) });
      return;
    }

    setPresets((rows) => (rows ?? []).filter((row) => row.id !== id));
    if (chosen === id) setChosen("");
    setStatus({
      kind: "note",
      text: response.status === 404 ? "That preset was already gone." : "Preset deleted.",
    });
  }

  function apply() {
    const preset = (presets ?? []).find((row) => row.id === chosen);
    if (preset === undefined) {
      setStatus({ kind: "error", text: "Choose a preset first." });
      return;
    }

    const wanted = Array.isArray(preset.filters.sources)
      ? preset.filters.sources
      : null;

    if (wanted !== null) {
      const live = wanted.filter((source) => enabled.includes(source));
      const skipped = wanted.filter((source) => !enabled.includes(source));

      if (live.length === 0) {
        setStatus({
          kind: "error",
          text:
            "None of that preset's sources is switched on in Preferences, so " +
            "it was not applied.",
        });
        return;
      }

      onApply({ ...preset.filters, sources: live });
      setStatus(
        skipped.length > 0
          ? {
              kind: "note",
              text: `Applied "${preset.name}". Skipped ${skipped
                .map(filterSourceLabel)
                .join(", ")}, which is switched off in Preferences.`,
            }
          : { kind: "note", text: `Applied "${preset.name}".` },
      );
      return;
    }

    onApply({ ...preset.filters });
    setStatus({ kind: "note", text: `Applied "${preset.name}".` });
  }

  const rows = presets ?? [];
  const pending = rows.find((row) => row.id === confirming);

  return (
    <div className="flex flex-col gap-3 border border-black p-3">
      <h3 className="font-medium">Saved filter presets</h3>

      {presets === null && <p className="text-sm">Loading your presets…</p>}

      {presets !== null && rows.length === 0 && (
        <p className="text-sm">No presets saved yet.</p>
      )}

      {rows.length > 0 && (
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1">
            <span className="font-medium">Preset</span>
            <select
              value={chosen}
              onChange={(event) => {
                setChosen(event.target.value);
                setConfirming(null);
              }}
              className="border border-black bg-white px-2 py-1"
            >
              <option value="">Choose a preset</option>
              {rows.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={apply}
            disabled={working || chosen === ""}
            className="border border-black bg-black px-4 py-1 text-white disabled:bg-white disabled:text-black"
          >
            Apply
          </button>
          <button
            type="button"
            onClick={() => setConfirming(chosen === "" ? null : chosen)}
            disabled={working || chosen === ""}
            className="border border-black bg-white px-4 py-1 disabled:text-black"
          >
            Delete
          </button>
        </div>
      )}

      {pending !== undefined && (
        <div className="flex flex-col gap-2 border border-black p-3">
          <p>Delete the preset &quot;{pending.name}&quot;? This cannot be undone.</p>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void remove(pending.id)}
              disabled={working}
              className="border border-black bg-black px-4 py-1 text-white disabled:bg-white disabled:text-black"
            >
              Yes, delete it
            </button>
            <button
              type="button"
              onClick={() => setConfirming(null)}
              className="border border-black bg-white px-4 py-1"
            >
              Keep it
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1">
          <span className="font-medium">Preset name</span>
          <input
            type="text"
            value={name}
            maxLength={MAX_NAME}
            onChange={(event) => setName(event.target.value)}
            className="border border-black bg-white px-2 py-1"
          />
        </label>
        <button
          type="button"
          onClick={() => void save()}
          disabled={working}
          className="border border-black bg-black px-4 py-1 text-white disabled:bg-white disabled:text-black"
        >
          Save current filters
        </button>
      </div>

      <p className="text-sm">
        A preset remembers filter choices only, never your search text.
      </p>

      {status !== null && (
        <p className="border border-black p-3">{status.text}</p>
      )}
    </div>
  );
}
