import { useState } from "react";
import { useReveal } from "@/lib/use-reveal";
import { SectionLabel } from "./shared";

const QUESTIONS = [
  {
    q: "Which sources does Scholix search?",
    a: "Semantic Scholar, OpenAlex, arXiv and Crossref. You can switch any of them off in Preferences, and each search shows how every source answered.",
  },
  {
    q: "Does my search leave my computer?",
    a: "Only after you agree. Before your first search, Scholix lists the services that will receive your words and waits for your yes.",
  },
  {
    q: "Which model writes the summaries?",
    a: "A language model running on your own machine. If it is unavailable, a backup service can be used instead, and the summary says which one wrote it.",
  },
  {
    q: "Can I take my data with me?",
    a: "Yes. The Privacy page gives you one ZIP with everything Scholix stores about you, including your PDFs and summaries.",
  },
];

/** An accordion with one answer open at a time; the first starts open. */
export default function Faq() {
  const [open, setOpen] = useState(0);
  const { ref, shown } = useReveal<HTMLHeadingElement>();

  return (
    <section aria-labelledby="faq-title" className="border-t border-[#EEF1F4]">
      <div className="mx-auto max-w-[820px] px-6 py-24">
        <SectionLabel num="05" className="mb-3 text-center">
          FAQ
        </SectionLabel>
        <h2
          id="faq-title"
          ref={ref}
          className={`landing-rv ${shown ? "landing-in" : ""} m-0 text-center font-display text-[clamp(32px,4.5vw,40px)] leading-[1.1] font-bold tracking-[-0.025em] text-ink`}
        >
          Questions, <span className="landing-hl">answered</span>
        </h2>

        <div className="mt-10 border-t border-line">
          {QUESTIONS.map((item, i) => {
            const isOpen = open === i;
            const answerId = `landing-faq-${i}`;
            return (
              <div key={item.q} className="border-b border-line">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-controls={isOpen ? answerId : undefined}
                  onClick={() => setOpen(isOpen ? -1 : i)}
                  className="flex min-h-16 w-full cursor-pointer items-center justify-between gap-4 border-0 bg-transparent px-1 py-[18px] text-left text-lg font-semibold text-ink"
                >
                  {item.q}
                  <svg
                    width="20"
                    height="20"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    aria-hidden="true"
                    className={`shrink-0 text-primary transition-transform duration-300 ${isOpen ? "rotate-45" : "rotate-0"}`}
                  >
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </button>
                {isOpen && (
                  <p id={answerId} className="landing-pop m-0 pr-10 pb-[22px] pl-1 text-base text-muted">
                    {item.a}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
