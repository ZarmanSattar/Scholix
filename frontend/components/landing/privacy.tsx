import { DrawIcon, H2, Reveal, SectionLabel } from "./shared";

const POINTS = [
  {
    title: "You agree first",
    text: "Before your first search, Scholix shows which services will receive your words and waits for your yes.",
    icon: "M9 12l2 2 4-4M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z",
  },
  {
    title: "A model on your machine",
    text: "Summaries are written by a local model. A backup service is used only when the local one is unavailable.",
    icon: "M4 5h16v10H4zM8 19h8M12 15v4",
  },
  {
    title: "Export everything",
    text: "One ZIP with your profile, projects, papers, presets, summaries and uploaded PDFs.",
    icon: "M12 4v11M7 10l5 5 5-5M5 20h14",
  },
  {
    title: "Delete for good",
    text: "Deleting your account removes every project, paper, PDF and summary, and your sign-in.",
    icon: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13",
  },
];

export default function Privacy() {
  return (
    <section id="privacy" className="mx-auto max-w-[1200px] px-6 py-[104px]">
      <div className="flex flex-wrap gap-14">
        <Reveal className="min-w-0 flex-[1_1_320px]">
          <SectionLabel num="04">PRIVACY</SectionLabel>
          <h2 className={`mt-3 ${H2}`}>
            Your research <span className="landing-hl">stays yours.</span>
          </h2>
          <p className="mt-[18px] text-[17px] text-muted">
            Scholix asks before anything leaves your computer, and you can take everything with you
            or delete it at any time.
          </p>
        </Reveal>

        <div className="grid min-w-0 flex-[2_1_560px] grid-cols-[repeat(auto-fit,minmax(260px,1fr))] gap-4">
          {POINTS.map((point, i) => (
            <Reveal key={point.title} className={`h-full ${i % 2 ? "[--landing-delay:0.08s]" : ""}`}>
              <div className="landing-lift box-border flex h-full gap-4 rounded-2xl border border-line bg-white p-[22px]">
                <span className="landing-ico flex size-10 shrink-0 items-center justify-center rounded-[10px] bg-page">
                  <DrawIcon d={point.icon} />
                </span>
                <div>
                  <h3 className="m-0 font-display text-[17px] font-bold text-ink">{point.title}</h3>
                  <p className="mt-1.5 text-[15px] text-muted">{point.text}</p>
                </div>
              </div>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}
