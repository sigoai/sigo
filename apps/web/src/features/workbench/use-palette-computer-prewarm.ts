import type { PaletteResult } from "@sigo/commands";
import { useEffect } from "react";

import { computerClient, type ComputerScope } from "../environment/environment-api.ts";
import type { Computer } from "./computers.ts";

export function usePaletteComputerPrewarm(
  open: boolean,
  selectedResult: PaletteResult | undefined,
  computers: readonly Computer[],
  workbench: ComputerScope,
): (result: PaletteResult) => void {
  const focusRef = selectedResult?.item.ref;
  const selectedComputer =
    focusRef?.kind === "computer"
      ? computers.find((computer) => computer.environmentId === focusRef.environmentId)
      : undefined;
  const focusedClient =
    open && selectedComputer?.status === "online"
      ? computerClient(workbench, selectedComputer.environmentId)
      : undefined;
  useEffect(() => {
    focusedClient?.prewarm?.("focus");
  }, [focusedClient]);
  return (result) => {
    const ref = result.item.ref;
    if (ref.kind !== "computer") return;
    const computer = computers.find(({ environmentId }) => environmentId === ref.environmentId);
    if (computer?.status === "online")
      computerClient(workbench, ref.environmentId).prewarm?.("pointer");
  };
}
