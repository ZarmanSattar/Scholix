import AuthButton, { SignedOutOnly } from "./auth-button";
import { Reveal } from "./shared";

export default function CallToAction() {
  return (
    <section id="start" className="px-6 pb-24">
      <Reveal className="mx-auto max-w-[1200px]">
        <div className="landing-ddots landing-drift rounded-[28px] bg-sidebar px-8 py-20 text-center">
          <h2 className="mx-auto max-w-[720px] font-display text-[clamp(34px,5vw,48px)] leading-[1.08] font-bold tracking-[-0.03em] text-white">
            Start your first project <span className="landing-hl landing-dk">today.</span>
          </h2>
          <p className="mx-auto mt-4 max-w-[520px] text-lg text-tint">
            <SignedOutOnly>Sign in with GitHub or Google. </SignedOutOnly>Your first search takes less than a minute.
          </p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <AuthButton
              action="sign-up"
              className="landing-btn landing-shine inline-flex h-[54px] cursor-pointer items-center justify-center rounded-xl bg-white px-6 text-base font-bold text-ink"
            >
              Create your account
            </AuthButton>
            <AuthButton
              action="sign-in"
              className="landing-btn inline-flex h-[54px] cursor-pointer items-center justify-center rounded-xl border border-[rgba(189,232,245,0.5)] bg-transparent px-6 text-base font-semibold text-white"
            >
              Sign in
            </AuthButton>
          </div>
        </div>
      </Reveal>
    </section>
  );
}
