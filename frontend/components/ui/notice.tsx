export type NoticeTone = "info" | "neutral" | "success" | "warning" | "danger";

const TONES: Record<NoticeTone, string> = {
  info: "bg-tint text-ink",
  neutral: "bg-neutral-bg text-neutral-text",
  success: "bg-success-bg text-success-text",
  warning: "bg-warning-bg text-warning-text",
  danger: "bg-danger-bg text-danger-text",
};

type NoticeProps = {
  tone: NoticeTone;
  message: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  /** Given when the message takes the keyboard as it appears. */
  ref?: React.Ref<HTMLDivElement>;
};

export function Notice({
  tone,
  message,
  action,
  className = "",
  ref,
}: NoticeProps) {
  return (
    <div
      ref={ref}
      tabIndex={ref ? -1 : undefined}
      role={tone === "danger" ? "alert" : "status"}
      // Fades up as it appears. It can take focus straight away: only
      // opacity and transform move, never visibility or display.
      className={`app-fade-up flex flex-wrap items-center justify-between gap-3 rounded-lg px-4 py-3 ${TONES[tone]} ${className}`}
    >
      <div className="min-w-0">{message}</div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
