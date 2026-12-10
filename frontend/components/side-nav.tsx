"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import ThemeToggle from "@/components/theme-toggle";

type NavItem = {
  href: string;
  label: string;
  group: "main" | "account";
  icon: React.ReactNode;
};

function Icon({ children }: { children: React.ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      {children}
    </svg>
  );
}

/** The whole menu. A new module is one new entry here. */
export const NAV_ITEMS: ReadonlyArray<NavItem> = [
  {
    href: "/",
    label: "Library",
    group: "main",
    icon: (
      <Icon>
        <path d="M3 4h5v16H3zM8 4h5v16H8zM3 8h10M14.6 5.3l3.9-1 3.8 14.6-3.9 1z" />
      </Icon>
    ),
  },
  {
    href: "/search",
    label: "Search",
    group: "main",
    icon: (
      <Icon>
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-4-4" />
      </Icon>
    ),
  },
  {
    href: "/preferences",
    label: "Preferences",
    group: "account",
    icon: (
      <Icon>
        <path d="M4 7h8M18 7h2M4 17h2M12 17h8" />
        <circle cx="15" cy="7" r="3" />
        <circle cx="9" cy="17" r="3" />
      </Icon>
    ),
  },
  {
    href: "/privacy",
    label: "Privacy",
    group: "account",
    icon: (
      <Icon>
        <path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z" />
      </Icon>
    ),
  },
];

// One list in display order, whatever order the entries are written in.
const MAIN_ITEMS = NAV_ITEMS.filter((item) => item.group === "main");
const ACCOUNT_ITEMS = NAV_ITEMS.filter((item) => item.group === "account");
const ORDERED_ITEMS = [...MAIN_ITEMS, ...ACCOUNT_ITEMS];

function isActive(pathname: string, href: string): boolean {
  // A paper's own page belongs to the Library.
  if (href === "/") return pathname === "/" || pathname.startsWith("/papers/");
  // Whole segments only, so "/search" does not match "/searches".
  return pathname === href || pathname.startsWith(`${href}/`);
}

export default function SideNav() {
  const pathname = usePathname();

  return (
    <nav aria-label="Main" className="md:flex md:flex-1 md:flex-col">
      <ul className="flex flex-wrap gap-1 md:flex-1 md:flex-col md:flex-nowrap">
        {ORDERED_ITEMS.map(({ href, label, icon }, index) => {
          const active = isActive(pathname, href);
          return (
            <li
              key={href}
              // The first account item pushes its group to the bottom.
              className={index === MAIN_ITEMS.length ? "md:mt-auto" : undefined}
            >
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-11 items-center gap-3 rounded-lg px-3 text-[15px] font-medium transition-colors duration-150 ${
                  active ? "bg-primary text-white" : "text-nav hover:bg-white/10"
                }`}
              >
                {icon}
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
      {/* The landing page, which shows whoever is signed in. Sidebar only:
          it is not in NAV_ITEMS, so the phone tab bar leaves it out. No
          aria-current, since /welcome is not a page inside the app. */}
      <Link
        href="/welcome"
        className="mt-1 flex min-h-11 items-center gap-3 rounded-lg px-3 text-[15px] font-medium text-nav transition-colors duration-150 hover:bg-white/10"
      >
        <Icon>
          <circle cx="12" cy="12" r="10" />
          <path d="M12 16v-4" />
          <path d="M12 8h.01" />
        </Icon>
        About Scholix
      </Link>
      {/* Under Preferences and Privacy. SideNav is only used in the
          sidebar, from md up; the phone bar has its own toggle. */}
      <div className="mt-1 hidden md:block">
        <ThemeToggle variant="sidebar" />
      </div>
    </nav>
  );
}

/**
 * The same links as a bar fixed to the bottom of the screen, below md
 * only. From md up the sidebar above is used instead.
 */
export function TabBar() {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Main"
      // The padding keeps the links clear of the iPhone home bar.
      className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-card pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <ul className="grid grid-cols-4">
        {ORDERED_ITEMS.map(({ href, label, icon }) => {
          const active = isActive(pathname, href);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-14 flex-col items-center justify-center gap-1 px-1 text-xs font-medium transition-colors duration-150 ${
                  active ? "text-primary" : "text-muted hover:text-ink"
                }`}
              >
                {/* The pill behind the icon marks the current page without
                    relying on colour alone. */}
                <span
                  className={`flex h-7 w-12 items-center justify-center rounded-full transition-colors duration-150 ${
                    active ? "bg-tint" : ""
                  }`}
                >
                  {icon}
                </span>
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
