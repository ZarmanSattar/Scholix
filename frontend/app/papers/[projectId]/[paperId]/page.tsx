import type { Metadata } from "next";
import PaperPageView from "@/components/paper-view";

// Replaced by the paper's own title once it has loaded.
export const metadata: Metadata = { title: "Paper · Scholix" };

export default function PaperPage() {
  return <PaperPageView />;
}
