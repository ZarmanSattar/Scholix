import { LogoMark } from "./shared";

export default function Footer() {
  return (
    <footer className="border-t border-[#EEF1F4]">
      <div className="mx-auto flex max-w-[1200px] flex-wrap justify-between gap-3 px-6 py-7 text-sm text-muted">
        <span className="flex items-center gap-2">
          <LogoMark className="size-[22px] rounded-md text-xs" />
          Scholix · Final Year Project, COMSATS University Islamabad
        </span>
        <span>
          Data from Semantic Scholar, OpenAlex, arXiv and Crossref. Thank you to arXiv for use of
          its open access interoperability.
        </span>
      </div>
    </footer>
  );
}
