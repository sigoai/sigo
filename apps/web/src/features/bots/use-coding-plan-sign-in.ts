import type { CliSubscriptionKind } from "@sigo/model-access/contract";

import { toast } from "../../ui/index.ts";
import { useOpenTerminalPane as useOpenWorkbenchTerminal } from "../environment/use-open-terminal-pane.ts";
import { useModelAccessMutations } from "./model-access-api.ts";

/**
 * `Sign in` for a coding plan (decision 0122): opens a terminal on the Bot's computer that runs the agent's own
 * login command and shows it. Readiness turns `Ready` on its own once that terminal exits, pushed on the Bot stream.
 */
export function useCodingPlanSignIn(environmentId: string) {
  const { signIn } = useModelAccessMutations(environmentId);
  const openTerminal = useOpenWorkbenchTerminal();
  return {
    pending: signIn.isPending,
    start(codingPlan: CliSubscriptionKind) {
      signIn.mutate(codingPlan, {
        onSuccess: ({ terminal }) => {
          openTerminal({ environmentId, ...terminal });
        },
        onError: () => toast.error("Could not open a terminal to sign in."),
      });
    },
  };
}
