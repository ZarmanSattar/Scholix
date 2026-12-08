export type NoticeTone = "info" | "success" | "warning" | "danger";

const TONES: Record<NoticeTone, string> = {
  info: "bg-tint text-ink",
  success: "bg-success-bg text-success-text",
  warning: "bg-warning-bg text-warning-text",
  danger: "bg-danger-bg text-danger-text",
};

type NoticeProps = {
  tone: NoticeTone;
  message: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
};

export function Notice({ tone, message, action, className = "" }: NoticeProps) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={`flex flex-wrap items-center justify-between gap-3 rounded-lg px-4 py-3 ${TONES[tone]} ${className}`}
    >
      <div className="min-w-0">{message}</div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
