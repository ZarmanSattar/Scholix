import { useReveal } from "@/lib/use-reveal";

/**
 * Fades and lifts its children in the first time they scroll into view.
 * A delay is given as a class setting --landing-delay, for example
 * "[--landing-delay:0.08s]".
 */
export function Reveal({
  className = "",
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  const { ref, shown } = useReveal<HTMLDivElement>();
  return (
    <div ref={ref} className={`landing-rv ${shown ? "landing-in" : ""} ${className}`}>
      {children}
    </div>
  );
}

/** A 20px outline icon whose stroke draws itself when revealed. */
export function DrawIcon({ d }: { d: string }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="text-primary"
    >
      <path className="landing-draw" pathLength={1} d={d} />
    </svg>
  );
}

export function SearchIcon({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
      className="shrink-0 text-muted"
    >
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-4-4" />
    </svg>
  );
}

/** The mono "01 / FEATURES" label above a section heading. */
export function SectionLabel({
  num,
  children,
  className = "",
}: {
  num: string;
  children: string;
  className?: string;
}) {
  return (
    <p
      className={`m-0 font-mono text-[13px] font-medium tracking-[0.04em] text-primary ${className}`}
    >
      <span className="text-[#8A97A6]">{num} /</span> {children}
    </p>
  );
}

export const H2 =
  "font-display text-[clamp(34px,5vw,48px)] leading-[1.06] font-bold tracking-[-0.035em] text-ink";

export type Tone = "ok" | "busy" | "info" | "neutral";

export const TONE: Record<Tone, { pill: string; dot: string }> = {
  ok: { pill: "bg-success-bg text-success-text", dot: "bg-success-dot" },
  busy: { pill: "bg-warning-bg text-warning-text", dot: "bg-warning-dot" },
  info: { pill: "bg-page text-primary", dot: "bg-accent" },
  neutral: { pill: "bg-neutral-bg text-neutral-text", dot: "bg-neutral-dot" },
};

/** A small status badge, as in the app's search and library pages. */
export function badgeClasses(tone: Tone): string {
  return `shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold ${TONE[tone].pill}`;
}

/** The square "S" mark, in the size given. */
export function LogoMark({ className }: { className: string }) {
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center bg-accent font-display font-extrabold text-ink ${className}`}
    >
      S
    </span>
  );
}

export const BTN_PRIMARY =
  "landing-btn landing-btn-primary landing-shine inline-flex cursor-pointer items-center justify-center bg-primary font-semibold text-white";
export const BTN_GHOST =
  "landing-btn landing-btn-ghost inline-flex cursor-pointer items-center justify-center border border-[#D5DBE1] bg-white font-semibold text-ink";
