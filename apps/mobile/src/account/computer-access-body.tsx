// What one computer needs before this phone can open it: an approval with a code, access that was taken away, an update,
// or only another try. Shown in place of the list when nothing else is there, else in a sheet of its own.
import { useEffect, useEffectEvent, useState } from "react";
import { View } from "react-native";

import type { EnvironmentConnection } from "../environment/connection.ts";
import { mobileDeviceLabel } from "../environment/device-label.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { Button, Callout, SkeletonList } from "../ui/index.ts";
import { ApproveThere } from "./approve-there.tsx";
import { ComputerRefused } from "./computer-refused.tsx";
import { ComputerUpdateCallout } from "./computer-update-callout.tsx";
import { useApprovalCancel } from "./use-approval-cancel.ts";
import { useComputerAccess } from "./use-computer.ts";
import type { Computer } from "./use-computers.ts";

export function ComputerAccessBody({
  service,
  computer,
  active,
  networkEpoch,
  onOpened,
}: {
  readonly service: URL;
  readonly computer: Pick<Computer, "id" | "name" | "online">;
  readonly active: boolean;
  readonly networkEpoch: number;
  /** The computer let this phone in. */
  readonly onOpened?: () => void;
}) {
  const { id, name, online } = computer;
  // A refused connection stays closed. A checked reconnect returns the one that replaces it.
  const [reopened, setReopened] = useState<EnvironmentConnection>();
  const connection = reopened ?? relayConnectionFor(service, id);
  const { state, retry } = useComputerAccess(connection, active && online, networkEpoch);
  const { kind } = state;
  const approval = useApprovalCancel(
    connection,
    kind === "waiting" ? state.waiting.code : undefined,
    kind === "ready" || kind === "refused" || kind === "update-required",
    retry,
  );
  // The request ends with the computer: it asks again with a new code once it is back.
  const [requested, setRequested] = useState(false);
  const waits = kind === "waiting";
  if (waits !== requested && (waits || kind === "ready" || kind === "refused")) setRequested(waits);

  const opened = useEffectEvent(() => onOpened?.());
  useEffect(() => {
    if (kind === "ready") opened();
  }, [kind]);

  function body() {
    if (!online)
      return (
        <Callout tone="neutral" alert testID={`computer-offline-${id}`}>
          {requested
            ? `${name} went offline before it approved this phone. Turn it on and connect it to the internet. This phone then asks again with a new code.`
            : `${name} is offline. Turn it on and connect it to the internet.`}
        </Callout>
      );
    if (approval.outcome !== undefined)
      return (
        <Callout
          tone="neutral"
          alert
          action={{ label: "Ask again", onPress: approval.askAgain }}
          testID={`computer-approval-cancelled-${id}`}
        >
          {approval.outcome === "cancelled"
            ? `Request cancelled. This phone still needs approval to open ${name}.`
            : `Stopped asking, but ${name} could not be told. Its request expires on its own.`}
        </Callout>
      );
    if (state.kind === "waiting")
      return (
        <View className="gap-[24px] pt-[10px]">
          <ApproveThere
            computer={name}
            device={mobileDeviceLabel().name}
            code={state.waiting.code}
          />
          <Button
            full
            variant="ghost"
            loading={approval.cancelling}
            onPress={() => void approval.cancel()}
          >
            Cancel
          </Button>
        </View>
      );
    if (state.kind === "refused")
      return (
        <ComputerRefused
          service={service}
          environmentId={id}
          computerName={name}
          reason={state.reason}
          onReconnected={setReopened}
        />
      );
    if (state.kind === "update-required")
      return (
        <ComputerUpdateCallout
          environment={connection}
          update={state.update}
          testID={`computer-update-required-${id}`}
        />
      );
    if (state.kind === "failed")
      return (
        <Callout
          tone="destructive"
          alert
          action={{ label: "Retry", onPress: retry }}
          testID={`computer-failed-${id}`}
        >
          Could not reach {name}. Please try again.
        </Callout>
      );
    return (
      <SkeletonList
        count={2}
        accessibilityLabel={`Loading ${name}`}
        itemClassName="h-[52px] w-full rounded-grouped"
        className="gap-2.5"
      />
    );
  }
  return (
    <View className="px-[20px] py-[10px]" testID={`computer-access-${id}`}>
      {body()}
    </View>
  );
}
