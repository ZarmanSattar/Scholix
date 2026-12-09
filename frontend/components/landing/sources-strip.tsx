import { useReducedMotion, useTick } from "./motion";
import { Reveal } from "./shared";

const NAMES = ["Semantic Scholar", "OpenAlex", "arXiv", "Crossref"];

/** The four source names, lit in turn with a sliding underline. */
export default function SourcesStrip() {
  const reduced = useReducedMotion();
  const lit = useTick(1600, NAMES.length, !reduced);

  return (
    <section aria-label="Sources" className="mx-auto max-w-[1200px] px-6 py-10">
      <Reveal className="flex flex-wrap items-center justify-center gap-x-12 gap-y-4">
        <span className="text-[13px] font-semibold tracking-[0.08em] text-muted uppercase">
          Searches across
        </span>
        {NAMES.map((name, i) => {
          const on = lit === i;
          return (
            <span key={name} className="relative inline-block pb-1.5">
              <span
                className={`text-[22px] font-bold tracking-[-0.01em] transition-colors duration-500 ${
                  on ? "text-primary" : "text-[#5B6B7D]"
                }`}
              >
                {name}
              </span>
              <span
                className={`absolute inset-x-0 bottom-0 h-0.5 origin-left rounded-sm bg-accent transition-transform duration-600 ease-[cubic-bezier(.2,.7,.2,1)] ${
                  on ? "scale-x-100" : "scale-x-0"
                }`}
              />
            </span>
          );
        })}
      </Reveal>
    </section>
  );
}
