import type { DeviceKind, PendingApproval } from "@sigo/access/contract";
import { Text, View } from "react-native";

import { Button, Callout, Card } from "../ui/index.ts";

// The "<device> requests access" card on a device that can already open the computer (mobile counterpart to DeskDevices
// showRequest, no dedicated board). The other side is `ApproveThere`.

const KIND_LABELS: Record<DeviceKind, string> = {
  phone: "phone",
  tablet: "tablet",
  computer: "computer",
  browser: "browser",
};

function minutesLeft(expiresAt: number, now: number) {
  return Math.max(1, Math.ceil((expiresAt - now) / 60_000));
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
  onDecide: (request: PendingApproval, decision: "approve" | "deny") => void;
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
                  onPress={() => onDecide(request, "deny")}
                >
                  Deny
                </Button>
              </View>
              <View className="flex-1">
                <Button full disabled={pending} onPress={() => onDecide(request, "approve")}>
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
