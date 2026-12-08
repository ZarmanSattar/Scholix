"use client";

/**
 * Attaching a PDF to one saved paper, and watching it being read.
 *
 * The file is sent as it is; the server decides whether it is a PDF it
 * can work with and says why in its own words when it is not. While the
 * reading job is queued or running it is asked about every two seconds,
 * and not once it has stopped.
 */

import { useCallback, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { hintClass, labelClass } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import {
  CANCELLED,
  FAILED,
  isActive,
  jobWords,
  problemFrom,
  UNREACHABLE,
  UNREADABLE,
  useBearer,
  useJobWatch,
  wasAborted,
  type Job,
  type Problem,
  type UploadAccepted,
} from "@/lib/paper-api";

/** The limits the server enforces, said plainly before anyone waits. */
const LIMITS = "PDF only, up to 50 MB and up to 100 pages.";

const NOT_A_PDF = "Choose a PDF file. Its name must end in .pdf.";

const ALREADY_READ =
  "That is the same PDF this paper already has, so there was nothing to " +
  "read again.";

/** The short codes a refused upload can carry, in words. */
const REASON_WORDS = new Map<string, string>([
  ["not_a_pdf", "not a PDF"],
  ["too_large", "larger than the size limit"],
  ["too_many_pages", "more pages than the limit"],
  ["encrypted", "password protected"],
  ["no_text", "no text to extract"],
  ["unreadable", "could not be read"],
]);

function reasonLine(reason: string | null): string | null {
  if (reason === null) return null;
  return `Reason: ${REASON_WORDS.get(reason) ?? reason}`;
}

export default function PaperUpload({
  apiBase,
  projectId,
  paperId,
  hasPdf,
  pages,
  latestJobState,
  onChanged,
}: {
  apiBase: string;
  projectId: string;
  paperId: string;
  hasPdf: boolean;
  pages: number | null;
  latestJobState: string | null;
  onChanged: () => void;
}) {
  const bearer = useBearer();

  const [chosen, setChosen] = useState<File | null>(null);
  const [chooseProblem, setChooseProblem] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [acting, setActing] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [accepted, setAccepted] = useState<UploadAccepted | null>(null);

  const [jobId, setJobId] = useState<string | null>(null);
  // Changed to start the watch again on the same job after a retry or a
  // cancel, so the new state is read at once rather than up to two
  // seconds later.
  const [attempt, setAttempt] = useState(0);

  const fileInput = useRef<HTMLInputElement | null>(null);
  const uploadAbort = useRef<AbortController | null>(null);

  const settled = useCallback(
    (job: Job) => {
      // Whatever the outcome, the paper's status, page count and whether
      // it has a PDF may all have changed.
      if (job.kind === "parse") onChanged();
    },
    [onChanged],
  );

  const watch = useJobWatch({
    apiBase,
    jobId,
    restartKey: attempt,
    bearer,
    onSettled: settled,
  });

  const job = watch.job;
  const busy = uploading || acting;
  const working = job !== null && isActive(job.state);

  function choose(file: File | null) {
    setProblem(null);
    setNote(null);
    setChooseProblem(null);

    if (file === null) {
      setChosen(null);
      return;
    }
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      setChosen(null);
      setChooseProblem(NOT_A_PDF);
      return;
    }
    setChosen(file);
  }

  async function upload() {
    if (chosen === null) {
      setChooseProblem(NOT_A_PDF);
      return;
    }

    uploadAbort.current?.abort();
    const controller = new AbortController();
    uploadAbort.current = controller;
    const signal = controller.signal;

    setUploading(true);
    setProblem(null);
    setNote(null);

    const token = await bearer();
    if (signal.aborted) return;
    if (!token) {
      setUploading(false);
      setProblem({
        message: "Your sign-in was not accepted. Please sign in again.",
        reason: null,
      });
      return;
    }

    const body = new FormData();
    body.append("file", chosen);

    let response: Response;
    try {
      response = await fetch(
        `${apiBase}/api/v1/projects/${projectId}/papers/${paperId}/pdf`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
          body,
          signal,
        },
      );
    } catch (caught) {
      if (wasAborted(caught, signal)) return;
      setUploading(false);
      setProblem({ message: UNREACHABLE, reason: null });
      return;
    }
    if (signal.aborted) return;

    if (!response.ok) {
      const refused = await problemFrom(response);
      if (signal.aborted) return;
      setUploading(false);
      setProblem(refused);
      return;
    }

    let reply: UploadAccepted;
    try {
      reply = (await response.json()) as UploadAccepted;
    } catch {
      if (signal.aborted) return;
      setUploading(false);
      setProblem({ message: UNREADABLE, reason: null });
      return;
    }
    if (signal.aborted) return;

    setUploading(false);
    setAccepted(reply);
    setChosen(null);
    if (fileInput.current !== null) fileInput.current.value = "";

    if (response.status === 200) {
      // The very same file, already read: no new work was queued.
      setNote(ALREADY_READ);
      setJobId(null);
      onChanged();
      return;
    }

    if (reply.job_id === null) {
      setNote("The PDF was accepted. No reading was needed.");
      setJobId(null);
      onChanged();
      return;
    }

    setJobId(reply.job_id);
    setAttempt((count) => count + 1);
  }

  async function act(what: "cancel" | "retry") {
    if (jobId === null) return;

    setActing(true);
    setProblem(null);
    setNote(null);

    const token = await bearer();
    if (!token) {
      setActing(false);
      setProblem({
        message: "Your sign-in was not accepted. Please sign in again.",
        reason: null,
      });
      return;
    }

    let response: Response;
    try {
      response = await fetch(`${apiBase}/api/v1/jobs/${jobId}/${what}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      setActing(false);
      setProblem({ message: UNREACHABLE, reason: null });
      return;
    }

    setActing(false);

    if (!response.ok) {
      setProblem(await problemFrom(response));
      // Whatever the job is doing now, reading it again will say so.
      setAttempt((count) => count + 1);
      return;
    }

    setAttempt((count) => count + 1);
  }

  const shownPages = pages ?? accepted?.pages ?? null;
  const reason = problem === null ? null : reasonLine(problem.reason);

  // A job left queued or running by an earlier visit: its id is not part
  // of the paper list, so it cannot be followed here.
  const earlier =
    job === null && jobId === null && isActive(latestJobState);

  return (
    <div className="flex flex-col gap-4">
      <h5 className="font-semibold text-ink">PDF</h5>

      <p className="text-sm">
        {hasPdf
          ? shownPages === null
            ? "A PDF is attached."
            : `A PDF is attached · ${shownPages} ${
                shownPages === 1 ? "page" : "pages"
              }`
          : "No PDF attached yet."}
      </p>

      <p className={hintClass}>{LIMITS}</p>

      <label className="flex flex-col gap-1.5">
        <span className={labelClass}>Choose a PDF to attach</span>
        <input
          ref={fileInput}
          type="file"
          accept="application/pdf,.pdf"
          disabled={busy || working}
          onChange={(event) => choose(event.target.files?.[0] ?? null)}
          className="w-full text-sm text-muted file:mr-3 file:cursor-pointer file:rounded-lg file:border file:border-solid file:border-line-strong file:bg-white file:px-4 file:py-2 file:font-medium file:text-ink hover:file:bg-page disabled:opacity-50"
        />
      </label>

      {chooseProblem !== null && (
        <Notice tone="danger" message={chooseProblem} />
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="primary"
          onClick={() => void upload()}
          disabled={busy || working || chosen === null}
          aria-label={hasPdf ? "Replace the attached PDF" : "Attach a PDF"}
        >
          {uploading ? "Sending…" : hasPdf ? "Replace PDF" : "Attach PDF"}
        </Button>
        {chosen !== null && (
          <span className="min-w-0 text-sm break-words">{chosen.name}</span>
        )}
      </div>

      {note !== null && <Notice tone="info" message={note} />}

      {earlier && (
        <Notice
          tone="info"
          message={
            <p className="text-sm">
              Work on this paper is already running. It was started earlier, so
              it cannot be followed from here.
            </p>
          }
          action={
            <Button type="button" variant="secondary" onClick={onChanged}>
              Check again
            </Button>
          }
        />
      )}

      {job !== null && (
        <div className="flex flex-col gap-3 rounded-lg border border-line bg-page p-4">
          <p className="text-sm" aria-live="polite">
            {jobWords("parse", job.state)}
          </p>

          {job.state === FAILED && job.error_message !== null && (
            <Notice tone="danger" message={job.error_message} />
          )}

          <div className="flex flex-wrap items-center gap-3">
            {isActive(job.state) && (
              <Button
                type="button"
                variant="danger"
                onClick={() => void act("cancel")}
                disabled={busy}
                aria-label="Cancel reading this PDF"
              >
                Cancel
              </Button>
            )}

            {(job.state === FAILED || job.state === CANCELLED) && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => void act("retry")}
                disabled={busy}
                aria-label="Read this PDF again"
              >
                Retry
              </Button>
            )}
          </div>
        </div>
      )}

      {watch.error !== null && <Notice tone="danger" message={watch.error} />}

      {problem !== null && (
        <Notice
          tone="danger"
          message={
            <>
              <p className="text-sm">{problem.message}</p>
              {reason !== null && <p className="text-sm">{reason}</p>}
            </>
          }
        />
      )}
    </div>
  );
}
