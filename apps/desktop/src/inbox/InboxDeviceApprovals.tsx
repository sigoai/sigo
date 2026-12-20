import { type Accessor, cleanup, effect, signal, Text, View } from "nsh";
import { SigoInbox, type InboxDeviceApproval } from "sigo-native";

import { Button } from "../ui/index.ts";

function DeviceApprovalCard(props: {
  readonly request: Accessor<InboxDeviceApproval>;
  readonly onApproved: (request: InboxDeviceApproval) => void;
}) {
  const pending = signal(false);
  const failed = signal(false);

  async function approve() {
    if (pending()) return;
    const request = props.request();
    pending.set(true);
    failed.set(false);
    try {
      const approved = await SigoInbox.approveDevice(
        request.environmentId,
        request.deviceId,
        request.code,
        request.expiresAtMs,
      );
      if (approved) props.onApproved(request);
      else failed.set(true);
    } catch {
      failed.set(true);
    } finally {
      pending.set(false);
    }
  }

  return (
    <View class="flex-col gap-2 rounded-(--radius-card) bg-fill-regular px-3 py-2">
      <Text class="text-(--text-body) font-semibold text-fg select-none">
        {() => props.request().name || "New device"}
      </Text>
      <Text class="text-(--text-label) text-fg-muted select-none">
        {() => `Verification code ${props.request().code}`}
      </Text>
      <Button
        testID="inbox-approve-device"
        variant="primary"
        size="sm"
        label="Approve device"
        accessibilityLabel={`Approve ${props.request().name || "new device"} after matching its Verification code`}
        disabled={pending()}
        onPress={() => void approve()}
      />
      {() =>
        failed() ? (
          <Text role="status" class="text-(--text-label) text-fg-muted select-none">
            Could not approve. Check the device and match the latest code.
          </Text>
        ) : null
      }
    </View>
  );
}

function requestKey(request: InboxDeviceApproval) {
  return `${request.environmentId}:${request.deviceId}:${request.code}:${request.expiresAtMs}`;
}

function watchDeviceApprovals(receive: (requests: readonly InboxDeviceApproval[]) => void) {
  let closed = false;
  let timer = setTimeout(() => void refresh(), 0);
  async function refresh() {
    const next = await SigoInbox.deviceApprovals().catch(() => []);
    if (closed) return;
    receive(next);
    timer = setTimeout(() => void refresh(), 2_000);
  }
  return () => {
    closed = true;
    clearTimeout(timer);
  };
}

export function InboxDeviceApprovals() {
  const requests = signal<readonly InboxDeviceApproval[]>([]);
  const approved = signal<ReadonlyMap<string, number>>(new Map());
  effect(() => {
    cleanup(
      watchDeviceApprovals((next) => {
        const now = Date.now();
        const retained = new Map([...approved()].filter(([, expires]) => expires > now));
        approved.set(retained);
        requests.set(next.filter((request) => !retained.has(requestKey(request))));
      }),
    );
  });

  return (
    <View class="flex-col gap-2 px-2">
      <Each of={requests()} key={requestKey}>
        {(request) => (
          <DeviceApprovalCard
            request={request}
            onApproved={(current) => {
              const key = requestKey(current);
              approved.set(new Map([...approved(), [key, current.expiresAtMs]]));
              requests.set(requests().filter((item) => requestKey(item) !== key));
            }}
          />
        )}
      </Each>
    </View>
  );
}
