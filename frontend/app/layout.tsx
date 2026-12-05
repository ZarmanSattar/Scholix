import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { Geist, Geist_Mono } from "next/font/google";
import {
  ClerkProvider,
  Show,
  SignInButton,
  SignUpButton,
  UserButton,
} from "@clerk/nextjs";
import AfterHydration from "@/components/after-hydration";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Scholix",
  description: "AI research assistant",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      // Browser extensions add attributes to <html> before React hydrates.
      // This covers that element only, never the markup below it.
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col bg-white text-black">
        <ClerkProvider>
          <header className="flex items-center justify-between border-b border-black px-4 py-3">
            <div className="flex items-center gap-4">
              <span className="font-medium">Scholix</span>
              <Suspense>
                <Show when="signed-in">
                  <nav className="flex items-center gap-3">
                    <Link href="/" className="underline">
                      Dashboard
                    </Link>
                    <Link href="/search" className="underline">
                      Search
                    </Link>
                  </nav>
                </Show>
              </Suspense>
            </div>
            <Suspense>
              {/* These Clerk buttons render nothing on the server but read
                  clerk.loaded while rendering, so they can produce markup
                  the server never sent. Holding them back until hydration
                  keeps the first client render identical to the server's. */}
              <AfterHydration>
                <Show when="signed-out">
                  <div className="flex items-center gap-3">
                    <SignInButton />
                    <SignUpButton />
                  </div>
                </Show>
                <Show when="signed-in">
                  <UserButton />
                </Show>
              </AfterHydration>
            </Suspense>
          </header>
          <main className="flex-1">{children}</main>
        </ClerkProvider>
      </body>
    </html>
  );
}
