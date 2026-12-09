import { useScroll } from "@/lib/use-scroll";
import { useReducedMotion, useTick } from "./motion";
import { SearchIcon, TONE, type Tone } from "./shared";

/*
 * The decorative app preview under the hero. Its wrapper is aria-hidden in
 * hero.tsx. A query types itself in, the sources answer, two results
 * appear and the first one is saved, then the loop starts over.
 */

const QUERY = "graph neural networks";
const TYPED = QUERY.length;
// Ticks of 105ms: typing, then sources, results and the save, then a rest.
const LOOP = TYPED + 56;

const NAV = ["Library", "Search", "Preferences", "Privacy"];

const SOURCES: { label: string; tone: Tone; delay: string }[] = [
  { label: "OpenAlex · 20", tone: "ok", delay: "[--landing-delay:0s]" },
  { label: "arXiv · 20", tone: "ok", delay: "[--landing-delay:0.1s]" },
  { label: "Crossref · 20", tone: "ok", delay: "[--landing-delay:0.2s]" },
  { label: "Semantic Scholar · retrying", tone: "busy", delay: "[--landing-delay:0.3s]" },
];

const RESULTS = [
  {
    title: "The Graph Neural Network Model",
    meta: "Scarselli, Gori, Tsoi and 2 more · 2008 · IEEE Transactions on Neural Networks",
    type: "Journal article",
    tag: "13,052 citations",
    delay: "[--landing-delay:0s]",
  },
  {
    title: "Transformers are Graph Neural Networks",
    meta: "Chaitanya K. Joshi · 2025 · arXiv",
    type: "Preprint",
    tag: "Open access",
    delay: "[--landing-delay:0.15s]",
  },
];

/*
 * Positions are relative to the preview's own 1040px box, and the cards
 * share its tilt, so they stay in the same place on the preview at every
 * window width. Each one sits where the preview has no text and drifts up
 * at its own speed, no further than `max` pixels:
 * - "4 sources searched" sits above the top-right corner and can drift
 *   freely, because only empty page lies above it.
 * - "Saved to Thesis review" sits in the right of the top bar, above the
 *   Search button, and drifts up past the avatar into the same empty page.
 * - The two left cards sit in the sidebar below its last label (which ends
 *   216px down) and stop before reaching it.
 */
const FLOATS = [
  { label: "4 sources searched", dot: "bg-accent", pos: "-right-6 -top-12", speed: 0.1, max: Infinity, delay: "[--landing-delay:0s]" },
  { label: "Saved to Thesis review", dot: "bg-success-dot", pos: "-right-6 top-[58px]", speed: 0.22, max: Infinity, delay: "[--landing-delay:1.2s]" },
  { label: "TLDR · cites p.8", dot: "bg-primary", pos: "-left-6 top-[300px]", speed: 0.32, max: 64, delay: "[--landing-delay:2.1s]" },
  { label: "Full text ready · 15 pages", dot: "bg-success-dot", pos: "-left-6 top-[392px]", speed: 0.16, max: 90, delay: "[--landing-delay:0.6s]" },
];

/** The preview's tilt: tilted back at the top, flat after 520px of scroll. */
function tiltTransform(y: number, reduced: boolean): string {
  if (reduced) return "none";
  const p = Math.min(1, y / 520);
  return `rotateX(${((1 - p) * 16).toFixed(2)}deg) scale(${(0.93 + 0.07 * p).toFixed(4)})`;
}

