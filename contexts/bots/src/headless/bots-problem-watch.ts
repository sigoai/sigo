import { botsProblem, type BotsProblem } from "../client.ts";

/** The first failure can be a passing one, so it is not shown before the next try fails too. */
const FAILURES_SHOWN = 2;

/** Tells from the tries of one subscription why its computer answers without its Bots. */
export function watchBotsProblem(
  onProblem: (problem: BotsProblem | undefined, error: unknown) => void,
): { readonly onWorking: () => void; readonly onFailure: (error: unknown) => void } {
  let failures = 0;
  return {
    onWorking() {
      failures = 0;
      onProblem(undefined, undefined);
    },
    onFailure(error) {
      const problem = botsProblem(error);
      failures = problem ? failures + 1 : 0;
      if (problem !== "failing" || failures >= FAILURES_SHOWN) onProblem(problem, error);
    },
  };
}
