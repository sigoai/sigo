import { runCommand, type ItemRef, type RunOutcome } from "@sigo/commands";

import {
  presentWorkbenchCommands,
  type PresentedAction,
  type PresentedActionId,
} from "./command-presentation.ts";
import { useFocusedTerminal } from "./focused-terminal.ts";
import { terminalCommandScope } from "./shortcut-registry.ts";
import { useShortcutConfiguration, useShortcutTargets } from "./shortcuts.ts";
import {
  WORKBENCH_COMMANDS,
  type PaletteCommandActions,
  type PaletteItemHandlers,
  type WorkbenchCommandContext,
} from "./workbench-commands.ts";
import { useWorkbench } from "./workbench-context.ts";

export type { PresentedAction, PresentedActionId } from "./command-presentation.ts";

/** Workbench Commands as presented now, plus a runner that rechecks availability (ADR-0065). */
export function useWorkbenchCommands(options?: {
  readonly botsHidden?: boolean | undefined;
  readonly palette?: PaletteCommandActions | undefined;
  readonly items?: PaletteItemHandlers | undefined;
  readonly terminalFocus?: HTMLElement | null | undefined;
}): {
  actions: PresentedAction[];
  run: (id: PresentedActionId) => RunOutcome;
  /** Context item Commands read for availability, titles, and running (action panel, alternate open). */
  context: WorkbenchCommandContext;
  /** Runs an item Command on `subject` after checking its availability again. */
  runItem: (id: string, subject: ItemRef) => RunOutcome;
} {
  const { host, localEnvironmentId } = useWorkbench();
  const targets = useShortcutTargets();
  const terminalCommands = terminalCommandScope(options?.terminalFocus ?? null);
  const configuration = useShortcutConfiguration();
  const { platform } = configuration.environment;
  const terminal = useFocusedTerminal();
  const terminalExit = configuration.environment.terminalExit;
  const context: WorkbenchCommandContext = {
    platform: platform === "other" ? "linux" : platform,
    handler: (id) => terminalCommands?.get(id) ?? targets.get(id),
    terminalInput: { focused: !!terminal, exitCalibrated: !!terminalExit },
    localComputer: localEnvironmentId !== undefined,
    botsHidden: options?.botsHidden ?? false,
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
    runItem: (id, subject) => runCommand(WORKBENCH_COMMANDS, id, context, subject),
  };
}

export function useActionPresentation(): PresentedAction[] {
  return useWorkbenchCommands().actions;
}
