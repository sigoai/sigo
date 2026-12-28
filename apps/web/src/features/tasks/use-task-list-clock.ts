import { useEffect, useState } from "react";

/** The time that a list counts from, a minute at a time. `fixed` stands still, for tests and Gallery. */
export function useTaskListClock(fixed?: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (fixed !== undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [fixed]);
  return fixed ?? now;
}