/** Four status cards that bob and drift up at their own scroll speeds. */
export function FloatingCards() {
  const { y } = useScroll();
  const reduced = useReducedMotion();
  const scrolled = reduced ? 0 : Math.min(y, 1200);

  return (
    <div
      className="pointer-events-none absolute inset-0 z-[3] hidden origin-top transition-transform duration-150 ease-linear min-[1100px]:block"
      style={{ transform: tiltTransform(y, reduced) }}
    >
      <div className="relative mx-auto h-full max-w-[1040px]">
        {FLOATS.map((card) => (
          <div
            key={card.label}
            className={`absolute transition-transform duration-150 ease-linear ${card.pos}`}
            style={{
              transform: `translateY(${(-Math.min(scrolled * card.speed, card.max)).toFixed(1)}px)`,
            }}
          >
            <div
              className={`landing-bob ${card.delay} inline-flex items-center gap-2 rounded-xl border border-line bg-white px-3.5 py-2.5 text-[13px] font-semibold whitespace-nowrap text-ink shadow-[0_12px_30px_rgba(15,40,84,0.12)]`}
            >
              <span className={`size-2 rounded-full ${card.dot}`} />
              {card.label}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Tilts the preview back and flattens and scales it in over the first
 * 520px of scroll. The preview is passed as children so that it does not
 * re-render on every scroll frame.
 */
export function HeroTilt({ children }: { children: React.ReactNode }) {
  const { y } = useScroll();
  const reduced = useReducedMotion();
  return (
    <div
      className="origin-top transition-transform duration-150 ease-linear"
      style={{ transform: tiltTransform(y, reduced) }}
    >
      {children}
    </div>
  );
}

export function HeroMock() {
  const reduced = useReducedMotion();
  const tick = useTick(105, LOOP, !reduced);
  // Still visitors see the finished state.
  const t = reduced ? TYPED + 22 : tick;
  const phase = t >= TYPED + 22 ? 3 : t >= TYPED + 12 ? 2 : t >= TYPED + 4 ? 1 : 0;

  return (
    <div className="landing-up [--landing-delay:0.35s] mx-auto max-w-[1040px] overflow-hidden rounded-t-[18px] border border-b-0 border-[#D5DBE1] bg-white text-left shadow-[0_-2px_60px_rgba(15,40,84,0.12)]">
      <div className="flex min-h-[440px]">
        <div className="hidden flex-[0_0_190px] flex-col gap-1 bg-sidebar px-3 py-[18px] sm:flex">
          <div className="flex items-center gap-2 px-2 pb-3.5">
            <span className="flex size-6 items-center justify-center rounded-md bg-accent text-[13px] font-extrabold text-ink">
              S
            </span>
            <span className="font-bold text-white">Scholix</span>
          </div>
          {NAV.map((item) => (
            <span
              key={item}
              className={`rounded-lg px-2.5 py-2 text-sm ${
                item === "Search" ? "bg-primary font-semibold text-white" : "text-tint"
              }`}
            >
              {item}
            </span>
          ))}
        </div>

        <div className="min-w-0 flex-1 bg-[#F6FAFD]">
          <div className="flex h-[52px] items-center justify-between border-b border-line bg-white px-[18px]">
            <span className="rounded-lg border border-line px-2.5 py-[5px] text-[13px] text-muted">
              Project <b className="text-ink">Thesis review</b>
            </span>
            <span className="size-[26px] rounded-full bg-tint" />
          </div>

          <div className="px-6 py-5">
            <div className="text-xl font-bold text-ink">Search</div>
            <div className="mt-3 flex gap-2.5">
              <div className="flex flex-1 items-center gap-2.5 rounded-[10px] border border-line-strong bg-white px-3 py-[9px]">
                <SearchIcon />
                <span className="text-sm text-body">
                  {QUERY.slice(0, Math.min(t, TYPED))}
                  <span className="landing-caret" />
                </span>
              </div>
              <span
                className={`rounded-[10px] px-4 py-[9px] text-sm font-semibold text-white transition-colors duration-300 ${
                  phase >= 1 ? "bg-primary" : "bg-[#8FA6C4]"
                }`}
              >
                Search
              </span>
            </div>

            <div className="mt-3.5 flex min-h-7 flex-wrap gap-2">
              {phase >= 1 &&
                SOURCES.map((source) => (
                  <span
                    key={source.label}
                    className={`landing-pop ${source.delay} inline-flex items-center gap-1.5 rounded-full px-[11px] py-1 text-xs font-semibold ${TONE[source.tone].pill}`}
                  >
                    <span className={`size-1.5 rounded-full ${TONE[source.tone].dot}`} />
                    {source.label}
                  </span>
                ))}
            </div>

            <div className="mt-3.5 flex flex-col gap-2.5">
              {phase >= 2 &&
                RESULTS.map((result, i) => {
                  const saved = i === 0 && phase >= 3;
                  return (
                    <div
                      key={result.title}
                      className={`landing-pop ${result.delay} rounded-xl border bg-white px-3.5 py-3 transition-colors duration-300 ${
                        saved ? "border-accent" : "border-line"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-[15px] font-semibold text-ink">{result.title}</div>
                          <div className="mt-0.5 text-xs text-muted">{result.meta}</div>
                        </div>
                        {saved ? (
                          <span className="landing-pop inline-flex shrink-0 items-center gap-1.5 rounded-full bg-success-bg px-[11px] py-[5px] text-xs font-semibold text-success-text">
                            <span className="size-1.5 rounded-full bg-success-dot" />
                            Saved
                          </span>
                        ) : (
                          <span className="shrink-0 rounded-lg bg-primary px-[13px] py-[5px] text-xs font-semibold text-white">
                            Save
                          </span>
                        )}
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {[result.type, result.tag].map((tag) => (
                          <span
                            key={tag}
                            className="rounded-full border border-line px-[9px] py-px text-[11px] text-neutral-text"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
