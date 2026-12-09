import { Suspense } from "react";
import { UserButton } from "@clerk/nextjs";
import { auth } from "@clerk/nextjs/server";
import AccountGate from "@/components/account-gate";
import AfterHydration from "@/components/after-hydration";
import ProjectSwitcher from "@/components/project-switcher";
import LandingPage from "@/components/landing/landing-page";
import ProjectsProvider from "@/components/projects-provider";
import SessionSwitch from "@/components/session-switch";
import SideNav from "@/components/side-nav";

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

function LogoMark() {
  return (
    <span
      aria-hidden="true"
      className="flex size-[34px] shrink-0 items-center justify-center rounded-lg bg-accent text-lg font-bold text-ink"
    >
      S
    </span>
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

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 bg-sidebar px-4 py-2 md:sticky md:top-0 md:h-dvh md:w-60 md:shrink-0 md:flex-col md:flex-nowrap md:items-stretch md:justify-start md:gap-6 md:overflow-y-auto md:px-3 md:py-4">
        <div className="flex items-center gap-3 md:px-2">
          <LogoMark />
          <span className="text-xl font-semibold text-white">Scholix</span>
        </div>
        <SideNav />
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        <ProjectsProvider>
          <header className="sticky top-0 z-30 flex h-16 shrink-0 items-center justify-between gap-4 border-b border-line bg-card px-4 md:px-6">
            <ProjectSwitcher />
            <Suspense>
              <AfterHydration>
                <UserButton />
              </AfterHydration>
            </Suspense>
          </header>

          <main id="main" className="flex-1 min-w-0">
            <AccountGate>{children}</AccountGate>
          </main>
        </ProjectsProvider>
      </div>
    </div>
  );
}
