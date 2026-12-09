/** Shared looks for form fields. Class strings only, no logic. */

export const inputClass =
  "h-11 w-full rounded-lg border border-line-strong bg-white px-3 py-2 text-base text-body placeholder:text-muted aria-invalid:border-danger-dot";

// The same fixed 44px height, so a select never comes out shorter than a
// text box beside it.
export const selectClass = inputClass;

export const checkboxClass = "size-4 accent-primary";

export const labelClass = "text-sm font-medium text-ink";

export const hintClass = "text-sm text-muted";

export const errorClass = "text-sm text-danger-text";
