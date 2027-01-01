import { type Accessor, computed, effect, Image, signal, Text, untracked, View } from "nsh";
import { type InboxDeviceApproval, SigoDevices, type SigoDevicesModule } from "sigo-native";

import laptopPicture from "../ui/assets/pair/laptop.svg";
import phonePicture from "../ui/assets/pair/phone.svg";
import { CapsuleButton, Dialog, dialogOverMain, Icon, IconButton } from "../ui/index.ts";
import { ConnectSteps } from "./ConnectSteps.tsx";

/** A click that was meant for what the dialog just covered lets nobody in. */
const SETTLE_MS = 600;
/** A request that was put aside is new again after the device stopped asking for this long. */
const FORGET_MS = 60_000;

export interface DeviceRequestDialogProps {
  readonly requests: Accessor<readonly InboxDeviceApproval[]>;
  /** Another place shows the request, or has to be finished first. */
  readonly held: Accessor<boolean>;
  /** Replaced by fixtures. */
  readonly source?: Pick<SigoDevicesModule, "approve" | "deny">;
}

interface Asked {
  readonly request: InboxDeviceApproval;
  readonly since: number;
  readonly state: "waiting" | "connecting" | "denying" | "connected";
  readonly failed: boolean;
}

/** Which device the dialog asks about, and what came of it. */
function askAboutDevices(props: DeviceRequestDialogProps) {
  const source = props.source ?? SigoDevices;
  const asked = signal<Asked | null>(null);
  /** When each device that was put aside was last seen asking. */
  const aside = new Map<string, number>();

  const follow = () => {
    const requests = props.requests();
    const now = Date.now();
    for (const { deviceId } of requests) {
      const seen = aside.get(deviceId);
      if (seen === undefined) continue;
      if (now - seen > FORGET_MS) aside.delete(deviceId);
      else aside.set(deviceId, now);
    }
    const current = untracked(asked);
    if (current) {
      if (current.state !== "waiting") return;
      const live = requests.find(({ deviceId }) => deviceId === current.request.deviceId);
      // It was answered elsewhere, or the device gave up.
      if (!live || props.held()) asked.set(null);
      else if (live.code !== current.request.code) asked.set({ ...current, request: live });
      return;
    }
    if (props.held() || dialogOverMain()) return;
    const request = requests.find(({ deviceId }) => !aside.has(deviceId));
    if (request) asked.set({ request, since: now, state: "waiting", failed: false });
  };
  effect(follow);

  const close = () => {
    const current = asked();
    if (!current) return;
    if (current.state !== "connected") aside.set(current.request.deviceId, Date.now());
    asked.set(null);
  };
  const answer = async (approve: boolean) => {
    const current = asked();
    if (current?.state !== "waiting" || Date.now() - current.since < SETTLE_MS) return;
    const { deviceId, code, expiresAtMs } = current.request;
    asked.set({ ...current, state: approve ? "connecting" : "denying", failed: false });
    const done = await (
      approve ? source.approve(deviceId, code, expiresAtMs) : source.deny(deviceId)
    ).catch(() => false);
    if (asked()?.request.deviceId !== deviceId) return;
    if (!done) asked.set({ ...current, failed: true });
    else if (approve) asked.set({ ...current, state: "connected", failed: false });
    else close();
  };
  return { asked, close, answer };
}

/**
 * A device waits for approval: one large dialog in the middle of the main window, wherever the
 * person is (`DeskDeviceRequest.dc.html`, decision 0267). Typing never answers it, because a
 * terminal may have had the keyboard. Closed, the request waits in Settings, under Devices.
 */
