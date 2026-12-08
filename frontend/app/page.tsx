import type { Metadata } from "next";
import LibraryView from "@/components/library-view";

export const metadata: Metadata = { title: "Library · Scholix" };

export default function LibraryPage() {
  return <LibraryView />;
}
