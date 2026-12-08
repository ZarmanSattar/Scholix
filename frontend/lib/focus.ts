/**
 * Move the keyboard to a message or control that has just appeared.
 *
 * Only when it is not already somewhere else the reader went: it moves
 * from the part of the page they acted in, or from nowhere, which is where
 * it lands when the button they pressed goes away.
 */
export function moveFocus(
  target: HTMLElement | null,
  from: Element | null,
): void {
  if (target === null) return;
  const focused = document.activeElement;
  if (
    focused === null ||
    focused === document.body ||
    from?.contains(focused)
  ) {
    target.focus();
  }
}
