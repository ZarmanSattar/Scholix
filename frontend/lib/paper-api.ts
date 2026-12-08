"use client";

/**
 * Talking to the paper endpoints: PDFs, background jobs and summaries.
 *
 * The PDF card and the summary card ask the same questions in the same
 * way, so the sign-in handling, the plain error sentences and the one way
 * of watching a job live here rather than twice over.
 *
 * No message built here carries an address, a setting value or a token.
 * Nothing is invented either: a field the server did not send stays
 * missing instead of being filled in.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/nextjs";

// ------------------------------------------------------------------ shapes

export type Job = {
  id: string;
  project_id: string;
  paper_id: string;
  kind: string;
  level: string | null;
  state: string;
  error_code: string | null;
  error_message: string | null;
  retryable: boolean;
  attempts: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
};

export type UploadAccepted = {
  paper_id: string;
  paper_hash: string;
  pages: number;
  job_id: string | null;
  job_state: string | null;
  status: string;
};

/** Where one source anchor sits in the paper, for labelling it. */
export type AnchorDetail = {
  id: string;
  section: string | null;
  heading: string | null;
  page: number | null;
  field: string | null;
};

export type Summary = {
  paper_id: string;
  mode: string;
  level: string;
  summary_text: string;
  problem: string | null;
  methodology: string | null;
  results: string | null;
  limitations: string | null;
  incomplete_fields: unknown;
  source_anchors: unknown;
  // Left out by an older server.
  anchor_details?: unknown;
  provider: string;
  model: string;
  prompt_version: string;
  parser_version: string;
  stored: boolean;
  // Left out by an older server, which reads as current.
  current?: boolean;
  outdated?: unknown;
};

export type SummaryAnswer = {
  level: string;
  mode: string;
  cached: boolean;
  summary: Summary | null;
  job_id: string | null;
  job_state: string | null;
};

export type Passage = {
  paper_id: string;
  passage_id: string;
  ordinal: number;
  section: string | null;
  text: string;
  page: number | null;
  coords: unknown;
  superseded: boolean;
};

export type SummarizerStatus = {
  provider: string;
  model: string;
  parser_reachable: boolean;
  cache_reachable: boolean;
};

/** Only the strings out of a list the server sent, in order, once each. */
export function textList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const kept: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const tidy = entry.trim();
    if (tidy !== "" && !kept.includes(tidy)) kept.push(tidy);
  }
  return kept;
}

// ---------------------------------------------------------------- messages

export const SIGN_IN_FAILED =
  "Your sign-in was not accepted. Please sign in again.";

export const SERVICE_DOWN =
  "The sign-in service is unavailable. Please try again in a moment.";

export const UNREACHABLE =
  "Could not reach the server. Is the backend running?";

export const SOMETHING_WRONG = "Something went wrong. Try again.";

export const UNREADABLE = "The server sent a response we could not read.";

export const BEING_DELETED =
  "Your account is being deleted, so this is unavailable.";

const GENERIC = new Map<number, string>([
  [400, "That was not accepted."],
  [404, "That could not be found. It may have been removed."],
  [409, "That cannot be done just now."],
  [413, "That file is larger than the server accepts."],
  [415, "That kind of file is not accepted."],
  [422, "That was not accepted."],
]);

/**
 * What went wrong, in words, plus the server's own short code when it
 * sent one: a refused upload carries both.
 */
export type Problem = { message: string; reason: string | null };

async function detailOf(response: Response): Promise<Problem | null> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null) return null;

  const detail = (body as { detail?: unknown }).detail;

  if (typeof detail === "string" && detail.trim() !== "") {
    return { message: detail.trim(), reason: null };
  }

  if (typeof detail === "object" && detail !== null) {
    const shaped = detail as { reason?: unknown; message?: unknown };
    const message =
      typeof shaped.message === "string" ? shaped.message.trim() : "";
    const reason = typeof shaped.reason === "string" ? shaped.reason : null;
    if (message !== "") return { message, reason };
  }

  return null;
}

