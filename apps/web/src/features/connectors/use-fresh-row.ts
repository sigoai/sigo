import { useEffect, useState } from "react";

const FRESH_MS = 2_000;

/** The connection whose row is lit for a moment, and what lights it. */
export function useFreshRow() {
  const [fresh, setFresh] = useState<string>();
  useEffect(() => {
    if (fresh === undefined) return undefined;
    const timer = setTimeout(() => setFresh(undefined), FRESH_MS);
    return () => clearTimeout(timer);
  }, [fresh]);
  return [fresh, setFresh] as const;
}
