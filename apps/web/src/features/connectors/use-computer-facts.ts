import { useAccountBots } from "../bots/bots-api.ts";
import { useEnvironmentContext, useComputerClient } from "../environment/environment-context.ts";
import { useEnvironmentTopology } from "../environment/environment-projection.ts";

/**
 * What the Connectors of a computer are written with: its name, and the names of its Bots as far as
 * this page has read them. Asks the computer for nothing.
 */
export function useComputerFacts(environmentId: string): {
  /** `this computer` until its name is known, so it can stand inside a sentence. */
  readonly computerName: string;
  readonly botNames: ReadonlyMap<string, string>;
} {
  const { host } = useEnvironmentContext();
  const client = useComputerClient(environmentId);
  const topology = useEnvironmentTopology(client, host, true);
  const { bots } = useAccountBots([environmentId], [], false);
  return {
    computerName: topology.projection?.directory.name || "this computer",
    botNames: new Map(bots.map((bot) => [bot.id, bot.name])),
  };
}
