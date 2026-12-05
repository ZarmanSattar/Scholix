"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useAuth } from "@clerk/nextjs";
import { SOURCES } from "@/components/preferences-form";
import {
  RANKING_NOTE,
  ResultList,
  SourceStatusList,
  sourceLabel,
  type SearchReply,
} from "@/components/search-results";

const MAX_QUERY = 300;

/** One whole search, from asking for a token to reading the reply. */
const SEARCH_LIMIT_MS = 30_000;

const TOO_LONG = "The search took too long. Please try again.";

const KNOWN_SOURCES = SOURCES.map((entry) => entry.value as string);

type Account =
  | { kind: "ready"; enabled: string[] }
  | { kind: "deleting" }
  | { kind: "error"; message: string };

type Phase =
  | { kind: "idle" }
  | { kind: "confirm"; query: string; sources: string[] }
  | { kind: "searching" }
  | { kind: "done" };

type MeOutcome = Account | null;

function agreedKey(sessionId: string): string {
  return `scholix:search-agreed:${sessionId}`;
}

function listNames(values: string[]): string {
  return values.map(sourceLabel).join(", ");
}

function signInFailed(): string {
  return "Your sign-in was not accepted. Please sign in again.";
}

function serviceDown(): string {
  return "The sign-in service is unavailable. Please try again in a moment.";
}

function unreachable(apiBase: string): string {
  return `Could not reach the server at ${apiBase}. Is the backend running?`;
}

