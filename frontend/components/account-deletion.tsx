"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth, useUser } from "@clerk/nextjs";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { inputClass, labelClass } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";

export type StepState = "pending" | "done" | "failed";

export type DeletionStatus = {
  state: "pending" | "failed" | "complete";
  steps: {
    files: StepState;
    records: StepState;
    identity: StepState;
  };
};

const STEP_LABELS: ReadonlyArray<[keyof DeletionStatus["steps"], string]> = [
  ["files", "Files and exports"],
  ["records", "Profile and projects"],
  ["identity", "Sign-in account"],
];

const STATE_LABELS: Record<DeletionStatus["state"], string> = {
  pending: "Pending",
  failed: "Failed",
  complete: "Complete",
};

const STEP_LABEL: Record<StepState, string> = {
  pending: "Pending",
  done: "Done",
  failed: "Failed",
};

const STEP_TONE: Record<StepState, StatusTone> = {
  pending: "neutral",
  done: "success",
  failed: "danger",
};

const SIGN_OUT_DELAY_MS = 5000;

function activeProjectKey(userId: string): string {
  return `scholix:active-project:${userId}`;
}

function messageFor(statusCode: number, apiBase: string): string {
  if (statusCode === 401) {
    return "Your sign-in was not accepted. Please sign in again.";
  }
  if (statusCode === 503) {
    return "The sign-in service is unavailable. Please try again in a moment.";
  }
  return `Something went wrong (HTTP ${statusCode}). The server is at ${apiBase}.`;
}

function unreachable(apiBase: string): string {
  return `Could not reach the server at ${apiBase}. Is the backend running?`;
}

/** Ask Clerk for a token without ever exposing it. */
function useBearer() {
  const { getToken } = useAuth();
  return useCallback(async (): Promise<string | null> => {
    try {
      return await getToken();
    } catch {
      // Never surface or log the token or the underlying error.
      return null;
    }
  }, [getToken]);
}

/** Send DELETE /api/v1/me. Returns a status, or a message to show. */
async function requestDeletion(
  apiBase: string,
  bearer: string,
  signal: AbortSignal,
): Promise<{ status: DeletionStatus } | { error: string } | null> {
  let response: Response;
  try {
    response = await fetch(`${apiBase}/api/v1/me`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${bearer}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ confirm: "DELETE" }),
      signal,
    });
  } catch (caught) {
    if (signal.aborted || (caught as Error)?.name === "AbortError") return null;
    return { error: unreachable(apiBase) };
  }

  if (signal.aborted) return null;

  if (!response.ok) {
    return { error: messageFor(response.status, apiBase) };
  }

  try {
    return { status: (await response.json()) as DeletionStatus };
  } catch {
    if (signal.aborted) return null;
    return { error: "The server sent a response we could not read." };
  }
}

export function DeleteAccountForm({
  apiBase,
  onStatus,
}: {
  apiBase: string;
  onStatus: (status: DeletionStatus) => void;
}) {
  const { user } = useUser();
  const bearer = useBearer();

  const [confirmText, setConfirmText] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  const email = user?.primaryEmailAddress?.emailAddress ?? null;
  const canDelete = confirmText === "DELETE" && !working;

  async function submit() {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const signal = controller.signal;

    setError(null);
    setWorking(true);

    const token = await bearer();
    if (signal.aborted) return;

    if (!token) {
      setWorking(false);
      setError("Your sign-in was not accepted. Please sign in again.");
      return;
    }

    const outcome = await requestDeletion(apiBase, token, signal);
    if (signal.aborted || outcome === null) return;

    setWorking(false);
    if ("error" in outcome) {
      setError(outcome.error);
      return;
    }
    onStatus(outcome.status);
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canDelete) return;
        void submit();
      }}
    >
      {email !== null && <p>Signed in as {email}</p>}

      <p>
        This permanently removes your profile, your projects, any exports you
        have made, and your sign-in account. It cannot be undone, and you will
        not be able to sign in again.
      </p>

      <label className="flex max-w-xl flex-col gap-1.5">
        <span className={labelClass}>Type DELETE to confirm</span>
        <input
          type="text"
          value={confirmText}
          onChange={(event) => {
            setConfirmText(event.target.value);
            setError(null);
          }}
          className={inputClass}
        />
      </label>

      <div>
        <Button type="submit" variant="danger" disabled={!canDelete}>
          {working ? "Deleting…" : "Delete my account"}
        </Button>
      </div>

      {error !== null && <Notice tone="danger" message={error} />}
    </form>
  );
}

