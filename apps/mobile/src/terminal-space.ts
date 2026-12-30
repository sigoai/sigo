import { computerSpaces, type LayoutView } from "@sigo/layout/client";
import { nodeTerminals } from "@sigo/layout/contract";
import { queryKeys } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { skipToken, useQuery } from "@tanstack/react-query";

import type { EnvironmentConnection } from "./environment/connection.ts";

/** The name of the Space that shows a terminal, from the layouts that this phone already follows (`useComputerLayouts`). */
export function useTerminalSpaceName(
  environment: EnvironmentConnection,
  { coreId, terminalId }: TerminalReference,
): string | undefined {
  const { data: layout } = useQuery<LayoutView>({
    queryKey: queryKeys.environment(environment.id, "layout", coreId),
    queryFn: skipToken,
  });
  const shown = layout?.value?.spaces.find(({ tabs }) =>
    tabs.some(({ root }) => nodeTerminals(root).includes(terminalId)),
  );
  if (!shown) return undefined;
  return computerSpaces([{ coreId, name: "", terminals: [] }], [layout]).find(
    ({ spaceId }) => spaceId === shown.id,
  )?.name;
}
