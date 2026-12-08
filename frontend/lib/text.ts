/** "OpenAlex, arXiv and Crossref". */
export function joinWords(words: string[]): string {
  if (words.length < 2) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** "7 Dec 2026", or "9 Dec 2026, 1:21 AM" with the time. */
export function formatDate(value: string, withTime = false): string {
  const when = new Date(value);
  if (Number.isNaN(when.getTime())) return value;
  return when
    .toLocaleString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      ...(withTime && { hour: "numeric", minute: "2-digit", hourCycle: "h12" }),
    })
    .replace(/[ap]m$/, (half) => half.toUpperCase());
}

const SMALL_WORDS = new Set(
  "a an and as at by for from in of on or the to with".split(" "),
);

/** A venue sent all in lowercase is put in Title Case; others stay as sent. */
export function venueName(venue: string): string {
  if (venue !== venue.toLowerCase()) return venue;
  return venue
    .split(" ")
    .map((word, index) =>
      index > 0 && SMALL_WORDS.has(word)
        ? word
        : word.replace(/\p{L}/u, (letter) => letter.toUpperCase()),
    )
    .join(" ");
}
