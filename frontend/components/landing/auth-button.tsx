"use client";

import { Suspense } from "react";
import Link from "next/link";
import { SignInButton, SignUpButton, useAuth } from "@clerk/nextjs";
import AfterHydration from "@/components/after-hydration";
import { HIDE_SWITCH_LINK } from "./clerk-appearance";

/*
 * A button that opens Clerk's sign-in or sign-up modal.
 *
 * Clerk's buttons render nothing on the server but read clerk.loaded while
 * rendering, so they are held back with AfterHydration until the client
 * has hydrated. Until then an invisible copy with the same classes and
 * label holds the slot at exactly the button's size, and the real button
 * is laid over it in the same grid cell, so nothing moves when it appears.
 *
 * Someone already signed in (seen on /welcome) gets no sign-in button at
 * all, and an "Open Library" link in place of the sign-up button, styled
 * with the same classes.
 */
export default function AuthButton({
  action,
  className,
  children,
}: {
  action: "sign-in" | "sign-up";
  className: string;
  children: string;
}) {
  const { isLoaded, isSignedIn } = useAuth();

  if (isLoaded && isSignedIn === true) {
    if (action === "sign-in") return null;
    return (
      <Link href="/" className={className}>
        Open Library
      </Link>
    );
  }

  const button = (
    <button type="button" className={`${className} col-start-1 row-start-1`}>
      {children}
    </button>
  );

  return (
    <span className="inline-grid shrink-0">
      <span
        aria-hidden="true"
        className={`${className} invisible col-start-1 row-start-1`}
      >
        {children}
      </span>
      <Suspense>
        <AfterHydration>
          {action === "sign-in" ? (
            <SignInButton
              mode="modal"
              appearance={HIDE_SWITCH_LINK}
              forceRedirectUrl="/"
            >
              {button}
            </SignInButton>
          ) : (
            <SignUpButton
              mode="modal"
              appearance={HIDE_SWITCH_LINK}
              forceRedirectUrl="/"
            >
              {button}
            </SignUpButton>
          )}
        </AfterHydration>
      </Suspense>
    </span>
  );
}

/** Shows its children only to visitors who are not signed in. */
export function SignedOutOnly({ children }: { children: React.ReactNode }) {
  const { isLoaded, isSignedIn } = useAuth();
  if (isLoaded && isSignedIn === true) return null;
  return <>{children}</>;
}
