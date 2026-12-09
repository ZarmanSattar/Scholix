import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "./motion";
import { H2, Reveal, SectionLabel } from "./shared";

type Level = "tldr" | "overview" | "structured";

const LEVELS: { id: Level; label: string }[] = [
  { id: "tldr", label: "TLDR" },
  { id: "overview", label: "Overview" },
  { id: "structured", label: "Structured" },
];

const FIELDS = [
  { name: "Problem", text: "Recurrent sequence models are slow to train because they work one token at a time." },
  { name: "Method", text: "An encoder–decoder built only from multi-head self-attention and feed-forward layers." },
  { name: "Results", text: "Better translation scores than earlier systems, with much less training time." },
  { name: "Limitations", text: "Tested mainly on translation; attention cost grows quickly with very long inputs." },
];

const PASSAGES = [
  {
    label: "Introduction · p.1",
    title: "Introduction · Page 1",
    text: "Recurrent models compute one position after another, which rules out parallel work inside a training example and becomes a bottleneck for long sequences.",
  },
  {
    label: "Model architecture · p.3",
    title: "Model architecture · Page 3",
    text: "Both the encoder and the decoder are stacks of self-attention and simple position-wise feed-forward layers, with no recurrence or convolution.",
  },
  {
    label: "Results · p.8",
    title: "Results · Page 8",
    text: "The large model sets a new best score on the English–German and English–French translation benchmarks at a small part of the training cost of earlier models.",
  },
];

const PASSAGE_ID = "landing-passage";

function SummaryText({ level }: { level: Level }) {
  if (level === "tldr") {
    return (
      <p className="landing-pop m-0 text-[19px] leading-[1.55] text-body">
        The Transformer replaces recurrence with attention alone, reaching better translation
        quality while training much faster.
      </p>
    );
  }
  if (level === "overview") {
    return (
      <p className="landing-pop m-0 text-base text-body">
        Sequence models of the time relied on recurrent or convolutional networks, which are slow
        to train because they process tokens one after another. The paper proposes the
        Transformer, built only from attention layers, so every position can look at every other
        position in parallel. On English–German and English–French translation it beats earlier
        systems while needing a fraction of the training time.
      </p>
    );
  }
  return (
    <div className="landing-pop grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-2.5">
      {FIELDS.map((field) => (
        <div key={field.name} className="rounded-xl border border-[#E8F1F8] bg-[#F6FAFD] px-3.5 py-3">
          <div className="text-[11px] font-bold tracking-[0.08em] text-primary uppercase">{field.name}</div>
          <div className="mt-1 text-sm text-body">{field.text}</div>
        </div>
      ))}
    </div>
  );
}

