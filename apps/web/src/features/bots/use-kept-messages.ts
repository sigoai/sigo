import { useKeptDelivery } from "@sigo/bots/headless";
import type { AccountEnvironments } from "@sigo/relay/contract";

import { useCloudUsage } from "../cloud/cloud-api.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import type { EnvironmentSession } from "../environment/environment-context.ts";
import { botsWithKeptMessages } from "./bot-outgoing-storage.ts";
import { webBotTarget } from "./bots-api.ts";

/**
 * Sends the messages that this browser keeps, on whichever page of Sigo it is. It connects only to a computer that is
 * online and that something waits for, and never to a Cloud computer that sleeps.
 */
export function useKeptMessages(
  /** Reaches the account's computers; undefined while the account has none. */
  scope: EnvironmentSession | undefined,
  computers: readonly Pick<
    AccountEnvironments["environments"][number],
    "id" | "online" | "origin"
  >[],
): void {
  const desktopHost = useDesktopHost();
  const usage = useCloudUsage().data;
  const cloud = new Map(usage?.environments.map((each) => [each.environmentId, each.state]));
  const origin = scope?.service?.origin;
  useKeptDelivery(
    scope && origin
      ? computers.flatMap(({ id, online, origin: made }) => {
          const runs = made?.kind !== "cloud" || (cloud.get(id) === "running" && !usage?.exhausted);
          return [
            {
              target: webBotTarget(scope, desktopHost, id),
              online: online && runs,
              bots: () => botsWithKeptMessages(origin, id),
            },
          ];
        })
      : [],
    scope !== undefined,
    desktopHost?.client.onSendKeptMessages,
  );
}