/**
 * Turn a refused reply into one sentence a reader can act on.
 *
 * Sign-in and deletion are said in our own words, so they read the same
 * everywhere. Everything else prefers the server's sentence, which is
 * already written for a reader, and falls back to a plain one.
 */
export async function problemFrom(response: Response): Promise<Problem> {
  if (response.status === 401) return { message: SIGN_IN_FAILED, reason: null };
  if (response.status === 503) return { message: SERVICE_DOWN, reason: null };
  if (response.status === 403) return { message: BEING_DELETED, reason: null };

  const detail = await detailOf(response);
  if (detail !== null) return detail;

  const known = GENERIC.get(response.status);
  if (known !== undefined) return { message: known, reason: null };
  return { message: SOMETHING_WRONG, reason: null };
}

/** Whether a thrown error is only our own abort on the way out. */
export function wasAborted(caught: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (caught as Error)?.name === "AbortError";
}

// -------------------------------------------------------------- job states

export const QUEUED = "queued";
export const RUNNING = "running";
export const COMPLETED = "completed";
export const FAILED = "failed";
export const CANCELLED = "cancelled";

/** Whether this job is still going, and so still worth asking about. */
export function isActive(state: string | null | undefined): boolean {
  return state === QUEUED || state === RUNNING;
}

const PARSE_WORDS = new Map<string, string>([
  [QUEUED, "Waiting to read the PDF"],
  [RUNNING, "Reading the PDF now"],
  [COMPLETED, "The PDF has been read"],
  [FAILED, "The PDF could not be read"],
  [CANCELLED, "Reading was stopped"],
]);

const SUMMARY_WORDS = new Map<string, string>([
  [QUEUED, "Waiting to write the summary"],
  [RUNNING, "Writing the summary now"],
  [COMPLETED, "The summary is ready"],
  [FAILED, "The summary could not be written"],
  [CANCELLED, "Writing was stopped"],
]);

export function jobWords(kind: "parse" | "summarize", state: string): string {
  const words = kind === "parse" ? PARSE_WORDS : SUMMARY_WORDS;
  return words.get(state) ?? state;
}

// ---------------------------------------------------------------- sign-in

/**
 * A bearer token, or nothing.
 *
 * The token and any error behind it are never surfaced or logged, which
 * is the rule the older panels follow too.
 */
export function useBearer(): () => Promise<string | null> {
  const { getToken } = useAuth();
  return useCallback(async (): Promise<string | null> => {
    try {
      return await getToken();
    } catch {
      return null;
    }
  }, [getToken]);
}

// ------------------------------------------------------------ watching work

/** Two seconds between reads of a job. */
export const POLL_MS = 2000;

export type JobWatch = { job: Job | null; error: string | null };

/** What was last read, and which watch it belongs to. */
type Watched = { key: string; job: Job | null; error: string | null };

/**
 * Follow one job until it stops.
 *
 * A read is only ever asked for while the job is queued or running; the
 * next read is scheduled after the previous one has come back, so two are
 * never in flight at once; and everything stops when the card goes away
 * or the job reaches any other state. `restartKey` is what a retry
 * changes to start the watch again on the same job.
 *
 * What was read is stored under the watch it belongs to, so a reply for
 * an earlier job can never be shown against a later one, and nothing has
 * to be cleared on the way in.
 */
