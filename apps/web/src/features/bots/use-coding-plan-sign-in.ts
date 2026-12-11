import type { CliSubscriptionKind } from "@sigo/model-access/contract";

import { toast } from "../../ui/index.ts";
import { useOpenWorkbenchTerminal } from "../inbox/use-inbox-navigation.ts";
import { useModelAccessMutations } from "./model-access-api.ts";

/**
 * `Sign in` for a coding plan (decision 0119): opens a terminal on the Bot's computer that runs the agent's own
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
          void openTerminal({ environmentId, ...terminal });
        },
        onError: () => toast.error("Could not open a terminal to sign in."),
      });
    },
  };
}
