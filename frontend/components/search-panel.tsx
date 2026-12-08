"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Link from "next/link";
import { useAuth } from "@clerk/nextjs";
import { SOURCES } from "@/components/preferences-form";
import FilterPresets from "@/components/filter-presets";
import SearchFilters, {
  type FilterDraft,
  type Filters,
  checkDraft,
  countFilters,
  draftFromFilters,
  emptyDraft,
} from "@/components/search-filters";
import {
  HiddenSummary,
  RELEVANCE_NOTE,
  ResultList,
  SOURCE_ORDER_NOTE,
  SourceStatusList,
  sourceLabel,
  type Paper,
  type RelevanceInfo,
  type SaveControl,
  type SaveState,
  type SearchReply,
} from "@/components/search-results";
import {
  resolveActiveProject,
  writeActiveProjectId,
} from "@/lib/active-project";
import { samePaper, type PaperLike } from "@/lib/paper-identity";
import {
  matchSuggestions,
  readDecompose,
  readHistory,
  rememberSearch,
  setDecompose,
  subscribeDecompose,
} from "@/lib/search-prefs";

const MAX_QUERY = 300;

/** One whole search, from asking for a token to reading the reply. */
const SEARCH_LIMIT_MS = 30_000;

/** How long to wait after the last filter change before searching again. */
const AUTO_DELAY_MS = 1000;

const TOO_LONG = "The search took too long. Please try again.";

const KNOWN_SOURCES = SOURCES.map((entry) => entry.value as string);

type Account =
  | { kind: "ready"; enabled: string[] }
  | { kind: "deleting" }
  | { kind: "error"; message: string };

type Phase =
  | { kind: "idle" }
  | {
      kind: "confirm";
      query: string;
      sources: string[];
      filters: Filters;
      // The enabled sources that would also receive related queries, and
      // everything this agreement would cover.
      related: string[];
      consent: string[];
    }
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

/** Marks that the reader agreed with related queries switched on. */
const DECOMPOSE_CONSENT = "decompose";

/** How long to wait after typing stops before offering suggestions. */
const SUGGEST_DELAY_MS = 300;
const MAX_SUGGESTIONS = 5;

const REASON_WORDS: Record<string, string> = {
  model_loading: "the query model was still loading",
  too_slow: "the query model took too long",
  unavailable: "the query model was not available",
  busy: "the query model was busy with another search",
};

/**
 * Shown when the ranking request itself failed.
 *
 * It never carries the status code, the address or anything from the
 * reply: there is nothing in those a reader can act on.
 */
const RANK_FAILED = "Relevance order could not be prepared right now.";

type RankRow = {
  id: string;
  score: number | null;
  missing_abstract: boolean;
};

// The same shape the server answers with.
type RankState =
  | { state: "idle" }
  | { state: "working"; done: number; total: number }
  | { state: "ready"; order: RankRow[] }
  | { state: "unavailable"; message: string };

/** The only sources the model's related queries are sent to. */
const RELATED_TARGETS = ["openalex", "crossref"] as const;

type ModelState = {
  state: string;
  model: string;
  load_seconds: number | null;
};

type SaveTarget = { id: string; name: string };

/** Only the parts of a result that decide whether it is the same paper. */
function asIdentity(paper: {
  title: string;
  year: number | null;
  authors: string[];
  doi: string | null;
  arxiv_id: string | null;
  sources: { source: string; source_id: string }[];
}): PaperLike {
  return {
    title: paper.title,
    year: paper.year,
    authors: paper.authors ?? [],
    doi: paper.doi,
    arxiv_id: paper.arxiv_id,
    sources: (paper.sources ?? []).map((entry) => ({
      source: entry.source,
      source_id: entry.source_id,
    })),
  };
}

