import { runCommand, type RunOutcome } from "@sigo/commands";

import {
  presentWorkbenchCommands,
  type PresentedAction,
  type PresentedActionId,
} from "./command-presentation.ts";
import { useFocusedTerminal } from "./focused-terminal.ts";
import { useShortcutConfiguration, useShortcutTargets } from "./shortcuts.ts";
import {
  WORKBENCH_COMMANDS,
  type PaletteCommandActions,
  type WorkbenchCommandContext,
} from "./workbench-commands.ts";
import { useWorkbench } from "./workbench-context.ts";

export type { PresentedAction, PresentedActionId } from "./command-presentation.ts";

/** Workbench Commands as presented now, plus a runner that rechecks availability (ADR-0065). */
export function useWorkbenchCommands(options?: {
  readonly botsHidden?: boolean | undefined;
  readonly palette?: PaletteCommandActions | undefined;
}): { actions: PresentedAction[]; run: (id: PresentedActionId) => RunOutcome } {
  const { host, localEnvironmentId } = useWorkbench();
  const targets = useShortcutTargets();
  const configuration = useShortcutConfiguration();
  const { platform } = configuration.environment;
  const terminal = useFocusedTerminal();
  const terminalExit = configuration.environment.terminalExit;
  const context: WorkbenchCommandContext = {
    platform: platform === "other" ? "linux" : platform,
    handler: (id) => targets.get(id),
    terminalInput: { focused: !!terminal, exitCalibrated: !!terminalExit },
    localComputer: localEnvironmentId !== undefined,
    botsHidden: options?.botsHidden ?? false,
    ...(options?.palette && { palette: options.palette }),
  };
  return {
    actions: presentWorkbenchCommands(WORKBENCH_COMMANDS, context, {
      configuration,
      host,
      terminalExit,
    }),
    run: (id) => runCommand(WORKBENCH_COMMANDS, id, context),
  };
}

export function useActionPresentation(): PresentedAction[] {
  return useWorkbenchCommands().actions;
}
