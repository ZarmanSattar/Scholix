"use client";

import { useState } from "react";
import { useAuth } from "@clerk/nextjs";

/**
 * Chooses between the app and the signed-out card.
 *
 * The server's answer is used until Clerk has loaded in the browser, so
 * the first paint is right. From then on only the browser's own answer
 * counts: the server's stays as it was until the next refresh, which is
 * what used to keep the signed-in shell on screen after signing out.
 */
export default function SessionSwitch({
  startSignedIn,
  signedIn,
  signedOut,
}: {
  startSignedIn: boolean;
  signedIn: React.ReactNode;
  signedOut: React.ReactNode;
}) {
  const { isLoaded, isSignedIn } = useAuth();

  // Clerk reads as "not loaded" again part way through signing out, and
  // that must not bring the server's old answer back.
  const [wasLoaded, setWasLoaded] = useState(false);
  if (isLoaded && !wasLoaded) setWasLoaded(true);

  const show = isLoaded || wasLoaded ? isSignedIn === true : startSignedIn;
  return <>{show ? signedIn : signedOut}</>;
}
