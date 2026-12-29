// What stands above the rows of Terminals: what went wrong, a computer that cannot be opened, and a new device that asks
// for the computer in front.
import { View } from "react-native";

import { ApprovalRequests } from "../account/approval-views.tsx";
import { useApprovalRequests } from "../account/use-computer.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { Callout } from "../ui/index.ts";
import { ComputerUnreachable } from "./computer-unreachable.tsx";
import type { useTerminals } from "./use-terminals.ts";

export function Notices({
  notice,
  markFailed,
  refused,
  onOpenComputer,
}: {
  readonly notice: { readonly text: string; readonly failed: boolean } | undefined;
  readonly markFailed: boolean;
  readonly refused: readonly ReturnType<typeof useTerminals>["refused"][number][];
  readonly onOpenComputer: (environmentId: string) => void;
}) {
  if (!notice && !markFailed && refused.length === 0) return null;
  return (
    <View className="gap-3 px-[20px] py-[10px]">
      {notice && (
        <Callout
          tone={notice.failed ? "destructive" : "accent"}
          alert={notice.failed}
          testID="inbox-notice"
        >
          {notice.text}
        </Callout>
      )}
      {markFailed && (
        <Callout tone="destructive" alert testID="inbox-mark-failed">
          Could not save. Please try again.
        </Callout>
      )}
      {refused.map(({ computer, reason }) => (
        <ComputerUnreachable
          key={computer.id}
          name={computer.name}
          reason={reason}
          onOpen={() => onOpenComputer(computer.id)}
          testID={`inbox-refused-${computer.id}`}
        />
      ))}
    </View>
  );
}

/** Another device that wants to open the computer in front. This phone may let it in. */
export function DeviceRequests({
  service,
  environmentId,
  live,
}: {
  readonly service: URL;
  readonly environmentId: string;
  readonly live: boolean;
}) {
  const { approvals, readAt, pending, failed, onDecide } = useApprovalRequests(
    relayConnectionFor(service, environmentId),
    live,
  );
  if (approvals.length === 0) return null;
  return (
    <View className="px-[20px] py-[10px]">
      <ApprovalRequests
        requests={approvals}
        now={readAt}
        pending={pending}
        failed={failed}
        onDecide={onDecide}
      />
    </View>
  );
}
