import { queryKeys } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQuery } from "@tanstack/react-query";

import { environmentKey, finishedTerminalScreen } from "../../environment/environment-api.ts";
import { useComputerClient } from "../workbench-context.ts";

export function FinishedPeekScreen({ reference }: { reference: TerminalReference }) {
  const client = useComputerClient(reference.environmentId);
  const screen = useQuery({
    queryKey: queryKeys.environment(
      environmentKey(client.target),
      "finished-terminal-screen",
      reference.coreId,
      reference.terminalId,
    ),
    queryFn: ({ signal }) => finishedTerminalScreen(client, reference, signal),
    retry: false,
    gcTime: 0,
  });
  if (screen.isPending)
    return (
      <p role="status" className="m-3 text-label text-fg-muted">
        Loading last screen…
      </p>
    );
  if (screen.isError || screen.data === null)
    return (
      <p role="status" className="m-3 text-label text-fg-muted">
        Last screen is unavailable.
      </p>
    );
  return (
    <section
      aria-label="Terminal output"
      className="min-w-0 flex-1 overflow-auto bg-surface-terminal p-3 font-mono text-body"
    >
      <pre className="m-0 whitespace-pre">{screen.data}</pre>
    </section>
  );
}
