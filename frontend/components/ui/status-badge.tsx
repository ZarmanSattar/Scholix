export type StatusTone = "success" | "warning" | "danger" | "neutral" | "info";

const TONES: Record<StatusTone, { pill: string; dot: string }> = {
  success: { pill: "bg-success-bg text-success-text", dot: "bg-success-dot" },
  warning: { pill: "bg-warning-bg text-warning-text", dot: "bg-warning-dot" },
  danger: { pill: "bg-danger-bg text-danger-text", dot: "bg-danger-dot" },
  neutral: { pill: "bg-neutral-bg text-neutral-text", dot: "bg-neutral-dot" },
  info: { pill: "bg-tint text-ink", dot: "bg-primary" },
};

type StatusBadgeProps = {
  tone: StatusTone;
  /** The label. Required, so colour is never the only signal. */
  children: string;
  className?: string;
};

export function StatusBadge({
  tone,
  children,
  className = "",
}: StatusBadgeProps) {
  const { pill, dot } = TONES[tone];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[13px] font-medium ${pill} ${className}`}
    >
      <span
        aria-hidden="true"
        className={`size-[7px] shrink-0 rounded-full ${dot}`}
      />
      {children}
    </span>
  );
}
