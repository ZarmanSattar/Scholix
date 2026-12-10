import { useAuth } from "@clerk/nextjs";
import AccountMenu from "@/components/account-menu";
import { useScroll } from "@/lib/use-scroll";
import AuthButton from "./auth-button";
import { useReducedMotion } from "./motion";
import { BTN_GHOST, BTN_PRIMARY, LogoMark } from "./shared";

const SECTIONS = [
  { href: "#features", label: "Features" },
  { href: "#how", label: "How it works" },
  { href: "#summaries", label: "Summaries" },
  { href: "#privacy", label: "Privacy" },
];

/** The reading-progress bar along the top of the window. */
export function ProgressBar() {
  const { progress } = useScroll();
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-x-0 top-0 z-40 h-[3px]">
      <div
        className="h-[3px] origin-left bg-accent"
        style={{ transform: `scaleX(${progress.toFixed(4)})` }}
      />
    </div>
  );
}

/**
 * The floating pill header. It turns more solid once the page scrolls,
 * slides away on the way down and comes back on any scroll up. It also
 * comes back whenever something inside it has keyboard focus.
 */
export function LandingHeader() {
  const { y, hidden } = useScroll();
  const reduced = useReducedMotion();
  const scrolled = y > 8;
  const tucked = hidden && !reduced;
  const { isLoaded, isSignedIn } = useAuth();
  const signedIn = isLoaded && isSignedIn === true;

  return (
    <header
      className={`fixed inset-x-0 top-0 z-30 px-4 pt-3.5 transition-transform max-sm:px-3 max-sm:pt-1.5 duration-400 ease-[cubic-bezier(.2,.7,.2,1)] focus-within:translate-y-0 ${
        tucked ? "-translate-y-[130%]" : "translate-y-0"
      }`}
    >
      <nav
        aria-label="Main"
        className={`mx-auto flex max-w-[1120px] flex-wrap items-center justify-between gap-2.5 rounded-[22px] border py-2 pr-2 pl-[18px] backdrop-blur-[14px] backdrop-saturate-[1.4] transition-[background-color,box-shadow,border-color] duration-300 max-sm:flex-nowrap max-sm:gap-2 max-sm:py-1.5 max-sm:pr-1.5 max-sm:pl-3 ${
          scrolled
            ? "border-[rgba(213,219,225,0.9)] bg-white/82 shadow-[0_12px_32px_rgba(15,40,84,0.10)]"
            : "border-[rgba(213,219,225,0.5)] bg-white/55 shadow-[0_4px_16px_rgba(15,40,84,0.04)]"
        }`}
      >
        <a href="#top" className="flex h-11 items-center gap-2.5 no-underline">
          <LogoMark className="size-8 rounded-[9px] text-[17px]" />
          <span className="font-display text-[19px] font-extrabold tracking-[-0.02em] text-ink">
            Scholix
          </span>
        </a>

        {/* Below 640px only the logo and the two buttons fit in one row. */}
        <div className="flex flex-wrap items-center gap-0.5 max-sm:hidden">
          {SECTIONS.map((section) => (
            <a
              key={section.href}
              href={section.href}
              className="flex h-11 items-center px-3.5 text-[15px] font-medium text-muted no-underline transition-colors duration-200 hover:text-ink"
            >
              {section.label}
            </a>
          ))}
        </div>

        <div className="flex items-center gap-2 max-sm:shrink-0">
          <AuthButton
            action="sign-in"
            className={`${BTN_GHOST} h-11 rounded-full px-4 text-[15px] max-sm:px-3 max-sm:text-sm`}
          >
            Sign in
          </AuthButton>
          <AuthButton
            action="sign-up"
            className={`${BTN_PRIMARY} h-11 rounded-full px-[18px] text-[15px] max-sm:px-3.5 max-sm:text-sm`}
          >
            Get started
          </AuthButton>
          {/* For a signed-in visitor on /welcome, after "Open Library". */}
          {signedIn && <AccountMenu />}
        </div>
      </nav>
    </header>
  );
}

/** Appears after 900px of scroll. Hidden from tabbing until it shows. */
export function BackToTop() {
  const { y } = useScroll();
  const show = y > 900;
  return (
    <a
      href="#top"
      aria-label="Back to top"
      className={`fixed right-6 bottom-6 z-30 flex size-12 items-center justify-center rounded-[14px] bg-primary shadow-[0_10px_24px_rgba(15,40,84,0.2)] transition-[opacity,translate,visibility] duration-300 hover:bg-primary-hover ${
        show ? "visible translate-y-0 opacity-100" : "invisible translate-y-4 opacity-0"
      }`}
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 19V5M5 12l7-7 7 7" />
      </svg>
    </a>
  );
}