export default function SearchPanel({
  apiBase,
  sessionId,
}: {
  apiBase: string;
  sessionId: string | null;
}) {
  const { getToken } = useAuth();

  const [account, setAccount] = useState<Account | null>(null);
  const [query, setQuery] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [reply, setReply] = useState<SearchReply | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [lastQuery, setLastQuery] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<number | null>(null);
  // Counts searches, so a reply or a time limit belonging to an older one
  // can be recognised and ignored.
  const runRef = useRef(0);
  // Used when sessionStorage is unavailable, so agreement still holds for
  // the life of this page.
  const remembered = useRef<string[] | null>(null);

  useEffect(() => {
    const aborts = abortRef;
    const timers = timerRef;
    const runs = runRef;
    return () => {
      // Leaving the page must stay silent: drop the requests, the timer and
      // any callback still holding the current run number.
      aborts.current?.abort();
      if (timers.current !== null) window.clearTimeout(timers.current);
      timers.current = null;
      runs.current += 1;
    };
  }, []);

  const token = useCallback(async (): Promise<string | null> => {
    try {
      return await getToken();
    } catch {
      // Never surface or log the token or the underlying error.
      return null;
    }
  }, [getToken]);

  const readAgreed = useCallback((): string[] => {
    if (sessionId) {
      try {
        const raw = window.sessionStorage.getItem(agreedKey(sessionId));
        if (raw !== null) {
          const parsed: unknown = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            return parsed.filter(
              (value): value is string => typeof value === "string",
            );
          }
        }
      } catch {
        // Fall back to what this page remembers.
      }
    }
    return remembered.current ?? [];
  }, [sessionId]);

  const writeAgreed = useCallback(
    (values: string[]) => {
      remembered.current = values;
      if (!sessionId) return;
      try {
        window.sessionStorage.setItem(
          agreedKey(sessionId),
          JSON.stringify(values),
        );
      } catch {
        // Remembering is a convenience; the page copy is enough.
      }
    },
    [sessionId],
  );

  const loadAccount = useCallback(
    async (bearer: string, signal: AbortSignal): Promise<MeOutcome> => {
      let response: Response;
      try {
        response = await fetch(`${apiBase}/api/v1/me`, {
          method: "GET",
          headers: { Authorization: `Bearer ${bearer}` },
          signal,
        });
      } catch (caught) {
        if (signal.aborted || (caught as Error)?.name === "AbortError") {
          return null;
        }
        return { kind: "error", message: unreachable(apiBase) };
      }

      if (signal.aborted) return null;

      if (response.status === 403) return { kind: "deleting" };
      if (response.status === 401) {
        return { kind: "error", message: signInFailed() };
      }
      if (response.status === 503) {
        return { kind: "error", message: serviceDown() };
      }
      if (!response.ok) {
        return {
          kind: "error",
          message: `Could not load your source choices (HTTP ${response.status}).`,
        };
      }

      try {
        const profile = (await response.json()) as {
          enabled_sources?: unknown;
        };
        if (signal.aborted) return null;
        const raw = Array.isArray(profile.enabled_sources)
          ? profile.enabled_sources
          : [];
        return {
          kind: "ready",
          enabled: KNOWN_SOURCES.filter((name) => raw.includes(name)),
        };
      } catch {
        if (signal.aborted) return null;
        return {
          kind: "error",
          message: "The server sent a response we could not read.",
        };
      }
    },
    [apiBase],
  );

  // First load of the saved source choices.
  useEffect(() => {
    const controller = new AbortController();
    abortRef.current = controller;
    const signal = controller.signal;

    async function start() {
      const bearer = await token();
      if (signal.aborted) return;
      if (!bearer) {
        setAccount({ kind: "error", message: signInFailed() });
        return;
      }
      const outcome = await loadAccount(bearer, signal);
      if (outcome === null || signal.aborted) return;
      setAccount(outcome);
    }

    void start();
    return () => controller.abort();
  }, [token, loadAccount]);

  function stopTimer() {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }

  /**
   * Begin a run: drop whatever came before and start the time limit.
   *
   * The limit is a timer rather than a race, so it still fires when asking
   * for a token never settles.
   */
  function startRun(): { signal: AbortSignal; run: number } {
    abortRef.current?.abort();
    stopTimer();

    const run = runRef.current + 1;
    runRef.current = run;

    const controller = new AbortController();
    abortRef.current = controller;

    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      // A newer search, or leaving the page, has taken over.
      if (runRef.current !== run) return;
      controller.abort();
      setPhase({ kind: "idle" });
      setSearchError(TOO_LONG);
    }, SEARCH_LIMIT_MS);

    return { signal: controller.signal, run };
  }

  async function send(
    text: string,
    bearer: string,
    signal: AbortSignal,
    run: number,
  ) {
    const gone = () => runRef.current !== run || signal.aborted;

    let response: Response;
    try {
      // The search text travels in the body, never in the address.
      response = await fetch(`${apiBase}/api/v1/search`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearer}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ query: text }),
        signal,
      });
    } catch (caught) {
      if (gone() || (caught as Error)?.name === "AbortError") return;
      setPhase({ kind: "idle" });
      setSearchError(unreachable(apiBase));
      return;
    }

    if (gone()) return;

    if (response.status === 403) {
      setAccount({ kind: "deleting" });
      setPhase({ kind: "idle" });
      return;
    }

    if (!response.ok) {
      let message: string;
      if (response.status === 400) {
        let detail: string | null = null;
        try {
          const body = (await response.json()) as { detail?: unknown };
          if (typeof body.detail === "string") detail = body.detail;
        } catch {
          detail = null;
        }
        message = detail ?? "That search was refused.";
      } else if (response.status === 422) {
        message = "Use 1 to 300 characters.";
      } else if (response.status === 401) {
        message = signInFailed();
      } else if (response.status === 503) {
        message = serviceDown();
      } else {
        message = `Something went wrong with the search (HTTP ${response.status}).`;
      }
      if (gone()) return;
      setPhase({ kind: "idle" });
      setSearchError(message);
      return;
    }

    try {
      const body = (await response.json()) as SearchReply;
      if (gone()) return;
      setReply(body);
      setLastQuery(text);
      setPhase({ kind: "done" });
    } catch {
      if (gone()) return;
      setPhase({ kind: "idle" });
      setSearchError("The server sent a response we could not read.");
    }
  }

  /** Refresh the source choices, ask for agreement if needed, then search. */
  async function begin(text: string) {
    const { signal, run } = startRun();
    const gone = () => runRef.current !== run || signal.aborted;

    try {
      setSearchError(null);
      setPhase({ kind: "searching" });

      const bearer = await token();
      if (gone()) return;
      if (!bearer) {
        setPhase({ kind: "idle" });
        setSearchError(signInFailed());
        return;
      }

      // Always re-read the choices so the disclosure names what is current.
      const outcome = await loadAccount(bearer, signal);
      if (outcome === null || gone()) return;
      setAccount(outcome);

      if (outcome.kind !== "ready") {
        // The account error is rendered on its own below, so it is not also
        // repeated as a search error.
        setPhase({ kind: "idle" });
        return;
      }

      if (outcome.enabled.length === 0) {
        // Nothing is switched on, so nothing is sent.
        setPhase({ kind: "idle" });
        return;
      }

      const agreed = readAgreed();
      const unseen = outcome.enabled.filter((name) => !agreed.includes(name));
      if (unseen.length > 0) {
        // Ask first: nothing reaches the search endpoint yet.
        setPhase({ kind: "confirm", query: text, sources: outcome.enabled });
        return;
      }

      await send(text, bearer, signal, run);
    } finally {
      // The limit covers the work above only. Reading the agreement box is
      // the reader's own time, and a newer search owns its own timer.
      if (runRef.current === run) stopTimer();
    }
  }

  function agree() {
    if (phase.kind !== "confirm") return;
    const merged = Array.from(new Set([...readAgreed(), ...phase.sources]));
    writeAgreed(merged);
    void begin(phase.query);
  }

  function cancel() {
    stopTimer();
    setPhase({ kind: "idle" });
  }

  const busy = phase.kind === "searching";
  const trimmed = query.trim();
  const enabled = account?.kind === "ready" ? account.enabled : [];
  const noSources = account?.kind === "ready" && enabled.length === 0;
  const failed = reply
    ? reply.sources.filter((entry) => entry.status !== "ok")
    : [];
  const answered = reply
    ? reply.sources.some((entry) => entry.status === "ok")
    : false;
  const noResults = reply !== null && reply.results.length === 0;

  function emptyText(): string {
    if (!answered) {
      return "No source could answer, so there is nothing to show.";
    }
    if (failed.length > 0) {
      return "No papers matched in the sources that answered.";
    }
    return "No papers matched your search.";
  }

  if (account?.kind === "deleting") {
    return (
      <div className="border border-black p-3">
        <p>
          Your account is being deleted, so searching is switched off. You can
          follow the progress on the{" "}
          <Link href="/" className="underline">
            Dashboard
          </Link>
          .
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (trimmed === "" || busy) return;
          void begin(trimmed);
        }}
      >
        <label className="flex flex-col gap-1">
          <span className="font-medium">Search papers</span>
          <input
            type="text"
            value={query}
            maxLength={MAX_QUERY}
            onChange={(event) => setQuery(event.target.value)}
            className="border border-black bg-white px-2 py-1"
          />
        </label>

        <div>
          <button
            type="submit"
            disabled={trimmed === "" || busy}
            className="border border-black bg-black px-4 py-1 text-white disabled:bg-white disabled:text-black"
          >
            {busy ? "Searching…" : "Search"}
          </button>
        </div>

        {account === null && <p className="text-sm">Loading your sources…</p>}

        {enabled.length > 0 && (
          <p className="text-sm">
            Your search text is sent to: {listNames(enabled)}.
          </p>
        )}
      </form>

      {account?.kind === "error" && (
        <p className="border border-black p-3">{account.message}</p>
      )}

      {noSources && (
        <p className="border border-black p-3">
          No sources are switched on, so nothing can be searched. Turn at least
          one on in{" "}
          <Link href="/" className="underline">
            Dashboard preferences
          </Link>
          .
        </p>
      )}

      {phase.kind === "confirm" && (
        <div className="flex flex-col gap-3 border border-black p-3">
          <h2 className="font-medium">Before your first search</h2>
          <p>
            Your search text will leave this computer and be sent to{" "}
            {listNames(phase.sources)}. Those services receive the words you
            typed and will see that a request came from you.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={agree}
              className="border border-black bg-black px-4 py-1 text-white"
            >
              Agree and search
            </button>
            <button
              type="button"
              onClick={cancel}
              className="border border-black bg-white px-4 py-1"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {busy && <p>Searching…</p>}

      {searchError !== null && (
        <p className="border border-black p-3">{searchError}</p>
      )}

      {reply !== null && phase.kind !== "searching" && (
        <div className="flex flex-col gap-4">
          {/* Names the search these results came from, so results left over
              from an earlier search are never mistaken for new ones. */}
          {lastQuery !== null && (
            <p className="font-medium">Results for: {lastQuery}</p>
          )}

          <SourceStatusList sources={reply.sources} />

          {reply.partial && (
            <div className="flex flex-col gap-2 border border-black p-3">
              <p>
                These sources could not answer:{" "}
                {listNames(failed.map((entry) => entry.source))}.
                {/* With nothing to show, pointing at results below would be
                    wrong, so that sentence is left out. */}
                {!noResults && " Results from the other sources are shown below."}
              </p>
              <div>
                <button
                  type="button"
                  onClick={() => {
                    if (lastQuery === null || busy) return;
                    void begin(lastQuery);
                  }}
                  disabled={lastQuery === null || busy}
                  className="border border-black bg-white px-4 py-1 disabled:text-black"
                >
                  Retry
                </button>
              </div>
            </div>
          )}

          <div>
            <p>
              {reply.results.length}{" "}
              {reply.results.length === 1 ? "paper" : "papers"}
            </p>
            <p className="text-sm">{RANKING_NOTE}</p>
          </div>

          {noResults ? (
            <p className="border border-black p-3">{emptyText()}</p>
          ) : (
            <ResultList results={reply.results} />
          )}
        </div>
      )}
    </div>
  );
}
