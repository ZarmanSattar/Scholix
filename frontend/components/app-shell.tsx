import { Suspense } from "react";
import { UserButton } from "@clerk/nextjs";
import { auth } from "@clerk/nextjs/server";
import AccountGate from "@/components/account-gate";
import AfterHydration from "@/components/after-hydration";
import ProjectSwitcher from "@/components/project-switcher";
import LandingPage from "@/components/landing/landing-page";
import ProjectsProvider from "@/components/projects-provider";
import SessionSwitch from "@/components/session-switch";
import SideNav, { TabBar } from "@/components/side-nav";
import ThemeToggle from "@/components/theme-toggle";

/*
 * Clerk's UserButton renders nothing on the server but reads
 * clerk.loaded while rendering, so it can produce markup the server
 * never sent. Holding it back with AfterHydration until hydration keeps
 * the first client render identical to the server's.
 */

export default function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <Suspense>
      <Session>{children}</Session>
    </Suspense>
  );
}

async function Session({ children }: { children: React.ReactNode }) {
  const { userId } = await auth();
  return (
    <SessionSwitch
      startSignedIn={userId !== null}
      signedIn={<SignedIn>{children}</SignedIn>}
      signedOut={<LandingPage />}
    />
  );
}

const LEFT_PAGE =
  "M7.2 8.8C10.6 9.5 12.9 10.2 15.2 11.2V22H7.2A1.6 1.6 0 0 1 5.6 20.4V10.4A1.6 1.6 0 0 1 7.2 8.8Z";
const RIGHT_PAGE =
  "M24.8 8.8C21.4 9.5 19.1 10.2 16.8 11.2V22H24.8A1.6 1.6 0 0 0 26.4 20.4V10.4A1.6 1.6 0 0 0 24.8 8.8Z";

/**
 * The open-book mark. Its colours are the brand's own and stay the same in
 * dark mode. On the navy sidebar the blue square would barely show, so it is
 * dropped there and the book is drawn larger, with its lines cut out in navy.
 */
function LogoMark({ onDark = false }: { onDark?: boolean }) {
  const lines = (
    <g fill={onDark ? "#0F2854" : "#1C4D8D"}>
      <rect x="7.4" y="13" width="6" height="1.7" rx="0.85" />
      <rect x="7.4" y="16" width="6" height="1.7" rx="0.85" />
      <rect x="7.4" y="19" width="3.8" height="1.7" rx="0.85" />
      <rect x="18.6" y="15.8" width="6" height="2.1" rx="1.05" />
    </g>
  );
  return (
    <svg
      viewBox="0 0 32 32"
      aria-hidden="true"
      focusable="false"
      className="size-[34px] shrink-0"
    >
      {onDark ? (
        <g transform="translate(16,16) scale(1.45) translate(-16,-15.4)">
          <path d={LEFT_PAGE} fill="#FFFFFF" />
          <path d={RIGHT_PAGE} fill="#DCE7F2" />
          {lines}
        </g>
      ) : (
        <>
          <rect width="32" height="32" rx="7.5" fill="#1C4D8D" />
          <path d={LEFT_PAGE} fill="#FFFFFF" />
          <path d={RIGHT_PAGE} fill="#EFF5FB" />
          {lines}
        </>
      )}
    </svg>
  );
}

function SignedIn({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-1 flex-col md:flex-row">
      <a
        href="#main"
        className="fixed top-3 left-3 z-50 -translate-y-24 rounded-lg bg-card px-4 py-2.5 font-medium text-primary focus-visible:translate-y-0"
      >
        Skip to main content
      </a>

      {/* The sidebar, from md up. Below md the logo moves into the top bar
          and the links into the tab bar at the bottom. */}
      <div className="hidden bg-sidebar md:sticky md:flex md:top-0 md:h-dvh md:w-60 md:shrink-0 md:flex-col md:flex-nowrap md:items-stretch md:justify-start md:gap-6 md:overflow-y-auto md:px-3 md:py-4">
        <div className="flex items-center gap-3 md:px-2">
          <LogoMark onDark />
          <span className="text-xl font-semibold text-white">Scholix</span>
        </div>
        <SideNav />
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        <ProjectsProvider>
          {/* One 56px row on a phone: logo, project, account. */}
          <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-line bg-card px-4 md:h-16 md:gap-4 md:px-6">
            <span className="md:hidden">
              <LogoMark />
            </span>
            {/* Below md the project list opens from the left edge of this
                bar rather than from the switcher, so it fits on a narrow
                screen. */}
            <div className="flex min-w-0 flex-1 max-md:[&>div]:static">
              <ProjectSwitcher />
            </div>
            {/* Next to the account button on a phone only; from md up the
                toggle sits in the sidebar. */}
            <span className="flex md:hidden">
              <ThemeToggle variant="bar" />
            </span>
            <Suspense>
              <AfterHydration>
                <UserButton />
              </AfterHydration>
            </Suspense>
          </header>

          {/* Room at the bottom on a phone, so the tab bar never covers
              the end of the page. */}
          <main
            id="main"
            className="min-w-0 flex-1 pb-[calc(4rem+env(safe-area-inset-bottom))] md:pb-0"
          >
            <AccountGate>{children}</AccountGate>
          </main>
        </ProjectsProvider>
      </div>

      <TabBar />
    </div>
  );
}
