import { useStore } from "@sigo/state/react";
import type { WorkspaceRecoveryStatus } from "@sigo/workspaces/contract";

const changed = "sigo-workspace-recovery";
export function recoveryPrefix(origin: string, id?: string) {
  return (
    "sigo:workspace-recovery:v1:" +
    encodeURIComponent(origin) +
    ":" +
    (id ? encodeURIComponent(id) + ":" : "")
  );
}
function floor(key: string) {
  try {
    const value = localStorage.getItem(key);
    if (value === null) return 1;
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? n : Infinity;
  } catch {
    return Infinity;
  }
}

// Only a lower bound, never evidence of authorization. A smoke check has already switched.
export function observeRecovery(origin: string, id: string, status: WorkspaceRecoveryStatus) {
  const key = recoveryPrefix(origin, id);
  const minimum =
    status.recoveryGeneration + Number(status.phase === "frozen" || status.phase === "freezing");
  const current = floor(key);
  if (current === Infinity || minimum <= current) return;
  localStorage.setItem(key, String(minimum));
  window.dispatchEvent(new Event(changed));
}

function subscribe(listener: () => void) {
  window.addEventListener(changed, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(changed, listener);
    window.removeEventListener("storage", listener);
  };
}
export function useRecoveryFloor(origin: string, id: string) {
  return useStore(
    {
      subscribe,
      getState: () => floor(recoveryPrefix(origin, id)),
      getInitialState: () => Infinity,
    },
    (n) => n,
  );
}
