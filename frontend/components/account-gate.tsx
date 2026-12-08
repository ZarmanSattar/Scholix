"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useAuth } from "@clerk/nextjs";
import {
  DeletionProgress,
  type DeletionStatus,
} from "@/components/account-deletion";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { fetchMe } from "@/lib/account";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8000";

/** How long Clerk may take to load before the reader is offered a reload. */
const SLOW_SIGN_IN_MS = 15_000;

type Verdict =
  | { kind: "open" }
  // A null status means the deletion screen still has to fetch it.
  | { kind: "deleting"; status: DeletionStatus | null };

// The verdict carries the user it belongs to, so one user's deletion (or
// all-clear) is never applied to another.
type Entry = { userId: string; verdict: Verdict };

type AccountGateValue = {
  /** Switch the whole app to the deletion screen. */
  markDeleting: (status: DeletionStatus | null) => void;
};

const AccountGateContext = createContext<AccountGateValue | null>(null);

export function useAccountGate(): AccountGateValue {
  const value = useContext(AccountGateContext);
  if (value === null) {
    throw new Error("useAccountGate must be used inside AccountGate.");
  }
  return value;
}

export default function AccountGate({
  children,
}: {
  children: React.ReactNode;
}) {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const [entry, setEntry] = useState<Entry | null>(null);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (isLoaded) return;
    const timer = window.setTimeout(() => setSlow(true), SLOW_SIGN_IN_MS);
    return () => window.clearTimeout(timer);
  }, [isLoaded]);

  useEffect(() => {
    if (!isLoaded || !isSignedIn || !userId) return;

    const controller = new AbortController();

    async function check(currentUserId: string) {
      const result = await fetchMe(API, getToken, controller.signal);
      if (result === null || controller.signal.aborted) return;

      const verdict: Verdict =
        result.kind === "deleting"
          ? { kind: "deleting", status: null }
          : // Pages show their own errors, so an error never blocks them.
            { kind: "open" };

      setEntry((current) =>
        // A deletion already on screen is never undone or restarted.
        current?.userId === currentUserId && current.verdict.kind === "deleting"
          ? current
          : { userId: currentUserId, verdict },
      );
    }

    void check(userId);
    return () => controller.abort();
  }, [isLoaded, isSignedIn, userId, getToken]);

  const markDeleting = useCallback(
    (status: DeletionStatus | null) => {
      setEntry((current) =>
        // Ignore a late call from a page that belonged to another user,
        // and keep a deletion that is already on screen.
        current === null ||
        current.userId !== userId ||
        current.verdict.kind === "deleting"
          ? current
          : { userId: current.userId, verdict: { kind: "deleting", status } },
      );
    },
    [userId],
  );

  const value = useMemo(() => ({ markDeleting }), [markDeleting]);

  // With nobody signed in there is nothing to check, and the pages show
  // their own signed-out message.
  const signedOut = isLoaded && (!isSignedIn || !userId);
  const verdict =
    entry !== null && entry.userId === userId ? entry.verdict : null;

  if (!signedOut && verdict === null) {
    return (
      <Page>
        <p role="status" className="text-muted">
          Loading…
        </p>
        {!isLoaded && slow && (
          <Notice
            tone="warning"
            message="Sign-in is taking longer than usual."
            action={
              <Button
                variant="secondary"
                onClick={() => window.location.reload()}
              >
                Reload page
              </Button>
            }
          />
        )}
      </Page>
    );
  }

  if (userId && verdict?.kind === "deleting") {
    return (
      <Page>
        <PageHeader title="Deleting your account" />
        <DeletionProgress
          key={userId}
          apiBase={API}
          userId={userId}
          initialStatus={verdict.status}
        />
      </Page>
    );
  }

  return (
    <AccountGateContext.Provider value={value}>
      {children}
    </AccountGateContext.Provider>
  );
}
