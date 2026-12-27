import { useRef } from "react";

export interface ClickId {
  readonly of: (key: string) => string;
  readonly settle: () => void;
}

/** The same click keeps its ID until it is known what became of it, so it counts once. */
export function useClickId(newOperationId: () => string): ClickId {
  const open = useRef<{ readonly key: string; readonly id: string }>(undefined);
  return {
    of(key: string) {
      if (open.current?.key !== key) open.current = { key, id: newOperationId() };
      return open.current.id;
    },
    settle() {
      open.current = undefined;
    },
  };
}
