"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Link from "next/link";
import { useAuth } from "@clerk/nextjs";
import { SOURCES } from "@/components/preferences-form";
import { useProjects } from "@/components/projects-provider";
import BackToTop from "@/components/back-to-top";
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
  type FocusRequest,
  type Paper,
  type RelevanceInfo,
  type SaveControl,
  type SaveState,
  type SearchReply,
} from "@/components/search-results";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  checkboxClass,
  hintClass,
  inputClass,
  labelClass,
  selectClass,
} from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { Spinner } from "@/components/ui/spinner";
import {
  SERVICE_DOWN,
  SIGN_IN_FAILED,
  SOMETHING_WRONG,
  UNREACHABLE,
  UNREADABLE,
} from "@/lib/paper-api";
import { samePaper, type PaperLike } from "@/lib/paper-identity";
import {
  clearLastSearch,
  matchSuggestions,
  readAgreement,
  readDecompose,
  readHistory,
  readLastScroll,
  readLastSearch,
  rememberSearch,
  setDecompose,
  subscribeDecompose,
  writeAgreement,
  writeLastScroll,
  writeLastSearch,
} from "@/lib/search-prefs";
import { joinWords } from "@/lib/text";

const MAX_QUERY = 300;

/** One whole search, from asking for a token to reading the reply. */
const SEARCH_LIMIT_MS = 30_000;

/** How long to wait after the last filter change before searching again. */
const AUTO_DELAY_MS = 1000;

const TOO_LONG = "The search took too long. Please try again.";

/** How many results are shown at first, and how many more each press adds. */
const PAGE_SIZE = 12;

/** Where this page keeps how many results were showing, next to the scroll. */
function shownKey(userId: string, projectId: string | null): string {
  return `scholix:search-shown:${userId}:${projectId ?? "none"}`;
}

function readShown(userId: string, projectId: string | null): number {
  try {
    const value = Number(
      window.sessionStorage.getItem(shownKey(userId, projectId)),
    );
    return Number.isSafeInteger(value) && value > PAGE_SIZE ? value : PAGE_SIZE;
  } catch {
    return PAGE_SIZE;
  }
}

function writeShown(
  userId: string,
  projectId: string | null,
  count: number,
): void {
  try {
    window.sessionStorage.setItem(shownKey(userId, projectId), String(count));
  } catch {
    // Remembering is optional.
  }
}

/** "3 filters active", or "1 filter active". */
function activeWords(count: number): string {
  return `${count} ${count === 1 ? "filter" : "filters"} active`;
}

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

function listNames(values: string[]): string {
  return joinWords(values.map(sourceLabel));
}

