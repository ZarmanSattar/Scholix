export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md";

// Colours ease over 150ms, and a button gives a slight press when it can
// be used.
const BASE =
  "inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg border font-medium transition-[background-color,border-color,color,transform] duration-150 not-disabled:active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50";

// Hover uses not-disabled rather than enabled, because links styled with
// buttonClasses never match :enabled.
const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    "border-transparent bg-primary text-white not-disabled:hover:bg-primary-hover",
  secondary:
    "border-line-strong bg-card text-ink not-disabled:hover:bg-page",
  ghost:
    "border-transparent bg-transparent text-primary not-disabled:hover:bg-tint/40",
  danger:
    "border-transparent bg-danger-solid text-white not-disabled:hover:bg-danger-solid/90",
};

const SIZES: Record<ButtonSize, string> = {
  sm: "min-h-9 px-3 py-1 text-sm",
  md: "min-h-11 px-4 py-2 text-base",
};

/** The button look on its own, so links can use it too. */
export function buttonClasses(
  variant: ButtonVariant = "secondary",
  size: ButtonSize = "md",
): string {
  return `${BASE} ${VARIANTS[variant]} ${SIZES[size]}`;
}

type ButtonProps = React.ComponentProps<"button"> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
};

export function Button({
  variant = "secondary",
  size = "md",
  type = "button",
  className = "",
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      type={type}
      className={`${buttonClasses(variant, size)} ${className}`}
    />
  );
}
