import { useLayoutEffect, useRef, useState } from "react";

/** The size of an element. A hidden one keeps the last size it had. */
export function useStageSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ readonly width: number; readonly height: number }>();
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = element;
      if (width > 0 && height > 0)
        setSize((last) =>
          last?.width === width && last.height === height ? last : { width, height },
        );
    };
    // Before the first paint, so that the panes never show without a place.
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, size };
}
