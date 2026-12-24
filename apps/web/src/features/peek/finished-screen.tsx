import { queryKeys } from "@sigo/state/react";
import { readFinishedScreen } from "@sigo/terminals/client";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQuery } from "@tanstack/react-query";

import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "../../ui/index.ts";
import { environmentKey } from "../environment/environment-api.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";

/** The last screen of a terminal whose program has exited. */
export function FinishedScreen({ reference }: { reference: TerminalReference }) {
  const { client } = useEnvironmentContext();
  const { coreId, terminalId } = reference;
  const { data, isPending, isError, isFetching, refetch } = useQuery({
    queryKey: queryKeys.environment(environmentKey(client.target), "finished", coreId, terminalId),
    queryFn: ({ signal }) => readFinishedScreen(client.rpc, reference, signal),
  });
  if (isPending) return null;
  if (data)
    return (
      <pre
        role="region"
        aria-label="Last screen"
        // A focusable region scrolls with the keyboard.
        tabIndex={0}
        className="m-0 min-h-0 flex-1 overflow-auto bg-surface-terminal px-4 py-2 font-mono text-body text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        {data}
      </pre>
    );
  if (isError)
    return (
      <Empty role="alert">
        <EmptyHeader>
          <EmptyTitle>The last screen could not be read</EmptyTitle>
          <EmptyDescription>The computer did not answer. It may still have it.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button
            type="button"
            variant="primary"
            disabled={isFetching}
            onClick={() => void refetch()}
          >
            Try again
          </Button>
        </EmptyContent>
      </Empty>
    );
  return (
    <Empty role="alert">
      <EmptyHeader>
        <EmptyTitle>This terminal has ended</EmptyTitle>
        <EmptyDescription>The computer no longer has its last screen.</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
