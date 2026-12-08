import type { Metadata } from "next";
import Link from "next/link";
import { buttonClasses } from "@/components/ui/button";
import { Page } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";

export const metadata: Metadata = { title: "Page not found · Scholix" };

export default function NotFound() {
  return (
    <Page>
      <PageHeader
        title="Page not found"
        description="There is nothing at this address."
      />
      <div>
        <Link href="/" className={buttonClasses("primary")}>
          Back to Library
        </Link>
      </div>
    </Page>
  );
}
