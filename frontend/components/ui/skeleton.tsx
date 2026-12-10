/**
 * A grey placeholder block shown while content loads. bg-line stands out
 * from bg-card in both themes. Hidden from screen readers: the wrapper
 * around a group of these carries the status text.
 */
export function Skeleton({ className = "" }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`block animate-pulse rounded-md bg-line motion-reduce:animate-none ${className}`}
    />
  );
}
