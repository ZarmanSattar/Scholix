type StatTileProps = {
  label: string;
  value: React.ReactNode;
  className?: string;
};

export function StatTile({ label, value, className = "" }: StatTileProps) {
  return (
    <div
      className={`rounded-xl border border-line bg-card px-5 py-4 ${className}`}
    >
      <p className="text-sm text-muted">{label}</p>
      <p className="text-[28px] leading-tight font-bold text-ink">{value}</p>
    </div>
  );
}
