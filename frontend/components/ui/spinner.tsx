/**
 * A small ring with a gap that turns while something is working. Sized
 * 1em, so it follows the text beside it and never makes a button taller.
 * With reduced motion it stays as a still ring.
 */
export function Spinner({ className = "" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      width="1em"
      height="1em"
      viewBox="0 0 24 24"
      fill="none"
      className={`app-spin shrink-0 ${className}`}
    >
      <circle
        cx="12"
        cy="12"
        r="9"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        // About three quarters of the ring, leaving a gap.
        strokeDasharray="42 100"
      />
    </svg>
  );
}
