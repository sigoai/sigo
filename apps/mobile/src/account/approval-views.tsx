import type { DeviceKind, PendingApproval } from "@sigo/access/contract";
import { Text, View } from "react-native";

import type { WaitingApproval } from "../environment/join.ts";
import { Button, Callout, Card, IconHero, Spinner } from "../ui/index.ts";
import { SpacesScrollView } from "./spaces-scroll.tsx";

// Both sides of "new device requires approval": the waiting-for-approval screen on the new device (IOSStateApproval board)
// and the "<device> requests access" approval card on a Trusted device (mobile counterpart to DeskDevices showRequest, no dedicated board).

const KIND_LABELS: Record<DeviceKind, string> = {
  phone: "phone",
  tablet: "tablet",
  computer: "computer",
  browser: "browser",
};

function minutesLeft(expiresAt: number, now: number) {
  return Math.max(1, Math.ceil((expiresAt - now) / 60_000));
}

function Step({ index, children, last }: { index: number; children: string; last?: boolean }) {
  return (
    <View className="flex-row items-center gap-3.5 px-4">
      <View className="h-[26px] w-[26px] items-center justify-center rounded-full bg-fill-regular">
        <Text className="text-label font-semibold text-fg">{index}</Text>
      </View>
      <Text
        className={`flex-1 py-3.5 text-body text-fg ${last ? "" : "border-b border-line-hair"}`}
      >
        {children}
      </Text>
    </View>
  );
}

/** Waiting for approval: displays the verification code computed by this device; polling opens automatically once approved and refreshes on expiry. */
export function WaitingForApproval({
  computerName,
  deviceName,
  waiting,
  now,
  cancelling,
  inline = false,
  onCancel,
}: {
  computerName: string;
  deviceName: string;
  waiting: WaitingApproval;
  now: number;
  cancelling: boolean;
  /** Render inline inside a multi-computer Spaces section without a nested ScrollView. */
  inline?: boolean;
  onCancel: () => void;
}) {
  const body = (
    <>
      <IconHero
        icon="shield-checkmark-outline"
        tone="warning"
        size={inline ? "md" : "lg"}
        title={`Waiting for ${computerName} approval`}
        className="px-3"
      >
        New devices need approval. Approve this phone in Sigo on {computerName}, or on any device
        that can already open it.
      </IconHero>
      <Card pad="xl" radius="grouped" className="items-center gap-2">
        <Text className="text-label text-fg-subtle">Verification code</Text>
        <Text
          accessibilityLabel={`Verification code ${waiting.code.split("").join(" ")}`}
          selectable
          testID="verification-code"
          className="text-display tracking-widest text-fg font-mono-semibold"
        >
          {waiting.code}
        </Text>
        <Text className="text-label text-fg-subtle">
          Expires in {minutesLeft(waiting.expiresAt, now)} min; a new one is issued when it expires
        </Text>
      </Card>
      <Card pad="none" radius="grouped" className="overflow-hidden">
        <Step index={1}>{`Sigo there shows "${deviceName} requests access" with a code.`}</Step>
        <Step index={2} last>
          If the codes match, choose "Approve" there. This screen opens automatically.
        </Step>
      </Card>
      <Text className="px-4 text-label text-fg-subtle">
        {`You can also use a terminal on ${computerName}: find the request with sigo device list, then run sigo device approve <device>.`}
      </Text>
    </>
  );

  const footer = (
    <View className={inline ? "gap-2.5 pt-1" : "gap-2.5 px-4 pb-4"}>
      <View
        accessibilityRole="text"
        accessibilityLiveRegion="polite"
        className="flex-row items-center justify-center gap-2"
      >
        <Spinner tone="neutral" />
        <Text className="text-body text-fg-muted">Waiting for approval…</Text>
      </View>
      <Button
        full
        size="large"
        variant="secondary"
        loading={cancelling}
        disabled={cancelling}
        onPress={onCancel}
      >
        Cancel
      </Button>
    </View>
  );

  if (inline) {
    return (
      <View className="gap-4" testID="waiting-approval">
        {body}
        {footer}
      </View>
    );
  }

  return (
    <View className="shrink grow" testID="waiting-approval">
      <SpacesScrollView
        className="bg-surface-grouped"
        contentContainerClassName="gap-5 px-4 pb-6 pt-6"
      >
        {body}
      </SpacesScrollView>
      {footer}
    </View>
  );
}

/** "<device> requests access" on a Trusted device: approve only after verifying the code matches the new device. */
export function ApprovalRequests({
  requests,
  now,
  pending,
  failed,
  onDecide,
}: {
  requests: readonly PendingApproval[];
  now: number;
  pending: boolean;
  failed: boolean;
  onDecide: (deviceId: string, decision: "approve" | "deny") => void;
}) {
  if (requests.length === 0 && !failed) return null;
  return (
    <View className="gap-2">
      {failed && (
        <Callout tone="destructive" alert>
          Could not complete this action. The request may have expired. Please try again.
        </Callout>
      )}
      {requests.map((request) => {
        const name = request.name ?? "Unnamed device";
        const kind = request.kind ? KIND_LABELS[request.kind] : "device";
        return (
          <Card
            key={request.deviceId}
            pad="lg"
            radius="grouped"
            className="gap-3"
            testID="approval-request"
          >
            <View className="gap-1">
              <Text className="text-title font-semibold text-fg">{name} requests access</Text>
              <Text className="text-label text-fg-muted">
                Check the code shown on the {kind} · expires in{" "}
                {minutesLeft(request.expiresAt, now)} min
              </Text>
            </View>
            <Text
              selectable
              accessibilityLabel={`Verification code ${request.code.split("").join(" ")}`}
              className="text-display-sm tracking-widest text-fg font-mono-semibold"
            >
              {request.code}
            </Text>
            <View className="flex-row gap-2">
              <View className="flex-1">
                <Button
                  full
                  variant="outline"
                  disabled={pending}
                  onPress={() => onDecide(request.deviceId, "deny")}
                >
                  Deny
                </Button>
              </View>
              <View className="flex-1">
                <Button
                  full
                  disabled={pending}
                  onPress={() => onDecide(request.deviceId, "approve")}
                >
                  Approve
                </Button>
              </View>
            </View>
          </Card>
        );
      })}
    </View>
  );
}
