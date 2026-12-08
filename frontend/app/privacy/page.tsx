import type { Metadata } from "next";
import PrivacyView from "@/components/privacy-view";

export const metadata: Metadata = { title: "Privacy · Scholix" };

export default function PrivacyPage() {
  return <PrivacyView />;
}
