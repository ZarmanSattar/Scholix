import { useReducedMotion, useTick } from "./motion";
import { DrawIcon, H2, Reveal, SectionLabel, TONE, badgeClasses, type Tone } from "./shared";

/*
 * The bento grid: three columns with mixed spans, one column below 900px.
 * Each card has a small live demo; all of them stand still for visitors
 * who ask for reduced motion.
 */

function BentoCard({
  cell,
  icon,
  title,
  text,
  children,
}: {
  cell: string;
  icon: string;
  title: string;
  text: string;
  children: React.ReactNode;
}) {
  return (
    <Reveal className={cell}>
      <div className="landing-lift box-border h-full overflow-hidden rounded-[22px] border border-line bg-white p-7">
        <span className="landing-ico flex size-10 items-center justify-center rounded-[11px] border border-[#DCEEF8] bg-page">
          <DrawIcon d={icon} />
        </span>
        <h3 className="mt-[18px] font-display text-[21px] font-bold tracking-[-0.02em] text-ink">
          {title}
        </h3>
        <p className="mt-1.5 max-w-[460px] text-[15px] text-muted">{text}</p>
        {children}
      </div>
    </Reveal>
  );
}

const SOURCE_BARS: { name: string; state: string; tone: Tone; delay: string }[] = [
  { name: "Semantic Scholar", state: "Busy", tone: "busy", delay: "[--landing-delay:0.9s]" },
  { name: "OpenAlex", state: "20 results", tone: "ok", delay: "[--landing-delay:0s]" },
  { name: "arXiv", state: "20 results", tone: "ok", delay: "[--landing-delay:0.3s]" },
  { name: "Crossref", state: "20 results", tone: "ok", delay: "[--landing-delay:0.6s]" },
];

function SourceBars() {
  return (
    <div className="mt-[22px] rounded-[14px] border border-[#E8EEF3] bg-[#F9FCFE] p-4">
      {SOURCE_BARS.map((source) => (
        <div
          key={source.name}
          className="grid grid-cols-[130px_minmax(0,1fr)_92px] items-center gap-3 py-1.5 text-sm"
        >
          <span className="font-semibold text-ink">{source.name}</span>
          <span className="h-1.5 overflow-hidden rounded-md bg-[#E8EEF3]">
            <span
              className={`landing-fill ${source.delay} block h-1.5 rounded-md ${
                source.tone === "busy" ? "bg-warning-dot" : "bg-accent"
              }`}
            />
          </span>
          <span className={`${badgeClasses(source.tone)} text-center`}>{source.state}</span>
        </div>
      ))}
    </div>
  );
}

const TLDR_WORDS =
  "Attention alone, with no recurrence, gives better translation quality and much faster training.".split(
    " ",
  );

/** Types the TLDR word by word, shows its source chips, then starts over. */
function TypingSummary() {
  const reduced = useReducedMotion();
  const tick = useTick(150, 30, !reduced);
  const shown = reduced ? TLDR_WORDS.length + 1 : tick;
  const done = shown >= TLDR_WORDS.length + 1;

  return (
    <div className="mt-[22px] box-border flex min-h-[460px] flex-col rounded-[14px] border border-[#E8EEF3] bg-[#F9FCFE] p-[18px]">
      <div className="inline-flex gap-1 rounded-[10px] bg-page p-1">
        <span className="rounded-lg bg-primary px-[11px] py-[5px] text-xs font-semibold text-white">
          TLDR
        </span>
        <span className="px-[11px] py-[5px] text-xs font-semibold text-ink">Overview</span>
      </div>
      <p className="mt-[18px] min-h-[150px] text-xl leading-normal font-medium tracking-[-0.01em] text-ink">
        {TLDR_WORDS.slice(0, Math.min(shown, TLDR_WORDS.length)).join(" ")}
        <span className="landing-caret" />
      </p>
      {done && (
        <div className="landing-pop mt-2.5 flex flex-wrap gap-2">
          <span className="rounded-full border border-accent bg-tint px-[11px] py-[5px] text-xs text-ink">
            Model architecture · p.3
          </span>
          <span className="rounded-full border border-line-strong bg-white px-[11px] py-[5px] text-xs text-ink">
            Results · p.8
          </span>
        </div>
      )}
    </div>
  );
}

const FILTERS = ["2019–2024", "Open access", "Computer science", "50+ citations", "Preprint", "English"];

const PROJECTS = [
  { name: "Thesis review", count: "12 papers" },
  { name: "Literature survey", count: "8 papers" },
  { name: "Course project", count: "5 papers" },
];

