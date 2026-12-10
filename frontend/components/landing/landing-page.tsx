"use client";

import { useEffect } from "react";
import CallToAction from "./call-to-action";
import Faq from "./faq";
import Features from "./features";
import Footer from "./footer";
import Hero from "./hero";
import HowItWorks from "./how-it-works";
import { BackToTop, LandingHeader, ProgressBar } from "./landing-header";
import Privacy from "./privacy";
import SourcesStrip from "./sources-strip";
import SummaryDemo from "./summary-demo";

const TITLE = "Scholix · AI research assistant";

/** The page signed-out visitors see. */
export default function LandingPage() {
  // Next writes the route's own title into <head> after this effect has
  // run, so the title is put back whenever anything in <head> changes it.
  // `wanted` is the title the route itself asked for, which is put back
  // when the landing page goes away.
  useEffect(() => {
    const previous = document.title;
    let wanted: string | null = null;
    const hold = () => {
      if (document.title !== TITLE) {
        wanted = document.title;
        document.title = TITLE;
      }
    };
    hold();
    const observer = new MutationObserver(hold);
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      document.title = wanted ?? previous;
    };
  }, []);

  return (
    <div id="top" className="landing-root min-h-full flex-1 bg-white text-base leading-[1.6] text-body">
      <a
        href="#main"
        className="fixed top-3 left-3 z-50 -translate-y-24 rounded-lg bg-card px-4 py-2.5 font-medium text-primary focus-visible:translate-y-0"
      >
        Skip to main content
      </a>

      <ProgressBar />
      <LandingHeader />

      <main id="main">
        <Hero />
        <SourcesStrip />
        <Features />
        <HowItWorks />
        <SummaryDemo />
        <Privacy />
        <Faq />
        <CallToAction />
      </main>

      <Footer />
      <BackToTop />
    </div>
  );
}