export function DeviceRequestDialog(props: DeviceRequestDialogProps) {
  const { asked, close, answer } = askAboutDevices(props);
  const open = computed(() => asked() !== null);
  const name = computed(() => asked()?.request.name || "A device");
  const code = computed(() => asked()?.request.code ?? "");
  const connected = computed(() => asked()?.state === "connected");
  const title = () => (connected() ? `${name()} is connected` : `${name()} wants to connect`);
  const text = () =>
    connected()
      ? "What needs you now reaches you there too."
      : "Approve only if its screen shows this code.";

  return (
    <>
      {() =>
        open() ? (
          <Dialog
            open
            overMain
            size="form"
            closeOnEscape
            closeOnBackdropPress={false}
            accessibilityLabel={untracked(title)}
            accessibilityDescription={untracked(text)}
            testID="device-request"
            onOpenChange={(event) => {
              if (!event.open) close();
            }}
          >
            <View class="relative flex-col items-center px-2 pt-4">
              {/* The first stop of the keyboard, so that Return and Space press nothing. */}
              <View
                testID="device-request-says"
                focusable
                accessible
                accessibilityLabel={`${title()}. ${text()}${connected() ? "" : ` ${code().split("").join(" ")}`}`}
                class="w-full flex-col items-center"
              >
                <View class="flex-row items-center gap-4">
                  <Image src={phonePicture} class="w-[44px] h-[64px] tint-fg" accessible={false} />
                  {() =>
                    connected() ? (
                      <Icon name="check" size="xl" tone="done" />
                    ) : (
                      <View class="flex-row gap-1.5">
                        {[0, 1, 2].map(() => (
                          <View class="w-[5px] h-[5px] rounded-(--radius-capsule) bg-fg-subtle" />
                        ))}
                      </View>
                    )
                  }
                  <Image src={laptopPicture} class="w-[92px] h-[64px] tint-fg" accessible={false} />
                </View>
                <Text
                  testID="device-request-title"
                  class="mt-6 text-[22px] leading-[28px] font-semibold text-fg text-center select-none"
                >
                  {title}
                </Text>
                <Text class="mt-1.5 text-[15px] leading-[22px] text-fg-muted text-center">
                  {text}
                </Text>
                {() =>
                  connected() ? null : (
                    <Text
                      testID="device-request-code"
                      class="mt-5 font-mono text-[40px] leading-[48px] font-semibold text-fg"
                    >
                      {code}
                    </Text>
                  )
                }
              </View>
              {() =>
                asked()?.failed ? (
                  <Text
                    role="alert"
                    testID="device-request-problem"
                    class="mt-3 text-(--text-body) text-danger text-center"
                  >
                    That did not go through. Try again.
                  </Text>
                ) : null
              }
              {() =>
                connected() ? (
                  <View class="mt-7 w-full flex-row">
                    <Wide
                      label="Done"
                      tone="primary"
                      testID="device-request-done"
                      onPress={close}
                    />
                  </View>
                ) : (
                  <View class="mt-7 w-full flex-row gap-2.5">
                    <Wide
                      label="Deny"
                      accessibilityLabel={`Deny ${name()}`}
                      tone="filled"
                      testID="device-request-deny"
                      busy={() => (asked()?.state === "denying" ? "Denying…" : undefined)}
                      onPress={() => void answer(false)}
                    />
                    <Wide
                      label="Approve"
                      accessibilityLabel={`Approve ${name()} with code ${code()}`}
                      tone="primary"
                      testID="device-request-approve"
                      busy={() => (asked()?.state === "connecting" ? "Connecting…" : undefined)}
                      onPress={() => void answer(true)}
                    />
                  </View>
                )
              }
              <View class="mt-6">
                <ConnectSteps
                  step={
                    connected() ? "done" : asked()?.state === "connecting" ? "connect" : "approve"
                  }
                />
              </View>
              {() =>
                connected() ? null : (
                  <IconButton
                    icon="x"
                    iconSize="sm"
                    tone="subtle"
                    class="absolute -top-2.5 -right-2.5 rounded-(--radius-capsule)"
                    accessibilityLabel="Close, and answer later in Settings"
                    testID="device-request-close"
                    onPress={close}
                  />
                )
              }
            </View>
          </Dialog>
        ) : null
      }
    </>
  );
}

function Wide(props: {
  readonly label: string;
  readonly accessibilityLabel?: string;
  readonly tone: "primary" | "filled";
  readonly testID: string;
  readonly busy?: () => string | undefined;
  readonly onPress: () => void;
}) {
  return (
    <View class="flex-1 flex-col">
      <CapsuleButton
        size="xl"
        label={props.label}
        accessibilityLabel={props.accessibilityLabel ?? props.label}
        tone={props.tone}
        testID={props.testID}
        busy={props.busy?.()}
        onPress={props.onPress}
      />
    </View>
  );
}