export default function SearchPanel({
  apiBase,
  userId,
  sessionId,
}: {
  apiBase: string;
  userId: string;
  sessionId: string | null;
}) {
  const { getToken } = useAuth();

  const [account, setAccount] = useState<Account | null>(null);
  const [query, setQuery] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [reply, setReply] = useState<SearchReply | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [lastQuery, setLastQuery] = useState<string | null>(null);

  const [filtersOpen, setFiltersOpen] = useState(false);
  const [draft, setDraft] = useState<FilterDraft>(() => emptyDraft([]));

  const [projects, setProjects] = useState<SaveTarget[] | null>(null);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [projectReloads, setProjectReloads] = useState(0);
  const [chosenProject, setChosenProject] = useState<string | null>(null);
  // Carries the project it belongs to, so it is never read for another.
  const [saved, setSaved] = useState<{
    projectId: string;
    papers: PaperLike[];
  } | null>(null);
  // Keyed by project and paper, so switching project shows fresh buttons
  // without having to clear anything.
  const [saveStates, setSaveStates] = useState<Record<string, SaveState>>({});
  const [saveErrors, setSaveErrors] = useState<Record<string, string | null>>(
    {},
  );

  // The remembered choice, read through a store so the server renders the
  // default and the browser swaps in the saved one.
  const decomposeOn = useSyncExternalStore(
    subscribeDecompose,
    () => readDecompose(userId),
    () => true,
  );

  const [modelState, setModelState] = useState<ModelState | null>(null);

  // Ranking and the sort choice are both stamped with the search they
  // belong to, so a late reply or an old click can never reorder new
  // results.
  const [ranked, setRanked] = useState<{ sig: string; state: RankState } | null>(
    null,
  );
  const [sortedFor, setSortedFor] = useState<string | null>(null);
  const [rankReloads, setRankReloads] = useState(0);

  const [terms, setTerms] = useState<string[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [typedPause, setTypedPause] = useState("");
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(-1);

  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<number | null>(null);
  // The agreement box, so it can be brought into view and focused.
  const confirmRef = useRef<HTMLDivElement | null>(null);
  // Counts searches, so a reply or a time limit belonging to an older one
  // can be recognised and ignored.
  const runRef = useRef(0);
  // Used when sessionStorage is unavailable, so agreement still holds for
  // the life of this page.
  const remembered = useRef<string[] | null>(null);

  // The query the reader last submitted on purpose. Filter changes search
  // again with this, never with half-typed text.
  const submittedRef = useRef<string | null>(null);
  // What was last actually sent, so an unchanged filter set sends nothing.
  const sentFiltersRef = useRef<string | null>(null);
  const autoTimerRef = useRef<number | null>(null);
  const firstDraftRef = useRef(true);
  const knownEnabledRef = useRef<string[] | null>(null);

  // Latest values for the debounced auto search, which must not re-arm
  // itself every time one of them changes.
  const draftRef = useRef(draft);
  const enabledRef = useRef<string[]>([]);
  const beginRef = useRef<(text: string, filters: Filters) => void>(() => {});

  const suggestTimerRef = useRef<number | null>(null);
  const rankAbortRef = useRef<AbortController | null>(null);
  const rankRunRef = useRef(0);
  // The reply the background ranking is working on.
  const replyRef = useRef<SearchReply | null>(null);
  const lastQueryRef = useRef<string | null>(null);

  useEffect(() => {
    const aborts = abortRef;
    const timers = timerRef;
    const autos = autoTimerRef;
    const runs = runRef;
    return () => {
      // Leaving the page must stay silent: drop the requests, both timers
      // and any callback still holding the current run number.
      aborts.current?.abort();
      if (timers.current !== null) window.clearTimeout(timers.current);
      timers.current = null;
      if (autos.current !== null) window.clearTimeout(autos.current);
      autos.current = null;
      runs.current += 1;
    };
  }, []);

  // Leaving the page stops the background ranking and the typing pause.
  useEffect(() => {
    const ranks = rankAbortRef;
    const runs = rankRunRef;
    const timers = suggestTimerRef;
    return () => {
      ranks.current?.abort();
      runs.current += 1;
      if (timers.current !== null) window.clearTimeout(timers.current);
      timers.current = null;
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

  /** Keep the source tick boxes in step with Preferences. */
  const syncSources = useCallback((list: string[]) => {
    const previous = knownEnabledRef.current;
    knownEnabledRef.current = list;
    if (previous === null) {
      setDraft(emptyDraft(list));
      return;
    }
    const added = list.filter((name) => !previous.includes(name));
    if (added.length > 0) {
      setDraft((current) => ({
        ...current,
        sources: [...current.sources, ...added],
      }));
    }
  }, []);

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
      if (outcome.kind === "ready") syncSources(outcome.enabled);
    }

    void start();
    return () => controller.abort();
  }, [token, loadAccount, syncSources]);

  // ------------------------------------------------------- saving papers

  const fetchProjects = useCallback(
    async (
      signal: AbortSignal,
    ): Promise<{ rows: SaveTarget[] } | { error: string } | null> => {
      const bearer = await token();
      if (signal.aborted) return null;
      if (!bearer) return { error: signInFailed() };

      let response: Response;
      try {
        response = await fetch(`${apiBase}/api/v1/projects`, {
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
        return {
          error:
            response.status === 401
              ? signInFailed()
              : response.status === 503
                ? serviceDown()
                : `Could not load your projects (HTTP ${response.status}).`,
        };
      }

      try {
        const rows = (await response.json()) as SaveTarget[];
        if (signal.aborted) return null;
        return { rows };
      } catch {
        if (signal.aborted) return null;
        return { error: "The server sent a response we could not read." };
      }
    },
    [apiBase, token],
  );

  // Searching must work whether or not this succeeds.
  useEffect(() => {
    const controller = new AbortController();

    async function start() {
      const outcome = await fetchProjects(controller.signal);
      if (outcome === null || controller.signal.aborted) return;
      if ("error" in outcome) {
        setProjectsError(outcome.error);
        setProjects([]);
        return;
      }
      setProjectsError(null);
      setProjects(outcome.rows);
      setChosenProject(
        resolveActiveProject(
          userId,
          outcome.rows.map((row) => row.id),
        ),
      );
    }

    void start();
    return () => controller.abort();
  }, [fetchProjects, userId, projectReloads]);

  const fetchSaved = useCallback(
    async (
      projectId: string,
      signal: AbortSignal,
    ): Promise<PaperLike[] | null> => {
      const bearer = await token();
      if (signal.aborted || !bearer) return null;

      try {
        const response = await fetch(
          `${apiBase}/api/v1/projects/${projectId}/papers`,
          {
            method: "GET",
            headers: { Authorization: `Bearer ${bearer}` },
            signal,
          },
        );
        if (signal.aborted || !response.ok) return null;
        const rows = (await response.json()) as PaperLike[];
        if (signal.aborted) return null;
        return rows.map(asIdentity);
      } catch {
        // The server stays the authority; without this list the buttons
        // simply all read "Save".
        return null;
      }
    },
    [apiBase, token],
  );

  useEffect(() => {
    if (chosenProject === null) return;
    const controller = new AbortController();
    const wanted = chosenProject;

    async function start() {
      const rows = await fetchSaved(wanted, controller.signal);
      if (rows === null || controller.signal.aborted) return;
      // A late reply for a project the reader has left must not mark the
      // results now on screen.
      setSaved({ projectId: wanted, papers: rows });
    }

    void start();
    return () => controller.abort();
  }, [fetchSaved, chosenProject]);

  function chooseProject(projectId: string) {
    setChosenProject(projectId);
    // Choosing where to save also sets the project the Dashboard opens in.
    writeActiveProjectId(userId, projectId);
  }

  function saveKey(projectId: string, paperId: string): string {
    return `${projectId}\u0000${paperId}`;
  }

  async function savePaper(paper: Paper) {
    const projectId = chosenProject;
    if (projectId === null) return;
    const key = saveKey(projectId, paper.id);

    setSaveStates((current) => ({ ...current, [key]: "saving" }));
    setSaveErrors((current) => ({ ...current, [key]: null }));

    const fail = (message: string) => {
      setSaveStates((current) => ({ ...current, [key]: "error" }));
      setSaveErrors((current) => ({ ...current, [key]: message }));
    };

    const bearer = await token();
    if (!bearer) {
      fail(signInFailed());
      return;
    }

    let response: Response;
    try {
      response = await fetch(
        `${apiBase}/api/v1/projects/${projectId}/papers`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${bearer}`,
            "Content-Type": "application/json",
          },
          // The server ignores the result's own id and decides identity.
          body: JSON.stringify(paper),
        },
      );
    } catch {
      fail(unreachable(apiBase));
      return;
    }

    if (!response.ok) {
      if (response.status === 409) {
        let detail: string | null = null;
        try {
          const body = (await response.json()) as { detail?: unknown };
          if (typeof body.detail === "string") detail = body.detail;
        } catch {
          detail = null;
        }
        fail(detail ?? "This project is full.");
        return;
      }
      fail(
        response.status === 401
          ? signInFailed()
          : response.status === 503
            ? serviceDown()
            : response.status === 403
              ? "Your account is being deleted."
              : response.status === 404
                ? "That project could not be found."
                : response.status === 422
                  ? "This paper could not be saved."
                  : `Could not save the paper (HTTP ${response.status}).`,
      );
      return;
    }

    setSaveStates((current) => ({ ...current, [key]: "saved" }));
    setSaved((current) =>
      current !== null && current.projectId === projectId
        ? {
            projectId,
            papers: [...current.papers, asIdentity(paper)],
          }
        : current,
    );
  }

  // ------------------------------------------- the local query model

  // Warming the model runs on its own and holds nothing up.
  useEffect(() => {
    const controller = new AbortController();

    async function start() {
      const bearer = await token();
      if (controller.signal.aborted || !bearer) return;
      try {
        const response = await fetch(`${apiBase}/api/v1/ai/warm-up`, {
          method: "POST",
          headers: { Authorization: `Bearer ${bearer}` },
          signal: controller.signal,
        });
        if (controller.signal.aborted || !response.ok) return;
        const body = (await response.json()) as ModelState;
        if (controller.signal.aborted) return;
        setModelState(body);
      } catch {
        // The page is fully usable without it, so nothing is shown.
      }
    }

    void start();
    return () => controller.abort();
  }, [apiBase, token]);

  // ------------------------------------------------------- suggestions

  const savedCount = saved?.papers.length ?? 0;

  // Fetched once per project, and again after a save. The typed text is
  // never sent: the filtering happens in the browser.
  useEffect(() => {
    const controller = new AbortController();

    async function start() {
      const bearer = await token();
      if (controller.signal.aborted || !bearer) return;
      try {
        const response = await fetch(`${apiBase}/api/v1/suggestions`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${bearer}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ project_id: chosenProject }),
          signal: controller.signal,
        });
        if (controller.signal.aborted || !response.ok) return;
        const body = (await response.json()) as { terms?: unknown };
        if (controller.signal.aborted) return;
        setTerms(
          Array.isArray(body.terms)
            ? body.terms.filter(
                (term): term is string => typeof term === "string",
              )
            : [],
        );
      } catch {
        // Any failure simply means no suggestions.
      }
    }

    void start();
    return () => controller.abort();
  }, [apiBase, token, chosenProject, savedCount]);

  // Nothing is offered until typing pauses.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      suggestTimerRef.current = null;
      setTypedPause(query);
      setHistory(readHistory(sessionId));
    }, SUGGEST_DELAY_MS);

    suggestTimerRef.current = timer;
    return () => window.clearTimeout(timer);
  }, [query, sessionId]);

  // ---------------------------------------------------------- ranking

  const rankSignature = useMemo(() => {
    if (reply === null || lastQuery === null) return "";
    return `${lastQuery}\u0000${reply.results
      .map((paper) => paper.id)
      .join("\u0001")}`;
  }, [reply, lastQuery]);

  // Latest values for the ranking driver, which must not restart when
  // one of them changes.
  useEffect(() => {
    replyRef.current = reply;
    lastQueryRef.current = lastQuery;
  });

  // Results are shown straight away; this prepares the relevance order
  // behind them and never reorders anything on its own.
  useEffect(() => {
    if (rankSignature === "") return;

    rankAbortRef.current?.abort();
    const controller = new AbortController();
    rankAbortRef.current = controller;
    const run = rankRunRef.current + 1;
    rankRunRef.current = run;
    const signature = rankSignature;

    const stale = () =>
      controller.signal.aborted || rankRunRef.current !== run;

    /** Treated exactly like the server's own "unavailable" answer. */
    const giveUp = (message: string) => {
      if (stale()) return;
      setRanked({ sig: signature, state: { state: "unavailable", message } });
    };

    async function drive() {
      for (let round = 0; round < 200; round += 1) {
        const current = replyRef.current;
        const text = lastQueryRef.current;
        if (current === null || text === null) return;

        const bearer = await token();
        if (stale()) return;
        if (!bearer) {
          giveUp(signInFailed());
          return;
        }

        let outcome: RankState;
        try {
          const response = await fetch(`${apiBase}/api/v1/search/rank`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${bearer}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              query: text,
              papers: current.results.slice(0, 400).map((paper) => ({
                id: paper.id,
                title: paper.title,
                abstract: paper.abstract,
                venue: paper.venue,
                year: paper.year,
              })),
            }),
            signal: controller.signal,
          });
          // A newer search, or leaving the page, stays silent.
          if (stale()) return;
          if (!response.ok) {
            giveUp(
              response.status === 401 ? signInFailed() : RANK_FAILED,
            );
            return;
          }
          outcome = (await response.json()) as RankState;
        } catch (caught) {
          // An abort is not a failure worth reporting.
          if (stale() || (caught as Error)?.name === "AbortError") return;
          // Covers both an unreachable server and a reply that could not
          // be read. The order on screen is left exactly as it is.
          giveUp(RANK_FAILED);
          return;
        }

        if (stale()) return;
        setRanked({ sig: signature, state: outcome });
        if (outcome.state !== "working") return;
      }
    }

    void drive();
    return () => controller.abort();
  }, [rankSignature, apiBase, token, rankReloads]);

  function stopTimer() {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }

  function stopAutoTimer() {
    if (autoTimerRef.current !== null) {
      window.clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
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
    filters: Filters,
  ) {
    const gone = () => runRef.current !== run || signal.aborted;

    const body: {
      query: string;
      filters?: Filters;
      decompose?: boolean;
    } = { query: text };
    if (countFilters(filters) > 0) body.filters = filters;
    if (decomposeOn) body.decompose = true;
    // Remember what was sent, so an unchanged filter set sends nothing.
    sentFiltersRef.current = JSON.stringify(body.filters ?? {});

    let response: Response;
    try {
      // The search text travels in the body, never in the address.
      response = await fetch(`${apiBase}/api/v1/search`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearer}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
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
          const problem = (await response.json()) as { detail?: unknown };
          if (typeof problem.detail === "string") detail = problem.detail;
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
      const loaded = (await response.json()) as SearchReply;
      if (gone()) return;
      setReply(loaded);
      setLastQuery(text);
      setPhase({ kind: "done" });
      // A finished search is worth offering back in this tab.
      setHistory(rememberSearch(sessionId, text));
    } catch {
      if (gone()) return;
      setPhase({ kind: "idle" });
      setSearchError("The server sent a response we could not read.");
    }
  }

  /** Refresh the source choices, ask for agreement if needed, then search. */
  async function begin(text: string, filters: Filters) {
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

      syncSources(outcome.enabled);

      if (outcome.enabled.length === 0) {
        // Nothing is switched on, so nothing is sent.
        setPhase({ kind: "idle" });
        return;
      }

      const related = RELATED_TARGETS.filter((name) =>
        outcome.enabled.includes(name),
      );
      const withRelated = decomposeOn && related.length > 0;

      // Switching related queries on after agreeing without them is a
      // new thing to disclose, so it is part of what was agreed.
      const consent = [
        ...outcome.enabled,
        ...(withRelated ? [DECOMPOSE_CONSENT] : []),
      ];

      const agreed = readAgreed();
      const unseen = consent.filter((name) => !agreed.includes(name));
      if (unseen.length > 0) {
        // Ask first: nothing reaches the search endpoint yet.
        setPhase({
          kind: "confirm",
          query: text,
          sources: outcome.enabled,
          filters,
          related: withRelated ? [...related] : [],
          consent,
        });
        return;
      }

      await send(text, bearer, signal, run, filters);
    } finally {
      // The limit covers the work above only. Reading the agreement box is
      // the reader's own time, and a newer search owns its own timer.
      if (runRef.current === run) stopTimer();
    }
  }

  // Keep the debounced auto search looking at current values.
  useEffect(() => {
    draftRef.current = draft;
    enabledRef.current = account?.kind === "ready" ? account.enabled : [];
    beginRef.current = (text: string, filters: Filters) => {
      void begin(text, filters);
    };
  });

  const draftKey = JSON.stringify(draft);

  // After the last filter change, search again with the submitted query.
  useEffect(() => {
    if (firstDraftRef.current) {
      firstDraftRef.current = false;
      return;
    }

    const timer = window.setTimeout(() => {
      autoTimerRef.current = null;

      const text = submittedRef.current;
      // Before anything has been submitted, filter changes send nothing.
      if (text === null) return;

      const checked = checkDraft(draftRef.current, enabledRef.current);
      if (checked.filters === null) return;

      const next = JSON.stringify(
        countFilters(checked.filters) > 0 ? checked.filters : {},
      );
      // Nothing to gain from repeating an identical request.
      if (next === sentFiltersRef.current) return;

      beginRef.current(text, checked.filters);
    }, AUTO_DELAY_MS);

    autoTimerRef.current = timer;
    return () => window.clearTimeout(timer);
  }, [draftKey]);

  const awaitingAgreement = phase.kind === "confirm";

  // The box decides whether anything is sent, so make sure it is seen and
  // that the keyboard lands on it rather than back in the filter panel.
  useEffect(() => {
    if (!awaitingAgreement) return;
    const node = confirmRef.current;
    if (node === null) return;
    if (typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    node.focus();
  }, [awaitingAgreement]);

  function agree() {
    if (phase.kind !== "confirm") return;
    const merged = Array.from(new Set([...readAgreed(), ...phase.consent]));
    writeAgreed(merged);
    void begin(phase.query, phase.filters);
  }

  function cancel() {
    stopTimer();
    // Forget the submission that was waiting, and fall back to whatever the
    // results on screen belong to.
    submittedRef.current = lastQuery;
    setPhase({ kind: "idle" });
  }

  const busy = phase.kind === "searching";
  const trimmed = query.trim();
  const enabled = account?.kind === "ready" ? account.enabled : [];
  const noSources = account?.kind === "ready" && enabled.length === 0;
  const checked = checkDraft(draft, enabled);
  const filterCount =
    checked.filters === null ? null : countFilters(checked.filters);
  const failed = reply
    ? reply.sources.filter((entry) => entry.status !== "ok")
    : [];
  const answered = reply
    ? reply.sources.some((entry) => entry.status === "ok")
    : false;
  const noResults = reply !== null && reply.results.length === 0;

  // Both are stamped with the search they belong to, so an old reply or
  // an old click never applies to new results.
  const rankState: RankState = useMemo(
    () =>
      ranked !== null && ranked.sig === rankSignature
        ? ranked.state
        : { state: "idle" },
    [ranked, rankSignature],
  );
  const sorted = rankSignature !== "" && sortedFor === rankSignature;

  const relevance = useMemo(() => {
    if (rankState.state !== "ready") return undefined;
    const map = new Map<string, RelevanceInfo>();
    rankState.order.forEach((row, index) => {
      map.set(row.id, {
        rank: index + 1,
        missingAbstract: row.missing_abstract,
      });
    });
    return map;
  }, [rankState]);

  const shownResults = useMemo(() => {
    if (reply === null) return [];
    if (!sorted || rankState.state !== "ready") return reply.results;

    const byId = new Map(reply.results.map((paper) => [paper.id, paper]));
    const ordered: Paper[] = [];
    for (const row of rankState.order) {
      const paper = byId.get(row.id);
      if (paper !== undefined) ordered.push(paper);
    }
    // Anything the ranking did not mention keeps its place at the end.
    const placed = new Set(ordered.map((paper) => paper.id));
    return [
      ...ordered,
      ...reply.results.filter((paper) => !placed.has(paper.id)),
    ];
  }, [reply, sorted, rankState]);

  const relatedEnabled = RELATED_TARGETS.filter((name) =>
    enabled.includes(name),
  );
  const relatedActive = decomposeOn && relatedEnabled.length > 0;

  const options = suggestOpen
    ? matchSuggestions(typedPause, terms, history, MAX_SUGGESTIONS)
    : [];

  function closeSuggestions() {
    setSuggestOpen(false);
    setHighlighted(-1);
  }

  /** Fill the box with a suggestion and search for it as usual. */
  function chooseSuggestion(text: string) {
    closeSuggestions();
    setQuery(text);
    stopAutoTimer();
    if (checked.filters === null) return;
    submittedRef.current = text;
    void begin(text, checked.filters);
  }

  // No project means no Save buttons at all.
  const saveControl: SaveControl | undefined =
    chosenProject === null
      ? undefined
      : {
          stateFor: (paper: Paper) => {
            const explicit = saveStates[saveKey(chosenProject, paper.id)];
            if (explicit !== undefined) return explicit;
            if (
              saved !== null &&
              saved.projectId === chosenProject &&
              saved.papers.some((row) => samePaper(asIdentity(paper), row))
            ) {
              return "saved";
            }
            return "idle";
          },
          errorFor: (paper: Paper) =>
            saveErrors[saveKey(chosenProject, paper.id)] ?? null,
          onSave: (paper: Paper) => {
            void savePaper(paper);
          },
        };

  function emptyText(): string {
    if (!answered) {
      return "No source could answer, so there is nothing to show.";
    }
    if (reply !== null && reply.hidden.total > 0) {
      return "Every paper that came back was hidden by your filters.";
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
          <Link href="/privacy" className="underline">
            Privacy page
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
          // Pressing Search cancels any filter change still waiting.
          stopAutoTimer();
          if (checked.filters === null) return;
          submittedRef.current = trimmed;
          void begin(trimmed, checked.filters);
        }}
      >
        <label className="flex flex-col gap-1">
          <span className="font-medium">Search papers</span>
          <input
            type="text"
            value={query}
            maxLength={MAX_QUERY}
            autoComplete="off"
            role="combobox"
            aria-expanded={options.length > 0}
            aria-controls="scholix-suggestions"
            onChange={(event) => {
              setQuery(event.target.value);
              setSuggestOpen(true);
              setHighlighted(-1);
            }}
            onBlur={() => closeSuggestions()}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                closeSuggestions();
                return;
              }
              if (options.length === 0) return;
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setHighlighted((current) =>
                  current + 1 >= options.length ? 0 : current + 1,
                );
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setHighlighted((current) =>
                  current <= 0 ? options.length - 1 : current - 1,
                );
              } else if (event.key === "Enter" && highlighted >= 0) {
                // Choosing a suggestion searches for it instead of
                // submitting what is in the box.
                event.preventDefault();
                chooseSuggestion(options[highlighted]);
              }
            }}
            className="border border-black bg-white px-2 py-1"
          />
        </label>

        {options.length > 0 && (
          <ul
            id="scholix-suggestions"
            role="listbox"
            className="flex flex-col border border-black"
          >
            {options.map((option, index) => (
              <li key={option} role="presentation">
                <button
                  type="button"
                  role="option"
                  aria-selected={index === highlighted}
                  // The input's blur would fire first and close the list.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => chooseSuggestion(option)}
                  className={
                    index === highlighted
                      ? "w-full bg-black px-2 py-1 text-left text-white"
                      : "w-full bg-white px-2 py-1 text-left"
                  }
                >
                  {option}
                </button>
              </li>
            ))}
          </ul>
        )}

        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={decomposeOn}
            onChange={(event) => setDecompose(userId, event.target.checked)}
            className="accent-black"
          />
          <span>Break my query into subqueries</span>
        </label>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={trimmed === "" || busy || checked.filters === null}
            className="border border-black bg-black px-4 py-1 text-white disabled:bg-white disabled:text-black"
          >
            {busy ? "Searching…" : "Search"}
          </button>
          <button
            type="button"
            onClick={() => setFiltersOpen((open) => !open)}
            aria-expanded={filtersOpen}
            className="border border-black bg-white px-4 py-1"
          >
            {filtersOpen ? "Hide filters" : "Filters"}
            {filterCount !== null && filterCount > 0 && ` (${filterCount} on)`}
            {checked.filters === null && " (check values)"}
          </button>
        </div>

        {account === null && <p className="text-sm">Loading your sources…</p>}

        {enabled.length > 0 && (
          <p className="text-sm">
            Your search text is sent to: {listNames(enabled)}.
            {relatedActive && (
              <>
                {" "}
                With subqueries on, up to three related queries written by a
                model on this computer are also sent to{" "}
                {listNames(relatedEnabled)}.
              </>
            )}
          </p>
        )}

        {modelState !== null && (
          <p className="text-sm">
            Query model:{" "}
            {modelState.state === "ready"
              ? "ready"
              : modelState.state === "unavailable"
                ? "not available, so searches use your original query only"
                : modelState.state}
            {modelState.load_seconds !== null &&
              ` · first load took ${modelState.load_seconds.toFixed(1)}s`}
          </p>
        )}
      </form>

      {/* What pressing Search did, right where the button is: the agreement
          box, the searching message and any error. Putting these above the
          filter panel means the answer is never off screen. */}
      {phase.kind === "confirm" && (
        <div
          ref={confirmRef}
          tabIndex={-1}
          role="group"
          aria-labelledby="scholix-agreement-heading"
          className="flex flex-col gap-3 border border-black p-3"
        >
          <h2 id="scholix-agreement-heading" className="font-medium">
            Before your first search
          </h2>
          <p>
            Your search text will leave this computer and be sent to{" "}
            {listNames(phase.sources)}. Those services receive the words you
            typed and will see that a request came from you.
          </p>
          {phase.related.length > 0 && (
            <p>
              Because subqueries are switched on, up to three related queries
              written by a model on this computer will also be sent to{" "}
              {listNames(phase.related)}. The model itself does not leave this
              computer.
            </p>
          )}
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

      {filtersOpen && (
        <div className="flex flex-col gap-4">
          <SearchFilters
            draft={draft}
            enabled={enabled}
            problems={checked.problems}
            onChange={setDraft}
            onClear={() => setDraft(emptyDraft(enabled))}
          />
          <FilterPresets
            apiBase={apiBase}
            enabled={enabled}
            current={checked.filters}
            onApply={(filters) => setDraft(draftFromFilters(filters, enabled))}
          />
        </div>
      )}

      {account?.kind === "error" && (
        <p className="border border-black p-3">{account.message}</p>
      )}

      {noSources && (
        <p className="border border-black p-3">
          No sources are switched on, so nothing can be searched. Turn at least
          one on in{" "}
          <Link href="/preferences" className="underline">
            Preferences
          </Link>
          .
        </p>
      )}

      {/* Where a saved paper goes. Loading this can fail without stopping
          a search: only the Save buttons depend on it. */}
      {projectsError !== null && (
        <div className="flex flex-col gap-2 border border-black p-3">
          <p>{projectsError}</p>
          <p className="text-sm">
            Searching still works; saving needs your project list.
          </p>
          <div>
            <button
              type="button"
              onClick={() => {
                setProjectsError(null);
                setProjects(null);
                setProjectReloads((count) => count + 1);
              }}
              className="border border-black bg-white px-4 py-1"
            >
              Retry
            </button>
          </div>
        </div>
      )}

      {projectsError === null && projects !== null && projects.length === 0 && (
        <p className="border border-black p-3">
          Create a project in the{" "}
          <Link href="/" className="underline">
            Library
          </Link>{" "}
          to save papers.
        </p>
      )}

      {projectsError === null && projects !== null && projects.length > 0 && (
        <label className="flex flex-wrap items-center gap-2">
          <span className="font-medium">Save to</span>
          <select
            value={chosenProject ?? ""}
            onChange={(event) => chooseProject(event.target.value)}
            className="border border-black bg-white px-2 py-1"
          >
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </label>
      )}

      {reply !== null && phase.kind !== "searching" && (
        <div className="flex flex-col gap-4">
          {/* Names the search these results came from, so results left over
              from an earlier search are never mistaken for new ones. */}
          {lastQuery !== null && (
            <p className="font-medium">Results for: {lastQuery}</p>
          )}

          {/* What the model added, or why it added nothing. */}
          {reply.decomposition.status === "used" && (
            <p className="text-sm">
              Also searched: {reply.decomposition.subqueries.join("; ")} — sent
              to {listNames(reply.decomposition.sent_to)}, took{" "}
              {reply.decomposition.seconds.toFixed(1)}s.
            </p>
          )}
          {/* The model answered, but nothing it offered was usable. */}
          {reply.decomposition.reason === "no_subqueries" && (
            <p className="text-sm">
              Reduced mode. No related queries were added, so only your
              original query was searched.
            </p>
          )}

          {reply.decomposition.status === "reduced" &&
            reply.decomposition.reason !== "no_subqueries" && (
              <p className="text-sm">
                Reduced mode: searched your original query only, because{" "}
                {REASON_WORDS[reply.decomposition.reason ?? ""] ??
                  "the query model could not help"}
                .
              </p>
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
                    if (checked.filters === null) return;
                    stopAutoTimer();
                    submittedRef.current = lastQuery;
                    void begin(lastQuery, checked.filters);
                  }}
                  disabled={lastQuery === null || busy}
                  className="border border-black bg-white px-4 py-1 disabled:text-black"
                >
                  Retry
                </button>
              </div>
            </div>
          )}

          <HiddenSummary hidden={reply.hidden} />

          <div className="flex flex-col gap-1">
            <p>
              {reply.results.length}{" "}
              {reply.results.length === 1 ? "paper" : "papers"}
            </p>

            {/* Nothing is reordered until the reader asks for it. */}
            {rankState.state === "working" && (
              <p className="text-sm">
                Preparing relevance order: {rankState.done} of{" "}
                {rankState.total}
              </p>
            )}

            {rankState.state === "ready" && (
              <div>
                <button
                  type="button"
                  onClick={() =>
                    setSortedFor(sorted ? null : rankSignature)
                  }
                  className="border border-black bg-white px-4 py-1"
                >
                  {sorted ? "Original order" : "Sort by relevance"}
                </button>
              </div>
            )}

            {rankState.state === "unavailable" && (
              <div className="flex flex-col gap-2 border border-black p-3">
                <p>{rankState.message}</p>
                <div>
                  <button
                    type="button"
                    onClick={() => setRankReloads((count) => count + 1)}
                    className="border border-black bg-white px-4 py-1"
                  >
                    Retry
                  </button>
                </div>
              </div>
            )}

            <p className="text-sm">
              {sorted ? RELEVANCE_NOTE : SOURCE_ORDER_NOTE}
            </p>
          </div>

          {noResults ? (
            <p className="border border-black p-3">{emptyText()}</p>
          ) : (
            <ResultList
              results={shownResults}
              save={saveControl}
              relevance={sorted ? relevance : undefined}
            />
          )}
        </div>
      )}
    </div>
  );
}
