import type { ComponentProps } from "react";
import type { ClerkProvider } from "@clerk/nextjs";

type ClerkAppearance = NonNullable<
  ComponentProps<typeof ClerkProvider>["appearance"]
>;

// Shared by the menu rows and the window buttons.
const FOCUS_RING = {
  "&:focus-visible": {
    outline: "2px solid var(--color-primary)",
    outlineOffset: "2px",
    boxShadow: "none",
  },
};

const MENU_ROW = {
  minHeight: "40px",
  borderRadius: "8px",
  color: "var(--color-ink)",
  "&:hover": { backgroundColor: "var(--color-page)" },
  ...FOCUS_RING,
};

const MUTED_ICON = { color: "var(--color-muted)" };

const CARD = {
  borderRadius: "12px",
  border: "1px solid var(--color-line)",
  backgroundColor: "var(--color-card)",
  boxShadow: "0 12px 32px rgba(15, 40, 84, 0.12)",
};

/**
 * One look for every Clerk window: the account menu, Manage account, and
 * the sign-in and sign-up modals. Colours come from the Scholix tokens in
 * globals.css, so light and dark both follow the theme. Set once on
 * ClerkProvider; a component's own appearance (HIDE_SWITCH_LINK) merges
 * on top of it.
 */
export const CLERK_APPEARANCE = {
  variables: { colorPrimary: "#1C4D8D", borderRadius: "8px" },
  options: { unsafe_disableDevelopmentModeWarnings: true },
  elements: {
    // The account menu popover.
    userButtonPopoverCard: CARD,
    userButtonPopoverMain: { backgroundColor: "var(--color-card)" },
    userButtonPopoverActions: { padding: "4px", gap: "2px" },
    userButtonPopoverFooter: {
      backgroundColor: "var(--color-card)",
      borderTop: "1px solid var(--color-line)",
    },

    // The avatar, name and email at the top of the menu.
    userPreview: { gap: "12px" },
    userPreviewAvatarBox: { width: "40px", height: "40px" },
    userPreviewMainIdentifier: { fontWeight: 500, color: "var(--color-ink)" },
    userPreviewSecondaryIdentifier: { color: "var(--color-muted)" },

    // Menu rows, built-in and custom.
    userButtonPopoverActionButton: MENU_ROW,
    userButtonPopoverCustomItemButton: MENU_ROW,
    userButtonPopoverActionButtonIcon: MUTED_ICON,
    userButtonPopoverActionItemButtonIcon: MUTED_ICON,
    userButtonPopoverCustomItemButtonIconBox: MUTED_ICON,
    userButtonPopoverActionButton__signOut: {
      color: "var(--color-danger-text)",
    },
    userButtonPopoverActionButtonIcon__signOut: {
      color: "var(--color-danger-text)",
    },

    // The trigger in the header.
    userButtonTrigger: FOCUS_RING,

    // Manage account and the sign-in and sign-up windows.
    cardBox: CARD,
    card: { backgroundColor: "var(--color-card)", boxShadow: "none" },
    modalContent: { borderRadius: "12px" },
    headerTitle: { color: "var(--color-ink)" },
    headerSubtitle: { color: "var(--color-muted)" },
    formButtonPrimary: {
      borderRadius: "8px",
      minHeight: "40px",
      fontWeight: 500,
      ...FOCUS_RING,
    },
    socialButtonsBlockButton: {
      borderRadius: "8px",
      minHeight: "40px",
      border: "1px solid var(--color-line-strong)",
      ...FOCUS_RING,
    },
    formFieldInput: { borderRadius: "8px" },
    navbarButton: { borderRadius: "8px", ...FOCUS_RING },
    profileSectionPrimaryButton: { borderRadius: "8px", ...FOCUS_RING },
  },
} satisfies ClerkAppearance;