export function useJobWatch({
  apiBase,
  jobId,
  restartKey,
  bearer,
  onSettled,
}: {
  apiBase: string;
  jobId: string | null;
  restartKey: number;
  bearer: () => Promise<string | null>;
  onSettled?: (job: Job) => void;
}): JobWatch {
  const key = `${jobId ?? ""}:${restartKey}`;
  const [seen, setSeen] = useState<Watched>({
    key: "",
    job: null,
    error: null,
  });

  // Held in a ref so a new callback on every render cannot restart the
  // watch, which would mean a fresh request each render.
  const settled = useRef<((job: Job) => void) | undefined>(onSettled);
  useEffect(() => {
    settled.current = onSettled;
  }, [onSettled]);

  useEffect(() => {
    if (jobId === null) return;

    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const controller = new AbortController();
    const signal = controller.signal;

    // A failure keeps the last state that was read, so the buttons that
    // go with it stay where they were.
    function fail(message: string) {
      setSeen((current) => ({
        key,
        job: current.key === key ? current.job : null,
        error: message,
      }));
    }

    async function read() {
      if (stopped) return;

      const token = await bearer();
      if (stopped) return;
      if (!token) {
        fail(SIGN_IN_FAILED);
        return;
      }

      let response: Response;
      try {
        response = await fetch(`${apiBase}/api/v1/jobs/${jobId}`, {
          method: "GET",
          headers: { Authorization: `Bearer ${token}` },
          signal,
        });
      } catch (caught) {
        if (stopped || wasAborted(caught, signal)) return;
        fail(UNREACHABLE);
        return;
      }
      if (stopped) return;

      if (!response.ok) {
        const problem = await problemFrom(response);
        if (stopped) return;
        fail(problem.message);
        return;
      }

      let next: Job;
      try {
        next = (await response.json()) as Job;
      } catch {
        if (stopped) return;
        fail(UNREADABLE);
        return;
      }
      if (stopped) return;

      setSeen({ key, job: next, error: null });

      if (isActive(next.state)) {
        timer = setTimeout(() => void read(), POLL_MS);
        return;
      }
      settled.current?.(next);
    }

    void read();

    return () => {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      controller.abort();
    };
  }, [apiBase, jobId, key, restartKey, bearer]);

  if (seen.key !== key) return { job: null, error: null };
  return { job: seen.job, error: seen.error };
}

// ------------------------------------------------------------- time limits

/** How long one whole request may take, sign-in and reply included. */
export const REQUEST_LIMIT_MS = 20_000;

export const TOO_SLOW = "The server took too long to answer. Try again.";

/**
 * Run one request, giving up after the limit.
 *
 * Running out of time is an error a reader should see. An abort from
 * `outer`, such as leaving the page, stays silent and gives null. The
 * race also covers waiting for a token, which cannot be aborted itself.
 */
export async function withTimeout<T>(
  outer: AbortSignal,
  run: (signal: AbortSignal) => Promise<T | null>,
): Promise<T | { error: string } | null> {
  if (outer.aborted) return null;

  const inner = new AbortController();
  let giveUp: (outcome: { error: string } | null) => void = () => {};
  const stopped = new Promise<{ error: string } | null>((resolve) => {
    giveUp = resolve;
  });

  // Settled before the abort, so the request's own ending cannot win.
  const leave = () => {
    giveUp(null);
    inner.abort();
  };
  const timer = setTimeout(() => {
    giveUp({ error: TOO_SLOW });
    inner.abort();
  }, REQUEST_LIMIT_MS);
  outer.addEventListener("abort", leave, { once: true });

  try {
    return await Promise.race([run(inner.signal), stopped]);
  } finally {
    clearTimeout(timer);
    outer.removeEventListener("abort", leave);
  }
}

// ------------------------------------------------------- summarizer status

/** What the summarizer can do right now. Returns null if aborted. */
export async function fetchSummarizerStatus(
  apiBase: string,
  bearer: () => Promise<string | null>,
  signal: AbortSignal,
): Promise<{ status: SummarizerStatus } | { error: string } | null> {
  const token = await bearer();
  if (signal.aborted) return null;
  if (!token) return { error: SIGN_IN_FAILED };

  let response: Response;
  try {
    response = await fetch(`${apiBase}/api/v1/summarizer/status`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      signal,
    });
  } catch (caught) {
    if (wasAborted(caught, signal)) return null;
    return { error: UNREACHABLE };
  }
  if (signal.aborted) return null;

  if (!response.ok) {
    const refused = await problemFrom(response);
    return signal.aborted ? null : { error: refused.message };
  }

  try {
    const status = (await response.json()) as SummarizerStatus;
    return signal.aborted ? null : { status };
  } catch {
    return signal.aborted ? null : { error: UNREADABLE };
  }
}
