"use client";

import { Suspense } from "react";
import { UserButton } from "@clerk/nextjs";
import AfterHydration from "@/components/after-hydration";
import { NAV_ITEMS } from "@/components/side-nav";

// The same addresses the sidebar uses, read from its list.
function hrefFor(label: string): string {
  const item = NAV_ITEMS.find((entry) => entry.label === label);
  if (item === undefined) throw new Error(`No "${label}" item in NAV_ITEMS`);
  return item.href;
}

const PREFERENCES_HREF = hrefFor("Preferences");
const PRIVACY_HREF = hrefFor("Privacy");

function MenuIcon({ children }: { children: React.ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

/**
 * The account menu, the same in the app header and on the landing page.
 *
 * Clerk's UserButton renders nothing on the server but reads clerk.loaded
 * while rendering, so it is held back with AfterHydration. A 32px circle
 * holds its place until then, so nothing moves when it appears.
 */
export default function AccountMenu() {
  return (
    <span className="inline-grid size-8 shrink-0 place-items-center">
      <span
        aria-hidden="true"
        className="col-start-1 row-start-1 size-8 rounded-full bg-page"
      />
      <span className="col-start-1 row-start-1 flex">
        <Suspense>
          <AfterHydration>
            <UserButton>
              <UserButton.MenuItems>
                <UserButton.Link
                  label="Preferences"
                  href={PREFERENCES_HREF}
                  labelIcon={
                    <MenuIcon>
                      <path d="M4 7h8M18 7h2M4 17h2M12 17h8" />
                      <circle cx="15" cy="7" r="3" />
                      <circle cx="9" cy="17" r="3" />
                    </MenuIcon>
                  }
                />
                <UserButton.Link
                  label="Privacy"
                  href={PRIVACY_HREF}
                  labelIcon={
                    <MenuIcon>
                      <path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z" />
                    </MenuIcon>
                  }
                />
                <UserButton.Link
                  label="About Scholix"
                  href="/welcome"
                  labelIcon={
                    <MenuIcon>
                      <circle cx="12" cy="12" r="10" />
                      <path d="M12 16v-4" />
                      <path d="M12 8h.01" />
                    </MenuIcon>
                  }
                />
                <UserButton.Action label="manageAccount" />
                <UserButton.Action label="signOut" />
              </UserButton.MenuItems>
            </UserButton>
          </AfterHydration>
        </Suspense>
      </span>
    </span>
  );
}