export default function Features() {
  const reduced = useReducedMotion();
  // 12 is a multiple of the 6 filters, 3 projects and 2 badge states.
  const cycle = useTick(1600, 12, !reduced);
  const stale = cycle % 2 === 0;

  return (
    <section id="features" className="border-y border-[#EEF1F4] bg-[#F6FAFD]">
      <div className="mx-auto max-w-[1200px] px-6 py-28">
        <Reveal className="max-w-[720px]">
          <SectionLabel num="01">FEATURES</SectionLabel>
          <h2 className={`mt-3 ${H2}`}>
            Everything a literature search needs, in{" "}
            <span className="landing-hl">one calm place.</span>
          </h2>
        </Reveal>

        <div className="mt-[52px] grid grid-cols-1 gap-5 min-[900px]:grid-cols-3">
          <BentoCard
            cell="min-[900px]:col-span-2"
            icon="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4"
            title="Four sources, one search"
            text="Semantic Scholar, OpenAlex, arXiv and Crossref are searched together. Duplicates are merged and each source shows how it answered."
          >
            <SourceBars />
          </BentoCard>

          <BentoCard
            cell="min-[900px]:row-span-2 [--landing-delay:0.08s]"
            icon="M4 5h16M4 10h16M4 15h10M17 15l2 2 3-4"
            title="Summaries with sources"
            text="TLDR, overview or structured. Each one lists the passages it was written from."
          >
            <TypingSummary />
          </BentoCard>

          <BentoCard
            cell=""
            icon="M4 6h16M7 12h10M10 18h4"
            title="Filters and presets"
            text="Year, type, field, language, citations or venue. Save the ones you use most."
          >
            <div className="mt-5 flex flex-wrap gap-2">
              {FILTERS.map((label, i) => {
                const on = cycle % 6 === i || (cycle + 2) % 6 === i;
                return (
                  <span
                    key={label}
                    className={`rounded-full border px-3 py-1.5 text-[13px] font-medium transition-colors duration-400 ${
                      on
                        ? "border-primary bg-primary text-white"
                        : "border-[#D5DBE1] bg-white text-neutral-text"
                    }`}
                  >
                    {label}
                  </span>
                );
              })}
            </div>
          </BentoCard>

          <BentoCard
            cell="[--landing-delay:0.08s]"
            icon="M3 7a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"
            title="Projects"
            text="One project per piece of research. Rename or delete as your work changes."
          >
            <div className="mt-5 flex flex-col gap-2">
              {PROJECTS.map((project, i) => {
                const on = cycle % 3 === i;
                return (
                  <div
                    key={project.name}
                    className={`flex items-center justify-between gap-2.5 rounded-[10px] px-3 py-2.5 text-sm transition-[background-color,color,translate] duration-400 ${
                      on ? "translate-x-1.5 bg-sidebar text-white" : "translate-x-0 bg-[#F3F6F9] text-ink"
                    }`}
                  >
                    <span className="font-semibold">{project.name}</span>
                    <span className="text-xs opacity-80">{project.count}</span>
                  </div>
                );
              })}
            </div>
          </BentoCard>

          <BentoCard
            cell=""
            icon="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M8 13h8M8 17h5"
            title="Reads the full PDF"
            text="Sections and page numbers, not just the abstract."
          >
            <div className="mt-5 flex items-center gap-3.5">
              <div className="relative box-border flex h-[120px] w-[92px] shrink-0 flex-col gap-1.5 overflow-hidden rounded-lg border border-[#D5DBE1] bg-white px-2.5 py-3">
                <span className="h-1.5 w-[70%] rounded-[3px] bg-ink" />
                <span className="h-1 rounded-[3px] bg-line" />
                <span className="h-1 rounded-[3px] bg-line" />
                <span className="h-1 w-[80%] rounded-[3px] bg-line" />
                <span className="mt-1 h-[5px] w-1/2 rounded-[3px] bg-accent" />
                <span className="h-1 rounded-[3px] bg-line" />
                <span className="h-1 w-[65%] rounded-[3px] bg-line" />
                <span className="landing-scan absolute inset-x-0 top-[46%] h-0.5 bg-accent shadow-[0_0_12px_3px_rgba(73,136,196,0.45)]" />
              </div>
              <div className="flex flex-col gap-1.5 font-mono text-xs text-muted">
                <span>Abstract · p.1</span>
                <span>Method · p.3</span>
                <span className="text-primary">Results · p.8</span>
                <span>Conclusion · p.10</span>
              </div>
            </div>
          </BentoCard>

          <BentoCard
            cell="min-[900px]:col-span-2 [--landing-delay:0.08s]"
            icon="M12 7v5l3 2M21 12a9 9 0 1 1-9-9"
            title="Knows when a summary is out of date"
            text="If the PDF, the model or the summary instructions change, Scholix marks the summary so you can write it again."
          >
            <div className="mt-5 flex flex-wrap items-center gap-3 rounded-[14px] border border-[#E8EEF3] bg-[#F9FCFE] px-4 py-3.5">
              <span className="text-sm font-semibold text-ink">TLDR · Attention Is All You Need</span>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-[11px] py-1 text-xs font-semibold transition-colors duration-400 ${
                  TONE[stale ? "busy" : "ok"].pill
                }`}
              >
                <span className={`size-[7px] rounded-full ${TONE[stale ? "busy" : "ok"].dot}`} />
                {stale ? "Out of date · instructions updated" : "Up to date"}
              </span>
              <span className="ml-auto rounded-lg border border-line-strong bg-white px-3 py-1.5 text-[13px] font-semibold text-ink">
                Write again
              </span>
            </div>
          </BentoCard>
        </div>
      </div>
    </section>
  );
}
