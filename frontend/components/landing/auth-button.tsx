import { Suspense } from "react";
import { SignInButton, SignUpButton } from "@clerk/nextjs";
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
            <SignInButton mode="modal" appearance={HIDE_SWITCH_LINK}>
              {button}
            </SignInButton>
          ) : (
            <SignUpButton mode="modal" appearance={HIDE_SWITCH_LINK}>
              {button}
            </SignUpButton>
          )}
        </AfterHydration>
      </Suspense>
    </span>
  );
}
