import type { ComputerUpdateProgress, EnvironmentUpdateRequired } from "@sigo/environment/client";
import { useComputerUpdate } from "@sigo/environment/headless";

import { computerName } from "../chat-client.ts";
import type { EnvironmentConnection } from "../environment/connection.ts";
import { Callout } from "../ui/index.ts";

const PROGRESS: Record<Exclude<ComputerUpdateProgress, "upToDate" | "failed">, string> = {
  checking: "Looking for the update…",
  downloading: "Downloading the update…",
  installing: "Sigo restarts there. This page then opens by itself.",
};

/** Why this phone and a computer cannot talk, with the step that fixes it (decision 0208). */
export function ComputerUpdateCallout({
  environment,
  update,
  testID,
}: {
  environment: EnvironmentConnection;
  update: EnvironmentUpdateRequired;
  testID: string;
}) {
  const { progress, start } = useComputerUpdate(environment.requestUpdate);
  const computer = computerName(environment, "the computer");
  if (update.action === "update_client")
    return (
      <Callout tone="warning" alert title="Update Sigo on this phone" testID={testID}>
        Install the latest Sigo app and reopen this computer.
      </Callout>
    );
  if (!update.canUpdate)
    return (
      <Callout tone="warning" alert title={`Update Sigo on ${computer}`} testID={testID}>
        Open Sigo there and choose Check for Updates, or run sigo update in a terminal on it. This
        page then opens by itself.
      </Callout>
    );
  if (progress === undefined)
    return (
      <Callout
        tone="warning"
        alert
        title={`Update Sigo on ${computer}`}
        action={{ label: "Update now", onPress: start, testID: `${testID}-start` }}
        testID={testID}
      >
        Its version is too old for this phone. Your terminals keep running while Sigo restarts
        there.
      </Callout>
    );
  if (progress === "upToDate" || progress === "failed")
    return (
      <Callout
        tone="warning"
        alert
        title={
          progress === "failed"
            ? `Sigo on ${computer} did not update`
            : `No update for ${computer} yet`
        }
        action={{ label: "Try again", onPress: start, testID: `${testID}-start` }}
        testID={testID}
      >
        {progress === "failed"
          ? "Try again, or open Sigo there and choose Check for Updates."
          : "It has the newest published Sigo, and this phone needs a newer one. Try again later."}
      </Callout>
    );
  return (
    <Callout tone="neutral" title={`Updating Sigo on ${computer}`} testID={testID}>
      {PROGRESS[progress]}
    </Callout>
  );
}
