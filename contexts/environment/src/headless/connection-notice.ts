import { useEffect, useState } from "react";

const GRACE_MS = 3_000;
const WARNING_MS = 30_000;

export type ConnectionNoticePhase = "grace" | "reconnecting" | "warning";

/** Time one interruption across changes to its cause and across automatic retry attempts. */
export function useConnectionNotice(
  interrupted: boolean,
  failed = false,
): ConnectionNoticePhase | undefined {
  const [phase, setPhase] = useState<ConnectionNoticePhase>("grace");
  if (!interrupted && phase !== "grace") setPhase("grace");
  useEffect(() => {
    if (!interrupted) return;
    const reconnecting = setTimeout(() => setPhase("reconnecting"), GRACE_MS);
    const warning = setTimeout(() => setPhase("warning"), WARNING_MS);
    return () => {
      clearTimeout(reconnecting);
      clearTimeout(warning);
    };
  }, [interrupted]);
  return interrupted ? (failed ? "warning" : phase) : undefined;
}
