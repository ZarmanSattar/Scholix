import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "./motion";
import { H2, Reveal, SearchIcon, SectionLabel, badgeClasses, type Tone } from "./shared";

const STEPS = [
  {
    title: "Search",
    text: "Type your question once. Scholix asks four sources at the same time and shows how each one answered.",
  },
  {
    title: "Save",
    text: "Keep the papers that matter in a project. Filter by year, type or citations, and save your filters.",
  },
  {
    title: "Attach the PDF",
    text: "Upload the paper. Scholix reads its sections and pages so every summary can point back to them.",
  },
  {
    title: "Summarise",
    text: "Choose TLDR, overview or structured, then open each source passage to check it yourself.",
  },
];

const ROW =
  "landing-pop flex items-center justify-between gap-2.5 rounded-xl border border-line px-3.5 py-3 text-sm";
const DELAYS = ["[--landing-delay:0s]", "[--landing-delay:0.08s]", "[--landing-delay:0.16s]", "[--landing-delay:0.24s]"];

const SOURCE_ROWS: [string, string, Tone][] = [
  ["OpenAlex", "20 results", "ok"],
  ["arXiv", "20 results", "ok"],
  ["Crossref", "20 results", "ok"],
  ["Semantic Scholar", "Busy", "busy"],
];

const LIBRARY: [string, string, Tone][] = [
  ["Attention Is All You Need", "Full text ready", "ok"],
  ["The Graph Neural Network Model", "Reading now", "info"],
  ["Transformers are Graph Neural Networks", "Metadata only", "neutral"],
];

function StepMock({ step }: { step: number }) {
  if (step === 0) {
    return (
      <div className="landing-pop">
        <div className="flex items-center gap-2.5 rounded-[10px] border border-line-strong px-3 py-2.5 text-[15px]">
          <SearchIcon />
          retrieval augmented generation
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2.5">
          {SOURCE_ROWS.map(([name, state, tone], i) => (
            <div key={name} className={`${ROW} ${DELAYS[i]}`}>
              <span className="font-semibold text-ink">{name}</span>
              <span className={badgeClasses(tone)}>{state}</span>
            </div>
          ))}
        </div>
        <div className="mt-4 text-sm text-muted">
          Duplicates are merged, so each paper shows once with every source that found it.
        </div>
      </div>
    );
  }

  if (step === 1) {
    return (
      <div className="landing-pop flex flex-col gap-2.5">
        <div className="text-[13px] text-muted">
          Project <b className="text-ink">Thesis review</b> · 3 papers
        </div>
        {LIBRARY.map(([title, state, tone], i) => (
          <div key={title} className={`${ROW} ${DELAYS[i]}`}>
            <span className="min-w-0 text-[15px] font-semibold text-ink">{title}</span>
            <span className={badgeClasses(tone)}>{state}</span>
          </div>
        ))}
      </div>
    );
  }

  if (step === 2) {
    return (
      <div className="landing-pop">
        <div className="rounded-xl border-2 border-dashed border-tint bg-[#F6FAFD] p-[22px] text-center">
          <svg
            width="28"
            height="28"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className="inline-block text-primary"
          >
            <path d="M12 16V4M7 9l5-5 5 5M5 20h14" />
          </svg>
          <div className="mt-1.5 font-semibold text-ink">attention-is-all-you-need.pdf</div>
          <div className="text-[13px] text-muted">15 pages · PDF only, up to 50 MB</div>
        </div>
        <div className="mt-4 flex justify-between text-sm">
          <span className="font-semibold text-ink">Reading sections and pages</span>
          <span className="text-muted">Abstract → Conclusion</span>
        </div>
        <div className="mt-2 h-2 overflow-hidden rounded-lg bg-[#EEF1F4]">
          <div className="landing-fill h-2 rounded-lg bg-accent" />
        </div>
      </div>
    );
  }

  return (
    <div className="landing-pop">
      <div className="inline-flex gap-1 rounded-[10px] bg-page p-1">
        <span className="rounded-lg bg-primary px-3 py-1.5 text-[13px] font-semibold text-white">TLDR</span>
        <span className="px-3 py-1.5 text-[13px] font-semibold text-ink">Overview</span>
        <span className="px-3 py-1.5 text-[13px] font-semibold text-ink">Structured</span>
      </div>
      <p className="mt-3.5 text-base text-body">
        Attention alone, with no recurrence, gives better translation quality and much faster
        training.
      </p>
      <div className="mt-3.5 flex flex-wrap gap-2">
        <span className="rounded-full border border-accent bg-tint px-[11px] py-[5px] text-xs text-ink">
          Model architecture · p.3
        </span>
        <span className="rounded-full border border-line-strong px-[11px] py-[5px] text-xs text-ink">
          Results · p.8
        </span>
      </div>
    </div>
  );
}

