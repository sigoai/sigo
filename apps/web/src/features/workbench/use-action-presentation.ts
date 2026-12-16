import { runCommand, type PaletteResult, type RunOutcome, type Scope } from "@sigo/commands";
import { useStore } from "@sigo/state/react";

import { activeTaskParentCommands } from "../tasks/task-move-commands.ts";
import {
  presentWorkbenchCommands,
  type PresentedAction,
  type PresentedActionId,
} from "./command-presentation.ts";
import { useFocusedTerminal } from "./focused-terminal.ts";
import {
  shortcutTarget,
  terminalCommandScope,
  type CapturedTerminalCommands,
} from "./shortcut-registry.ts";
import { useShortcutConfiguration, useShortcutTargets } from "./shortcuts.ts";
import {
  WORKBENCH_COMMANDS,
  type PaletteCommandActions,
  type PaletteItemHandlers,
  type WorkbenchCommandContext,
} from "./workbench-commands.ts";
import { useWorkbench } from "./workbench-context.ts";
import { useOptionalWorkbenchStores } from "./workbench-stores.tsx";

export type { PresentedAction, PresentedActionId } from "./command-presentation.ts";

/** Workbench Commands as presented now, plus a runner that rechecks availability (ADR-0065). */
export function useWorkbenchCommands(options?: {
  readonly botsHidden?: boolean | undefined;
  readonly palette?: PaletteCommandActions | undefined;
  readonly items?: PaletteItemHandlers | undefined;
  readonly itemScope?: Scope | undefined;
  readonly terminalCommands?: CapturedTerminalCommands | undefined;
}): {
  actions: PresentedAction[];
  run: (id: PresentedActionId) => RunOutcome;
  /** Context item Commands read for availability, titles, and running (action panel, alternate open). */
  context: WorkbenchCommandContext;
  /** Runs an item Command on a palette Result after checking its availability again. */
  runItem: (id: string, result: PaletteResult) => RunOutcome;
} {
  const { host, localEnvironmentId } = useWorkbench();
  const targets = useShortcutTargets();
  const stores = useOptionalWorkbenchStores();
  const captured = options?.terminalCommands;
  const terminalCommands = captured && terminalCommandScope(captured.focus, stores);
  const configuration = useShortcutConfiguration();
  const taskParentCommands = useStore(activeTaskParentCommands, ({ commands }) => commands);
  const { platform } = configuration.environment;
  const terminal = useFocusedTerminal();
  const terminalExit = configuration.environment.terminalExit;
  const context: WorkbenchCommandContext = {
    platform: platform === "other" ? "linux" : platform,
    handler: (id) => {
      if (!captured || terminalCommands !== captured.scope || !terminalCommands.has(id))
        return targets.get(id);
      const target = shortcutTarget(id, stores, captured.focus);
      return target && { ...target, available: target.available && captured.available.has(id) };
    },
    terminalInput: { focused: !!terminal, exitCalibrated: !!terminalExit },
    localComputer: localEnvironmentId !== undefined,
    botsHidden: options?.botsHidden ?? false,
    ...(taskParentCommands && { taskParentCommands }),
    ...(options?.palette && { palette: options.palette }),
    ...(options?.items && { items: options.items }),
  };
  return {
    actions: presentWorkbenchCommands(WORKBENCH_COMMANDS, context, {
      configuration,
      host,
      terminalExit,
    }),
    run: (id) => runCommand(WORKBENCH_COMMANDS, id, context),
    context,
    runItem: (id, { item, subtitleMatch }) => {
      const scope = options?.itemScope;
      const container = scope?.kind === "inside" ? scope.container : undefined;
      const namedPane =
        item.ref.kind === "terminal" && subtitleMatch
          ? {
              name: subtitleMatch.text,
              spaceId: container?.kind === "space" ? container.spaceId : undefined,
            }
          : undefined;
      return runCommand(
        WORKBENCH_COMMANDS,
        id,
        namedPane ? { ...context, namedPane } : context,
        item.ref,
      );
    },
  };
}

export function useActionPresentation(): PresentedAction[] {
  return useWorkbenchCommands().actions;
}
