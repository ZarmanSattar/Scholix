"use client";

import { useSyncExternalStore } from "react";

/**
 * Renders its children only once the client has hydrated.
 *
 * The server snapshot is false and the client snapshot is true, so the
 * first render on the client matches the server exactly: nothing. React
 * then re-renders with the children. Anything inside is therefore free to
 * read browser-only state during render without the markup disagreeing
 * with what the server sent.
 */

// Nothing ever changes, so the subscription does no work. It is defined
// once at module level because useSyncExternalStore needs a stable
// reference.
const subscribe = () => () => {};

const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

export default function AfterHydration({
  children,
}: {
  children: React.ReactNode;
}) {
  const hydrated = useSyncExternalStore(
    subscribe,
    getClientSnapshot,
    getServerSnapshot,
  );

  if (!hydrated) return null;

  return <>{children}</>;
}
