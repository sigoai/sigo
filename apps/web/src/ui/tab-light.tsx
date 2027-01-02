import { NEBULA_STOPS } from "@sigo/brand";
import { useLayoutEffect, useRef, useState } from "react";

/** Two rows in the 7px gap, growing towards the middle of the selected tab (decision 0189). */
export function TabLight() {
  const ref = useRef<HTMLDivElement>(null);
  const [count, setCount] = useState(0);
  useLayoutEffect(() => {
    const line = ref.current;
    if (!line) return;
    const measure = () => setCount(Math.round(line.clientWidth / 3.7));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(line);
    return () => observer.disconnect();
  }, []);
  const stops = NEBULA_STOPS.slice(0, 4).map(
    (color) =>
      `light-dark(color-mix(in srgb, ${color}, var(--fg) 8%), color-mix(in srgb, ${color}, var(--fg) 22%))`,
  );
  return (
    <div
      ref={ref}
      data-slot="tab-light"
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-1.75 top-full h-1.75"
    >
      {Array.from({ length: count }, (_, index) => {
        const t = (index + 0.5) / count;
        const scale = Math.sin(Math.PI * t) ** 0.8;
        return (
          <span
            key={index}
            className="absolute inset-y-0 -translate-x-1/2"
            style={{
              left: `${100 * t}%`,
              width: 3.7,
              background: `linear-gradient(to right, ${stops.join(", ")}) ${100 * t}% / ${count * 100}% 100%`,
              mask: `radial-gradient(circle at 50% 1.8px, black ${0.8 * scale}px, transparent ${0.8 * scale + 0.25}px), radial-gradient(circle at 50% 4.8px, black ${1.35 * scale}px, transparent ${1.35 * scale + 0.25}px)`,
            }}
          />
        );
      })}
    </div>
  );
}
