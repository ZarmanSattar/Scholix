/**
 * Abstract text with its inline LaTeX made readable.
 *
 * Only the $ signs, superscripts and subscripts are handled, as plain
 * React elements. Everything else is shown as it was sent.
 */

// A closing $ never follows a space or comes before a digit, so prices
// such as "$5 to $10" are left alone.
const MATH = /\$\$?(?![\s$])([^$]*[^\s$])\$\$?(?!\d)/g;

const BRACED = String.raw`\{((?:[^{}]|\{[^{}]*\})*)\}`;

const IN_MATH = new RegExp(
  String.raw`([\^_])(?:${BRACED}|(\\[A-Za-z]+|[^\s{}\\^_]))`,
  "g",
);

// Outside math an underscore is usually part of a name, so a subscript
// needs its braces there, while "10^12" plainly means all of the 12.
const IN_PROSE = new RegExp(
  String.raw`(\^|_(?=\{))(?:${BRACED}|([-+]?\d+|[A-Za-z]))`,
  "g",
);

/** Where each piece of inline math starts and ends. */
export function mathSpans(text: string): { start: number; end: number }[] {
  return Array.from(text.matchAll(MATH), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
}

function raised(text: string, pattern: RegExp): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  let from = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > from) parts.push(text.slice(from, match.index));
    const Tag = match[1] === "^" ? "sup" : "sub";
    parts.push(
      <Tag key={match.index}>
        {match[2] !== undefined ? raised(match[2], IN_MATH) : match[3]}
      </Tag>,
    );
    from = match.index + match[0].length;
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

export function ScienceText({ text }: { text: string }) {
  const parts: React.ReactNode[] = [];
  let from = 0;
  for (const match of text.matchAll(MATH)) {
    parts.push(
      <span key={`before-${match.index}`}>
        {raised(text.slice(from, match.index), IN_PROSE)}
      </span>,
      <span key={`math-${match.index}`}>{raised(match[1], IN_MATH)}</span>,
    );
    from = match.index + match[0].length;
  }
  parts.push(<span key="rest">{raised(text.slice(from), IN_PROSE)}</span>);
  return <>{parts}</>;
}