export function DeletionProgress({
  apiBase,
  userId,
  initialStatus,
}: {
  apiBase: string;
  userId: string;
  initialStatus: DeletionStatus | null;
}) {
  const { signOut } = useAuth();
  const bearer = useBearer();

  const [status, setStatus] = useState<DeletionStatus | null>(initialStatus);
  const [working, setWorking] = useState(initialStatus === null);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  // Load the status when the caller did not already have one.
  useEffect(() => {
    if (initialStatus !== null) return;

    const controller = new AbortController();
    abortRef.current = controller;
    const signal = controller.signal;

    async function load() {
      const token = await bearer();
      if (signal.aborted) return;

      if (!token) {
        setWorking(false);
        setError("Your sign-in was not accepted. Please sign in again.");
        return;
      }

      let response: Response;
      try {
        response = await fetch(`${apiBase}/api/v1/me/deletion`, {
          method: "GET",
          headers: { Authorization: `Bearer ${token}` },
          signal,
        });
      } catch (caught) {
        if (signal.aborted || (caught as Error)?.name === "AbortError") return;
        setWorking(false);
        setError(unreachable(apiBase));
        return;
      }

      if (signal.aborted) return;

      if (!response.ok) {
        setWorking(false);
        setError(messageFor(response.status, apiBase));
        return;
      }

      try {
        const loaded = (await response.json()) as DeletionStatus;
        if (signal.aborted) return;
        setStatus(loaded);
        setWorking(false);
      } catch {
        if (signal.aborted) return;
        setWorking(false);
        setError("The server sent a response we could not read.");
      }
    }

    void load();
    return () => controller.abort();
  }, [apiBase, bearer, initialStatus]);

  const complete = status?.state === "complete";

  // Once everything is gone, drop the remembered project and sign out.
  useEffect(() => {
    if (!complete) return;

    try {
      window.localStorage.removeItem(activeProjectKey(userId));
    } catch {
      // Nothing to clean up if storage is unavailable.
    }

    const timer = window.setTimeout(() => {
      void signOut();
    }, SIGN_OUT_DELAY_MS);

    return () => window.clearTimeout(timer);
  }, [complete, userId, signOut]);

  async function retry() {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const signal = controller.signal;

    setError(null);
    setWorking(true);

    const token = await bearer();
    if (signal.aborted) return;

    if (!token) {
      setWorking(false);
      setError("Your sign-in was not accepted. Please sign in again.");
      return;
    }

    const outcome = await requestDeletion(apiBase, token, signal);
    if (signal.aborted || outcome === null) return;

    setWorking(false);
    if ("error" in outcome) {
      setError(outcome.error);
      return;
    }
    setStatus(outcome.status);
  }

  return (
    <Card className="flex flex-col gap-4 p-5">
      <h3 className="font-semibold text-ink">Account deletion</h3>

      {status === null && working && <p>Checking your deletion…</p>}

      {status !== null && (
        <>
          <p>Status: {STATE_LABELS[status.state]}</p>

          <dl className="grid grid-cols-[minmax(0,14rem)_1fr] items-center gap-x-4 gap-y-2">
            {STEP_LABELS.map(([key, label]) => (
              <div key={key} className="contents">
                <dt>{label}</dt>
                <dd>
                  <StatusBadge tone={STEP_TONE[status.steps[key]]}>
                    {STEP_LABEL[status.steps[key]]}
                  </StatusBadge>
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}

      {complete && (
        <Notice tone="success" message="Your account was deleted." />
      )}

      {error !== null && <Notice tone="danger" message={error} />}

      <div className="flex flex-wrap items-center gap-3">
        {status !== null && !complete && (
          <Button
            type="button"
            variant="primary"
            onClick={() => void retry()}
            disabled={working}
          >
            {working ? "Retrying…" : "Retry"}
          </Button>
        )}

        <Button
          type="button"
          variant="secondary"
          onClick={() => void signOut()}
        >
          Sign out
        </Button>
      </div>
    </Card>
  );
}