/** Which search a ranking or a sort choice belongs to. */
function signatureOf(query: string, reply: SearchReply): string {
  return `${query}\u0000${reply.results
    .map((paper) => paper.id)
    .join("\u0001")}`;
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

/** One half of the sort control. */
function sortClass(chosen: boolean): string {
  return `min-h-11 cursor-pointer rounded-full border px-4 text-sm font-medium transition-colors duration-150 ${
    chosen
      ? "border-primary bg-tint text-ink"
      : "border-line bg-card text-ink hover:bg-tint/40"
  }`;
}

/** A paper already in the project, with the id its own page uses. */
type SavedRow = PaperLike & { id: string };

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
  // Shared with the top bar, so both always name the same project.
  const {
    projects,
    status: projectsStatus,
    error: projectsError,
    activeId,
    setActive,
    reload: reloadProjects,
  } = useProjects();

  const [account, setAccount] = useState<Account | null>(null);
  const [query, setQuery] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [reply, setReply] = useState<SearchReply | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [lastQuery, setLastQuery] = useState<string | null>(null);
  // The filters the results on screen were searched with.
  const [lastFilters, setLastFilters] = useState<Filters>({});

  const [filtersOpen, setFiltersOpen] = useState(false);
  // Set when the "filters active" chip opened the panel, so the keyboard
  // follows into it rather than being left on a chip that has gone.
  const focusPanelRef = useRef(false);
  const panelRef = useRef<HTMLDivElement | null>(null);

  // How many of the results are on the page, and which one the keyboard
  // should land on after "Show more".
  const [shownCount, setShownCount] = useState(PAGE_SIZE);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const shownRef = useRef(PAGE_SIZE);
  const [draft, setDraft] = useState<FilterDraft>(() => emptyDraft([]));

  // Carries the project it belongs to, so it is never read for another.
  const [saved, setSaved] = useState<{
    projectId: string;
    papers: SavedRow[];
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
    () => false,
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
  // Used when localStorage is unavailable, so agreement still holds for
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
  const queryRef = useRef("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  // The project whose kept search has been looked for, and how far down
  // the page it should open.
  const restoredRef = useRef<string | null | undefined>(undefined);
  const scrollRef = useRef<number | null>(null);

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
    return readAgreement(userId) ?? remembered.current ?? [];
  }, [userId]);

  const writeAgreed = useCallback(
    (values: string[]) => {
      remembered.current = values;
      writeAgreement(userId, values);
    },
    [userId],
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
        return { kind: "error", message: UNREACHABLE };
      }

      if (signal.aborted) return null;

      if (response.status === 403) return { kind: "deleting" };
      if (response.status === 401) {
        return { kind: "error", message: SIGN_IN_FAILED };
      }
      if (response.status === 503) {
        return { kind: "error", message: SERVICE_DOWN };
      }
      if (!response.ok) {
        return { kind: "error", message: SOMETHING_WRONG };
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
        return { kind: "error", message: UNREADABLE };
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
        setAccount({ kind: "error", message: SIGN_IN_FAILED });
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

  const fetchSaved = useCallback(
    async (
      projectId: string,
      signal: AbortSignal,
    ): Promise<SavedRow[] | null> => {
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
        const rows = (await response.json()) as SavedRow[];
        if (signal.aborted) return null;
        return rows.map((row) => ({ ...asIdentity(row), id: row.id }));
      } catch {
        // The server stays the authority; without this list the buttons
        // simply all read "Save".
        return null;
      }
    },
    [apiBase, token],
  );

  useEffect(() => {
    if (activeId === null) return;
    const controller = new AbortController();
    const wanted = activeId;

    async function start() {
      const rows = await fetchSaved(wanted, controller.signal);
      if (rows === null || controller.signal.aborted) return;
      // A late reply for a project the reader has left must not mark the
      // results now on screen.
      setSaved({ projectId: wanted, papers: rows });
    }

    void start();
    return () => controller.abort();
  }, [fetchSaved, activeId]);

  function saveKey(projectId: string, paperId: string): string {
    return `${projectId}\u0000${paperId}`;
  }

  async function savePaper(paper: Paper) {
    const projectId = activeId;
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
      fail(SIGN_IN_FAILED);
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
      fail(UNREACHABLE);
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
          ? SIGN_IN_FAILED
          : response.status === 503
            ? SERVICE_DOWN
            : response.status === 403
              ? "Your account is being deleted."
              : response.status === 404
                ? "That project could not be found."
                : response.status === 422
                  ? "This paper could not be saved."
                  : SOMETHING_WRONG,
      );
      return;
    }

    // The reply carries the id of the saved paper's own page. Without it
    // the paper is saved all the same, only not linked.
    let id = "";
    try {
      const body = (await response.json()) as { id?: unknown };
      if (typeof body.id === "string") id = body.id;
    } catch {
      id = "";
    }

    setSaveStates((current) => ({ ...current, [key]: "saved" }));
    setSaved((current) =>
      // The reader may have moved to another project in the meantime.
      current !== null && current.projectId !== projectId
        ? current
        : {
            projectId,
            papers: [
              ...(current?.papers ?? []),
              { ...asIdentity(paper), id },
            ],
          },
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
          body: JSON.stringify({ project_id: activeId }),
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
  }, [apiBase, token, activeId, savedCount]);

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
    return signatureOf(lastQuery, reply);
  }, [reply, lastQuery]);

  // Latest values for the ranking driver, which must not restart when
  // one of them changes.
  useEffect(() => {
    replyRef.current = reply;
    lastQueryRef.current = lastQuery;
    queryRef.current = query;
    shownRef.current = shownCount;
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
          giveUp(SIGN_IN_FAILED);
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
              response.status === 401 ? SIGN_IN_FAILED : RANK_FAILED,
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
      setSearchError(UNREACHABLE);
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
        message = SIGN_IN_FAILED;
      } else if (response.status === 503) {
        message = SERVICE_DOWN;
      } else {
        message = SOMETHING_WRONG;
      }
      if (gone()) return;
      setPhase({ kind: "idle" });
      setSearchError(message);
      return;
    }

    try {
      const loaded = (await response.json()) as SearchReply;
      if (gone()) return;
      // New results start where the reader is, not where old ones were left.
      scrollRef.current = null;
      // A new search starts again from the first results.
      setShownCount(PAGE_SIZE);
      setFocusRequest(null);
      setReply(loaded);
      setLastQuery(text);
      setLastFilters(filters);
      setPhase({ kind: "done" });
      // A finished search is worth offering back in this tab.
      setHistory(rememberSearch(sessionId, text));
    } catch {
      if (gone()) return;
      setPhase({ kind: "idle" });
      setSearchError(UNREADABLE);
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
        setSearchError(SIGN_IN_FAILED);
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

  // ---------------------------------------------------- the kept search

  const sorted = rankSignature !== "" && sortedFor === rankSignature;
  const readyAccount = account?.kind === "ready" ? account : null;

  // Bring back this project's last search when there is nothing on screen.
  // Results that are on screen stay there when the project changes, so
  // they can still be saved to the new one.
  useEffect(() => {
    if (readyAccount === null || projectsStatus === "loading") return;
    const sourcesOn = readyAccount.enabled;
    let left = false;

    async function restore() {
      // After the effects of this render, which set the filters up.
      await Promise.resolve();
      if (left || restoredRef.current === activeId) return;
      restoredRef.current = activeId;
      if (
        replyRef.current !== null ||
        submittedRef.current !== null ||
        queryRef.current !== ""
      ) {
        return;
      }
      const last = readLastSearch(userId, activeId);
      if (last === null) return;

      let kept = draftFromFilters(last.filters, sourcesOn);
      // Every source it used has since been switched off.
      if (kept.sources.length === 0) kept = { ...kept, sources: sourcesOn };

      // Recorded as already sent, so restoring never searches by itself.
      submittedRef.current = last.query;
      sentFiltersRef.current = JSON.stringify(
        checkDraft(kept, sourcesOn).filters ?? {},
      );
      scrollRef.current = readLastScroll(userId, activeId);
      // As many results as were showing, so the kept position is there.
      setShownCount(readShown(userId, activeId));

      setQuery(last.query);
      setDraft(kept);
      setReply(last.reply);
      setLastQuery(last.query);
      setLastFilters(last.filters);
      setSortedFor(last.sorted ? signatureOf(last.query, last.reply) : null);
      setPhase({ kind: "done" });
    }

    void restore();
    return () => {
      left = true;
    };
  }, [readyAccount, projectsStatus, activeId, userId]);

  // Keep whatever is on screen, under the project it is on screen for.
  useEffect(() => {
    if (reply === null || lastQuery === null || projectsStatus === "loading") {
      return;
    }
    writeLastSearch(userId, activeId, {
      query: lastQuery,
      filters: lastFilters,
      reply,
      sorted,
    });
  }, [reply, lastQuery, lastFilters, sorted, userId, activeId, projectsStatus]);

  // A layout effect, because its clean-up runs before the next page has
  // replaced this one and changed the scroll position.
  useLayoutEffect(() => {
    const keep = () => {
      // Not while there is nothing on screen, or before the kept position
      // has been used.
      if (replyRef.current === null || scrollRef.current !== null) return;
      writeLastScroll(userId, activeId, window.scrollY);
      writeShown(userId, activeId, shownRef.current);
    };
    window.addEventListener("pagehide", keep);
    return () => {
      window.removeEventListener("pagehide", keep);
      keep();
    };
  }, [userId, activeId]);

  // Runs once the kept results are on the page. In relevance order it
  // waits for that order too.
  const settledOrder =
    sortedFor === null || (ranked !== null && ranked.state.state !== "working");
  useEffect(() => {
    if (reply === null || scrollRef.current === null || !settledOrder) return;
    const top = scrollRef.current;
    scrollRef.current = null;
    // Unless the reader has already started scrolling.
    if (window.scrollY === 0) window.scrollTo(0, top);
  }, [reply, settledOrder]);

  /** Start over: no query, filters or results, here or kept. */
  function clearSearch() {
    // Only a search is dropped: the same controller also carries the first
    // load of the sources, which must finish.
    if (phase.kind === "searching") abortRef.current?.abort();
    runRef.current += 1;
    stopTimer();
    stopAutoTimer();
    submittedRef.current = null;
    sentFiltersRef.current = null;
    scrollRef.current = null;
    closeSuggestions();
    setQuery("");
    setDraft(emptyDraft(enabled));
    setReply(null);
    setLastQuery(null);
    setSearchError(null);
    setPhase({ kind: "idle" });
    setShownCount(PAGE_SIZE);
    setFocusRequest(null);
    clearLastSearch(userId, activeId);
    writeShown(userId, activeId, PAGE_SIZE);
    // The button goes away with the search.
    inputRef.current?.focus();
  }

  // After the chip opened the panel, its first field takes the keyboard.
  useEffect(() => {
    if (!filtersOpen || !focusPanelRef.current) return;
    focusPanelRef.current = false;
    panelRef.current
      ?.querySelector<HTMLElement>("input, select, button")
      ?.focus();
  }, [filtersOpen]);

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
  // Said on a line of its own, apart from sources that really failed.
  const limited = failed.filter((entry) => entry.status === "rate_limited");
  const broken = failed.filter((entry) => entry.status !== "rate_limited");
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
    // Out of the way, so the results are not pushed down the page.
    setFiltersOpen(false);
    void begin(text, checked.filters);
  }

  // No project means no Save buttons at all.
  const saveControl: SaveControl | undefined =
    activeId === null
      ? undefined
      : {
          stateFor: (paper: Paper) => {
            const explicit = saveStates[saveKey(activeId, paper.id)];
            if (explicit !== undefined) return explicit;
            if (
              saved !== null &&
              saved.projectId === activeId &&
              saved.papers.some((row) => samePaper(asIdentity(paper), row))
            ) {
              return "saved";
            }
            return "idle";
          },
          errorFor: (paper: Paper) =>
            saveErrors[saveKey(activeId, paper.id)] ?? null,
          hrefFor: (paper: Paper) => {
            if (saved === null || saved.projectId !== activeId) return null;
            const row = saved.papers.find(
              (entry) => entry.id !== "" && samePaper(asIdentity(paper), entry),
            );
            return row === undefined ? null : `/papers/${activeId}/${row.id}`;
          },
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

  const retryButton = (
    <Button
      type="button"
      variant="secondary"
      onClick={() => {
        if (lastQuery === null || busy) return;
        if (checked.filters === null) return;
        stopAutoTimer();
        submittedRef.current = lastQuery;
        setFiltersOpen(false);
        void begin(lastQuery, checked.filters);
      }}
      disabled={lastQuery === null || busy}
    >
      Retry
    </Button>
  );

  if (account?.kind === "deleting") {
    return (
      <Notice
        tone="warning"
        message={
          <p>
            Your account is being deleted, so searching is switched off. You can
            follow the progress on the{" "}
            <Link href="/privacy" className="text-primary underline">
              Privacy page
            </Link>
            .
          </p>
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <Card className="p-5">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (trimmed === "" || busy) return;
            // Pressing Search cancels any filter change still waiting.
            stopAutoTimer();
            if (checked.filters === null) return;
            submittedRef.current = trimmed;
            // Out of the way, so the results are not pushed down the page.
            setFiltersOpen(false);
            void begin(trimmed, checked.filters);
          }}
        >
          <div className="relative">
            <label className="flex flex-col gap-1.5">
              <span className={labelClass}>Search papers</span>
              <span className="relative block">
                <svg
                  aria-hidden="true"
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted"
                >
                  <circle cx="11" cy="11" r="7" />
                  <path d="m20 20-4-4" />
                </svg>
                <input
                  ref={inputRef}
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
                  className={`min-h-11 pl-10 ${inputClass}`}
                />
              </span>
            </label>

            {options.length > 0 && (
              <ul
                id="scholix-suggestions"
                role="listbox"
                className="absolute top-full right-0 left-0 z-20 mt-1 flex flex-col overflow-hidden rounded-lg border border-line bg-card py-1 shadow-sm"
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
                      className={`w-full cursor-pointer px-3 py-2 text-left text-ink ${
                        index === highlighted ? "bg-tint/50" : "hover:bg-page"
                      }`}
                    >
                      {option}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Search, Filters and Clear, with the subqueries box at the far
              end; it wraps below on a phone. */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="submit"
                variant="primary"
                disabled={trimmed === "" || busy || checked.filters === null}
              >
                {busy && <Spinner />}
                {busy ? "Searching…" : "Search"}
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setFiltersOpen((open) => !open)}
                aria-expanded={filtersOpen}
              >
                {filtersOpen ? "Hide filters" : "Filters"}
                {/* While the panel is closed the chip beside this button
                    says the same, so it is not repeated here. */}
                {filtersOpen && filterCount !== null && filterCount > 0 && (
                  <span className="rounded-full bg-tint px-2 py-0.5 text-[13px] text-ink">
                    {filterCount} on
                  </span>
                )}
                {checked.filters === null && " (check values)"}
              </Button>
              {!filtersOpen && filterCount !== null && filterCount > 0 && (
                // 44px tall to tap; the pill inside is what shows.
                <button
                  type="button"
                  onClick={() => {
                    focusPanelRef.current = true;
                    setFiltersOpen(true);
                  }}
                  className="group inline-flex min-h-11 cursor-pointer items-center rounded-full"
                >
                  <span className="rounded-full bg-tint px-3 py-1 text-sm font-medium text-ink group-hover:underline">
                    {activeWords(filterCount)}
                  </span>
                </button>
              )}
              {(reply !== null || query !== "") && (
                <Button
                  type="button"
                  variant="ghost"
                  aria-label="Clear the search and its results"
                  onClick={clearSearch}
                >
                  Clear
                </Button>
              )}
            </div>

            {/* 44px tall, and every part of the row ticks the box. */}
            <label className="flex min-h-11 w-fit sm:ml-auto cursor-pointer items-center gap-2 pr-2">
              <input
                type="checkbox"
                checked={decomposeOn}
                onChange={(event) => setDecompose(userId, event.target.checked)}
                className={checkboxClass}
              />
              <span>Break my query into subqueries</span>
            </label>
          </div>

          {account === null && <p className={hintClass}>Loading your sources…</p>}

          {/* One quiet footer for where the search goes and the model. */}
          {(enabled.length > 0 || modelState !== null) && (
            <div className="flex flex-wrap gap-x-6 gap-y-1 border-t border-line pt-3 text-sm text-muted">
              {enabled.length > 0 && (
                <p className={hintClass}>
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
                <p className={hintClass}>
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
            </div>
          )}
        </form>
      </Card>

      {/* Before anything has been searched. Nothing is sent from here. */}
      {reply === null &&
        query === "" &&
        phase.kind === "idle" &&
        account?.kind === "ready" &&
        searchError === null && (
          <Card className="flex flex-col items-center gap-2 px-5 py-10 text-center">
            <svg
              aria-hidden="true"
              width="28"
              height="28"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              className="text-primary"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-4-4" />
            </svg>
            <h2 className="text-[17px] font-semibold text-ink">
              Find papers across your sources
            </h2>
            {enabled.length > 0 && (
              <p className="max-w-[60ch] text-muted">
                Type a topic, a title or an author, then press Search. Results
                from {listNames(enabled)} are merged into one list.
              </p>
            )}
          </Card>
        )}

      {/* What pressing Search did, right where the button is: the agreement
          box, the searching message and any error. Putting these above the
          filter panel means the answer is never off screen. */}
      {phase.kind === "confirm" && (
        <div
          ref={confirmRef}
          tabIndex={-1}
          role="group"
          aria-labelledby="scholix-agreement-heading"
          className="flex flex-col gap-3 rounded-lg bg-tint p-4 text-ink"
        >
          <h2 id="scholix-agreement-heading" className="font-semibold">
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
            <Button type="button" variant="primary" onClick={agree}>
              Agree and search
            </Button>
            <Button type="button" variant="secondary" onClick={cancel}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {busy && <p className="text-muted">Searching…</p>}

      {searchError !== null && <Notice tone="danger" message={searchError} />}

      {filtersOpen && (
        <div ref={panelRef} className="flex flex-col gap-4">
          <SearchFilters
            draft={draft}
            enabled={enabled}
            errors={checked.errors}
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
        <Notice tone="danger" message={account.message} />
      )}

      {noSources && (
        <Notice
          tone="warning"
          message={
            <p>
              No sources are switched on, so nothing can be searched. Turn at
              least one on in{" "}
              <Link href="/preferences" className="text-primary underline">
                Preferences
              </Link>
              .
            </p>
          }
        />
      )}

      {/* Where a saved paper goes. Loading this can fail without stopping
          a search: only the Save buttons depend on it. */}
      {projectsStatus === "error" && (
        <Notice
          tone="danger"
          message={
            <>
              <p>{projectsError}</p>
              <p className="text-sm">
                Searching still works; saving needs your project list.
              </p>
            </>
          }
          action={
            <Button type="button" variant="secondary" onClick={reloadProjects}>
              Retry
            </Button>
          }
        />
      )}

      {projectsStatus === "ready" && projects.length === 0 && (
        <Notice
          tone="info"
          message={
            <p>
              Create a project in the{" "}
              <Link href="/" className="text-primary underline">
                Library
              </Link>{" "}
              to save papers.
            </p>
          }
        />
      )}

      {reply !== null && phase.kind !== "searching" && (
        <div className="flex flex-col gap-4">
          {/* Names the search these results came from, so results left over
              from an earlier search are never mistaken for new ones. */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            {lastQuery !== null && (
              <p className="min-w-0 text-[17px] font-semibold break-words text-ink">
                Results for: {lastQuery}
              </p>
            )}

            {projectsStatus === "ready" && projects.length > 0 && (
              <label className="flex max-w-full flex-wrap items-center gap-2">
                <span className={labelClass}>Save to</span>
                <select
                  value={activeId ?? ""}
                  onChange={(event) => setActive(event.target.value)}
                  className={`${selectClass} w-auto! max-w-full`}
                >
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          {/* What the model added, or why it added nothing. */}
          {reply.decomposition.status === "used" && (
            <p className={hintClass}>
              Also searched: {reply.decomposition.subqueries.join("; ")} — sent
              to {listNames(reply.decomposition.sent_to)},{" "}
              {/* Related queries the server remembered took no time. */}
              {reply.decomposition.seconds < 0.05
                ? "cached"
                : `took ${reply.decomposition.seconds.toFixed(1)}s`}
              .
            </p>
          )}
          {/* The model answered, but nothing it offered was usable. */}
          {reply.decomposition.reason === "no_subqueries" && (
            <p className={hintClass}>
              Reduced mode. No related queries were added, so only your
              original query was searched.
            </p>
          )}

          {reply.decomposition.status === "reduced" &&
            reply.decomposition.reason !== "no_subqueries" && (
              <p className={hintClass}>
                Reduced mode: searched your original query only, because{" "}
                {REASON_WORDS[reply.decomposition.reason ?? ""] ??
                  "the query model could not help"}
                .
              </p>
            )}

          <SourceStatusList sources={reply.sources} />

          {limited.length > 0 && (
            <Notice
              tone="warning"
              message={limited.map((entry) => (
                <p key={entry.source}>
                  {sourceLabel(entry.source)} is busy right now, so its results
                  are missing. Try again in a minute.
                </p>
              ))}
              action={broken.length === 0 && retryButton}
            />
          )}

          {broken.length > 0 && (
            <Notice
              tone="danger"
              message={
                <p>
                  These sources could not answer:{" "}
                  {listNames(broken.map((entry) => entry.source))}.
                  {/* With nothing to show, pointing at results below would be
                      wrong, so that sentence is left out. */}
                  {!noResults &&
                    " Results from the other sources are shown below."}
                </p>
              }
              action={retryButton}
            />
          )}

          <HiddenSummary hidden={reply.hidden} />

          <div className="flex flex-col items-start gap-2">
            {/* The count on the left, the sort toggle on the right; they
                stack on a phone. */}
            <div className="flex w-full flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p>
                {reply.results.length}{" "}
                {reply.results.length === 1 ? "paper" : "papers"}
              </p>

              {rankState.state === "ready" && (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    aria-pressed={sorted}
                    onClick={() => {
                      setSortedFor(rankSignature);
                      setShownCount(PAGE_SIZE);
                      setFocusRequest(null);
                    }}
                    className={sortClass(sorted)}
                  >
                    Sort by relevance
                  </button>
                  <button
                    type="button"
                    aria-pressed={!sorted}
                    onClick={() => {
                      setSortedFor(null);
                      setShownCount(PAGE_SIZE);
                      setFocusRequest(null);
                    }}
                    className={sortClass(!sorted)}
                  >
                    Original order
                  </button>
                </div>
              )}
            </div>

            {/* Nothing is reordered until the reader asks for it. */}
            {rankState.state === "working" && (
              <p className={hintClass}>
                {/* The server counts papers with identical text once. The
                    repeats are added back, so this ends on the same number
                    as the total above. */}
                Preparing relevance order:{" "}
                {rankState.done + reply.results.length - rankState.total} of{" "}
                {reply.results.length}
              </p>
            )}

            {rankState.state === "unavailable" && (
              <Notice
                tone="danger"
                message={rankState.message}
                action={
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => setRankReloads((count) => count + 1)}
                  >
                    Retry
                  </Button>
                }
              />
            )}

            <p className={hintClass}>
              {sorted ? RELEVANCE_NOTE : SOURCE_ORDER_NOTE}
            </p>
          </div>

          {noResults ? (
            <Card className="p-5">
              <p>{emptyText()}</p>
            </Card>
          ) : (
            <>
              <ResultList
                results={shownResults.slice(0, shownCount)}
                save={saveControl}
                relevance={sorted ? relevance : undefined}
                focus={focusRequest}
              />
              {shownResults.length > PAGE_SIZE && (
                <div className="flex flex-col items-start gap-2">
                  {shownCount < shownResults.length && (
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        const from = shownCount;
                        setShownCount(from + PAGE_SIZE);
                        // The keyboard goes to the first new result, since
                        // this button moves down or goes away.
                        setFocusRequest((last) => ({
                          index: from,
                          tick: (last?.tick ?? 0) + 1,
                        }));
                      }}
                    >
                      {shownResults.length - shownCount < PAGE_SIZE
                        ? `Show the last ${shownResults.length - shownCount}`
                        : `Show ${PAGE_SIZE} more`}
                    </Button>
                  )}
                  <p className={hintClass} aria-live="polite">
                    Showing {Math.min(shownCount, shownResults.length)} of{" "}
                    {shownResults.length}
                  </p>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {reply !== null && (
        <BackToTop
          onTop={() => inputRef.current?.focus({ preventScroll: true })}
        />
      )}
    </div>
  );
}
