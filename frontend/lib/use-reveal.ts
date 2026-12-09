import { useEffect, useRef, useState } from "react";

/**
 * Reports once whether an element has scrolled into view, for the
 * landing page's scroll reveals.
 *
 * It starts false on the server and the client alike, so the first render
 * matches. Once 15% of the element is on screen it turns true and stays
 * true: the observer is dropped after the first hit.
 */
export function useReveal<T extends Element>() {
  const ref = useRef<T>(null);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShown(true);
          observer.disconnect();
        }
      },
      { threshold: 0.15, rootMargin: "0px 0px -8% 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return { ref, shown };
}
