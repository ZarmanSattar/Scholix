type CardProps = React.HTMLAttributes<HTMLElement> & {
  as?: "div" | "section";
};

export function Card({ as: Tag = "div", className = "", ...props }: CardProps) {
  return (
    <Tag
      {...props}
      className={`rounded-xl border border-line bg-card ${className}`}
    />
  );
}

type CardHeaderProps = {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
};

export function CardHeader({
  title,
  description,
  actions,
  className = "",
}: CardHeaderProps) {
  return (
    <div
      className={`flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4 ${className}`}
    >
      <div className="min-w-0">
        <h2 className="text-[17px] font-semibold text-ink">{title}</h2>
        {description && <p className="mt-1 text-muted">{description}</p>}
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      )}
    </div>
  );
}
