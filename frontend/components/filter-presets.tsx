"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import {
  type Filters,
  countFilters,
  filterSourceLabel,
} from "@/components/search-filters";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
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
  UNREADABLE,
} from "@/lib/paper-api";
import { joinWords } from "@/lib/text";

const MAX_NAME = 60;

export type Preset = {
  id: string;
  name: string;
  filters: Filters;
  created_at: string;
};

type Status = { kind: "error" | "note"; text: string } | null;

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

  const card = useRef<HTMLDivElement | null>(null);
  const notice = useRef<HTMLDivElement | null>(null);
  // Set by saving and deleting, whose answer takes the keyboard. A problem
  // found while loading must not.
  const focusStatus = useRef(false);

  useEffect(() => {
    if (status === null || !focusStatus.current) return;
    focusStatus.current = false;
    moveFocus(notice.current, card.current);
  }, [status]);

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
      if (!bearer) return { error: SIGN_IN_FAILED };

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
        return { error: UNREACHABLE };
      }

      if (signal.aborted) return null;

      if (!response.ok) {
        if (response.status === 401) return { error: SIGN_IN_FAILED };
        if (response.status === 503) return { error: SERVICE_DOWN };
        return { error: SOMETHING_WRONG };
      }

      try {
        const rows = (await response.json()) as Preset[];
        if (signal.aborted) return null;
        return { rows };
      } catch {
        if (signal.aborted) return null;
        return { error: UNREADABLE };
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
    focusStatus.current = true;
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
      setStatus({ kind: "error", text: SIGN_IN_FAILED });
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
      setStatus({ kind: "error", text: UNREACHABLE });
      return;
    }

    if (signal.aborted) return;
    setWorking(false);

    if (!response.ok) {
      const fallback =
        response.status === 401
          ? SIGN_IN_FAILED
          : response.status === 503
            ? SERVICE_DOWN
            : SOMETHING_WRONG;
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
      setStatus({ kind: "note", text: `Saved “${created.name}”.` });
    } catch {
      if (signal.aborted) return;
      setStatus({
        kind: "error",
        text: "The preset may have been saved, but the reply was unreadable.",
      });
    }
  }

  async function remove(id: string) {
    focusStatus.current = true;
    const signal = fresh();
    setWorking(true);
    setStatus(null);
    setConfirming(null);

    const bearer = await token();
    if (signal.aborted) return;
    if (!bearer) {
      setWorking(false);
      setStatus({ kind: "error", text: SIGN_IN_FAILED });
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
      setStatus({ kind: "error", text: UNREACHABLE });
      return;
    }

    if (signal.aborted) return;
    setWorking(false);

    if (!response.ok && response.status !== 404) {
      const fallback =
        response.status === 401
          ? SIGN_IN_FAILED
          : response.status === 503
            ? SERVICE_DOWN
            : SOMETHING_WRONG;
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
              text: `Applied “${preset.name}”. Skipped ${joinWords(
                skipped.map(filterSourceLabel),
              )}, switched off in Preferences.`,
            }
          : { kind: "note", text: `Applied “${preset.name}”.` },
      );
      return;
    }

    onApply({ ...preset.filters });
    setStatus({ kind: "note", text: `Applied “${preset.name}”.` });
  }

  const rows = presets ?? [];
  const pending = rows.find((row) => row.id === confirming);

  return (
    <div ref={card}>
      <Card className="flex flex-col gap-4 p-5">
        <h3 className="font-semibold text-ink">Saved filter presets</h3>

        {presets === null && <p className={hintClass}>Loading your presets…</p>}

        {presets !== null && rows.length === 0 && (
          <p className={hintClass}>No presets saved yet.</p>
        )}

        {rows.length > 0 && (
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1.5">
              <span className={labelClass}>Preset</span>
              <select
                value={chosen}
                onChange={(event) => {
                  setChosen(event.target.value);
                  setConfirming(null);
                }}
                className={selectClass}
              >
                <option value="">Choose a preset</option>
                {rows.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </select>
            </label>
            <Button
              type="button"
              variant="primary"
              onClick={apply}
              disabled={working || chosen === ""}
            >
              Apply
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setConfirming(chosen === "" ? null : chosen)}
              disabled={working || chosen === ""}
            >
              Delete
            </Button>
          </div>
        )}

        {pending !== undefined && (
          <Notice
            tone="warning"
            message={
              <p>Delete the preset “{pending.name}”? This cannot be undone.</p>
            }
            action={
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  variant="danger"
                  onClick={() => void remove(pending.id)}
                  disabled={working}
                >
                  Yes, delete it
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setConfirming(null)}
                >
                  Keep it
                </Button>
              </div>
            }
          />
        )}

        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1.5">
            <span className={labelClass}>Preset name</span>
            <input
              type="text"
              value={name}
              maxLength={MAX_NAME}
              onChange={(event) => setName(event.target.value)}
              className={inputClass}
            />
          </label>
          <Button
            type="button"
            variant="secondary"
            onClick={() => void save()}
            disabled={working}
          >
            Save current filters
          </Button>
        </div>

        <p className={hintClass}>
          A preset remembers filter choices only, never your search text.
        </p>

        {status !== null && (
          <Notice
            ref={notice}
            tone={status.kind === "error" ? "danger" : "info"}
            message={status.text}
          />
        )}
      </Card>
    </div>
  );
}