/**
 * Four steps on the left and a sticky dark panel on the right. The active
 * step follows whichever one crosses the middle of the window, and
 * clicking a step selects it.
 */
export default function HowItWorks() {
  const reduced = useReducedMotion();
  const [step, setStep] = useState(0);
  const items = useRef<(HTMLLIElement | null)[]>([]);

  useEffect(() => {
    if (reduced) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setStep(items.current.indexOf(entry.target as HTMLLIElement));
          }
        }
      },
      { rootMargin: "-45% 0px -45% 0px" },
    );
    for (const item of items.current) if (item) observer.observe(item);
    return () => observer.disconnect();
  }, [reduced]);

  return (
    <section id="how" className="mx-auto max-w-[1200px] px-6 pt-[104px] pb-16">
      <Reveal className="max-w-[680px]">
        <SectionLabel num="02">HOW IT WORKS</SectionLabel>
        <h2 className={`mt-3 ${H2}`}>
          From a question to a reading list in <span className="landing-hl">four steps.</span>
        </h2>
        <p className="mt-3.5 text-[17px] text-muted">Scroll to walk through it, or pick a step.</p>
      </Reveal>

      <div className="mt-10 flex flex-wrap items-start gap-12">
        <ol className="m-0 min-w-0 flex-[1_1_380px] list-none p-0">
          {STEPS.map((item, i) => {
            const on = step === i;
            return (
              <li
                key={item.title}
                ref={(el) => {
                  items.current[i] = el;
                }}
                className="relative flex min-h-[260px] items-center border-l-2 border-line"
              >
                <span
                  className={`absolute inset-y-0 -left-0.5 w-0.5 origin-top bg-primary transition-transform duration-500 ease-[cubic-bezier(.2,.7,.2,1)] ${
                    on ? "scale-y-100" : "scale-y-0"
                  }`}
                />
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => setStep(i)}
                  className={`cursor-pointer border-0 bg-transparent py-2 pr-0 pl-7 text-left transition-[opacity,translate] duration-400 ${
                    on ? "translate-x-1.5 opacity-100" : "translate-x-0 opacity-45"
                  }`}
                >
                  <span
                    className={`inline-flex size-[38px] items-center justify-center rounded-[10px] text-sm font-bold transition-colors duration-300 ${
                      on ? "landing-live bg-primary text-white" : "bg-[#EEF1F4] text-muted"
                    }`}
                  >
                    0{i + 1}
                  </span>
                  <span className="mt-3.5 block text-2xl font-bold tracking-[-0.015em] text-ink">
                    {item.title}
                  </span>
                  <span className="mt-2 block text-base leading-[1.6] text-muted">{item.text}</span>
                </button>
              </li>
            );
          })}
        </ol>

        <div className="sticky top-[110px] min-w-0 flex-[1_1_480px]">
          <div className="landing-ddots box-border min-h-[380px] rounded-[22px] bg-sidebar p-7">
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-semibold tracking-[0.08em] text-tint uppercase">
                Step {step + 1} of 4
              </span>
              <span className="font-semibold text-white">{STEPS[step].title}</span>
            </div>
            <div className="mt-[22px] box-border min-h-[270px] rounded-[14px] bg-white p-5">
              <StepMock key={step} step={step} />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
