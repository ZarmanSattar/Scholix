import AuthButton, { SignedOutOnly } from "./auth-button";
import { FloatingCards, HeroMock, HeroTilt } from "./hero-preview";
import { BTN_GHOST, BTN_PRIMARY } from "./shared";

const WORDS = [
  { text: "Find", delay: "[--landing-delay:0.08s]", accent: false },
  { text: "the", delay: "[--landing-delay:0.15s]", accent: false },
  { text: "right", delay: "[--landing-delay:0.22s]", accent: false },
  { text: "papers.", delay: "[--landing-delay:0.29s]", accent: false },
  { text: "Understand", delay: "[--landing-delay:0.36s]", accent: true },
  { text: "them", delay: "[--landing-delay:0.43s]", accent: true },
  { text: "faster.", delay: "[--landing-delay:0.5s]", accent: true },
];

export default function Hero() {
  return (
    <section className="landing-herobg border-b border-[#EEF1F4]">
      <div className="relative z-[1] mx-auto max-w-[1200px] px-6 pt-[168px] text-center">
        <p className="landing-up m-0 inline-flex items-center gap-2 rounded-full border border-[#D5DBE1] bg-white/80 px-3.5 py-1.5 font-mono text-[13px] font-medium text-ink">
          <span aria-hidden="true" className="landing-live size-2 rounded-full bg-accent" />
          AI research assistant
        </p>

        <h1 className="mx-auto mt-[26px] max-w-[980px] font-display text-[clamp(44px,7.5vw,78px)] leading-[1.02] font-extrabold tracking-[-0.045em] text-ink">
          {WORDS.map((word, i) => (
            <span key={word.text}>
              {i > 0 && " "}
              <span className={`landing-word ${word.delay} ${word.accent ? "text-primary" : ""}`}>
                {word.text}
              </span>
            </span>
          ))}
        </h1>

        <p className="landing-up [--landing-delay:0.16s] mx-auto mt-6 max-w-[640px] text-[19px] text-muted">
          Scholix searches Semantic Scholar, OpenAlex, arXiv and Crossref at once, keeps papers
          in projects, and writes summaries that cite the exact page they came from.
        </p>

        <div className="landing-up [--landing-delay:0.24s] mt-[34px] flex flex-wrap justify-center gap-3">
          <AuthButton action="sign-up" className={`${BTN_PRIMARY} h-[54px] rounded-xl px-6 text-base`}>
            Create your account
          </AuthButton>
          <a href="#how" className={`${BTN_GHOST} h-[54px] rounded-xl px-6 text-base no-underline`}>
            See how it works
          </a>
        </div>

        <p className="landing-up [--landing-delay:0.3s] mt-[18px] text-sm text-muted">
          <SignedOutOnly>Sign in with GitHub or Google · </SignedOutOnly>Your search leaves your computer only after you agree
        </p>

        <div aria-hidden="true" className="relative mt-16 perspective-[1600px]">
          <FloatingCards />
          <HeroTilt>
            <HeroMock />
          </HeroTilt>
        </div>
      </div>
    </section>
  );
}
