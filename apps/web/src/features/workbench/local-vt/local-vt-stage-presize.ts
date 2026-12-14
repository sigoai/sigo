import type { TerminalGrid } from "@sigo/terminals/contract";

import type { LocalVtAttention } from "./local-vt-attention.ts";

export function stagePresize(
  enabled: boolean,
  attention: Pick<LocalVtAttention, "presize" | "prepareRedraw">,
) {
  if (!enabled) return {};
  return {
    presize: (grid: TerminalGrid) => attention.presize(grid),
    prepare: (signal: AbortSignal, focused: boolean) => attention.prepareRedraw(signal, focused),
  };
}
