import type { Metadata } from "next";
import PreferencesView from "@/components/preferences-view";

export const metadata: Metadata = { title: "Preferences · Scholix" };

export default function PreferencesPage() {
  return <PreferencesView />;
}
