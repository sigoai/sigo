import { useEffect, useRef, useState, type RefObject } from "react";

/** Whether an element has come near the screen. It stays true: what was read for it is there. */
export function useNear<T extends Element>(): readonly [RefObject<T | null>, boolean] {
  const element = useRef<T>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!element.current || near) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setNear(true);
      },
      // The first counts for the window, the second for a list that scrolls inside it.
      { rootMargin: "100%", scrollMargin: "100%" },
    );
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [near]);
  return [element, near];
}