/** The example summary card: level switch, source passages, and a tilt. */
function SummaryCard() {
  const reduced = useReducedMotion();
  const [level, setLevel] = useState<Level>("tldr");
  const [chip, setChip] = useState(-1);
  const [tilt, setTilt] = useState({ x: 0, y: 0 });
  const frame = useRef(0);
  const pointer = useRef({ x: 0, y: 0 });
  const chips = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  function onMouseMove(event: React.MouseEvent<HTMLDivElement>) {
    if (reduced) return;
    const rect = event.currentTarget.getBoundingClientRect();
    pointer.current = {
      x: (event.clientX - rect.left) / rect.width - 0.5,
      y: (event.clientY - rect.top) / rect.height - 0.5,
    };
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      setTilt(pointer.current);
    });
  }

  function onMouseLeave() {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    setTilt({ x: 0, y: 0 });
  }

  function closePassage() {
    // The Close button disappears, so focus goes back to the chip.
    chips.current[chip]?.focus();
    setChip(-1);
  }

  const passage = chip >= 0 ? PASSAGES[chip] : null;

  return (
    <div
      onMouseMove={onMouseMove}
      onMouseLeave={onMouseLeave}
      className="rounded-[20px] border border-line bg-white p-[26px] transition-[transform,box-shadow] duration-250 ease-out"
      style={{
        boxShadow: `${(-tilt.x * 30).toFixed(1)}px ${(24 - tilt.y * 20).toFixed(1)}px 60px rgba(15,40,84,0.10)`,
        transform: `perspective(1200px) rotateX(${(-tilt.y * 6).toFixed(2)}deg) rotateY(${(tilt.x * 6).toFixed(2)}deg)`,
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div>
          <div className="text-[13px] text-muted">Example paper</div>
          <div className="text-lg font-bold text-ink">Attention Is All You Need</div>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-success-bg px-3 py-1 text-[13px] font-semibold text-success-text">
          <span className="size-[7px] rounded-full bg-success-dot" />
          Full text ready
        </span>
      </div>

      <div
        role="group"
        aria-label="Summary level"
        className="mt-[18px] inline-flex gap-1 rounded-xl bg-page p-1"
      >
        {LEVELS.map((item) => {
          const on = level === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={on}
              onClick={() => setLevel(item.id)}
              className={`min-h-11 cursor-pointer rounded-[9px] border-0 px-4 py-2 text-sm font-semibold transition-colors duration-200 ${
                on ? "bg-primary text-white" : "bg-transparent text-ink"
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      <div className="mt-[18px] min-h-[190px]">
        <SummaryText key={level} level={level} />
      </div>

      <div className="mt-4 text-[13px] font-semibold text-muted">Source passages</div>
      <div className="mt-2 flex flex-wrap gap-2">
        {PASSAGES.map((item, i) => {
          const on = chip === i;
          return (
            <button
              key={item.label}
              ref={(el) => {
                chips.current[i] = el;
              }}
              type="button"
              aria-expanded={on}
              aria-controls={on ? PASSAGE_ID : undefined}
              onClick={() => setChip(on ? -1 : i)}
              className={`inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] font-medium text-ink transition-colors duration-200 ${
                on ? "border-accent bg-tint" : "border-line-strong bg-white"
              }`}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
                <path d="M14 3v6h6" />
              </svg>
              {item.label}
            </button>
          );
        })}
      </div>

      {passage && (
        <div
          id={PASSAGE_ID}
          key={chip}
          className="landing-pop mt-3 rounded-xl border border-tint bg-[#F6FAFD] px-4 py-3.5"
        >
          <div className="flex items-center justify-between gap-2.5">
            <span className="text-sm font-semibold text-ink">{passage.title}</span>
            <button
              type="button"
              onClick={closePassage}
              className="min-h-11 cursor-pointer rounded-lg border border-line-strong bg-white px-3 py-1.5 text-[13px] font-semibold text-ink"
            >
              Close
            </button>
          </div>
          <p className="mt-2 text-sm text-body">{passage.text}</p>
        </div>
      )}

      <div className="mt-3.5 text-xs text-muted">
        Example text written for this page. Your summaries come from the papers you save.
      </div>
    </div>
  );
}

export default function SummaryDemo() {
  return (
    <section id="summaries" className="border-y border-[#EEF1F4] bg-[#F6FAFD]">
      <div className="mx-auto flex max-w-[1200px] flex-wrap items-center gap-14 px-6 py-[104px]">
        <Reveal className="min-w-0 flex-[1_1_360px]">
          <SectionLabel num="03">SUMMARIES YOU CAN CHECK</SectionLabel>
          <h2 className={`mt-3 ${H2}`}>
            Three levels of detail. Every claim has a <span className="landing-hl">page number.</span>
          </h2>
          <p className="mt-[18px] text-[17px] text-muted">
            Read a one-line TLDR, a short overview, or a structured breakdown. Each summary lists
            the passages it was written from, so checking it takes seconds.
          </p>
          <p className="mt-4 text-[15px] font-semibold text-primary">
            Try it: switch levels and open a passage.
          </p>
        </Reveal>
        <Reveal className="min-w-0 flex-[1_1_560px] [--landing-delay:0.1s]">
          <SummaryCard />
        </Reveal>
      </div>
    </section>
  );
}
