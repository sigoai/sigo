import { type Accessor, computed, type JSX, Text, View } from "nsh";
import {
  type OwnerDevice,
  type OwnerDeviceApproval,
  type RevokedOwnerDevice,
  SigoDevices,
  type SigoDevicesModule,
} from "sigo-native";

import { Button, Icon, type IconTone, Switch } from "../ui/index.ts";
import {
  deviceIcon,
  deviceLine,
  deviceName,
  deviceNoun,
  minutesLeft,
  shortDay,
} from "./owner-devices-format.ts";
import { createOwnerDevicesModel } from "./owner-devices-model.ts";

/** Revocation keeps only the id, so its start identifies the row. */
const SHORT_ID_LENGTH = 12;

export interface OwnerDevicesSectionProps {
  /** False while the Settings window is closed, which pauses refreshing. */
  readonly visible: Accessor<boolean>;
  readonly onAddPhone: () => void;
  /** Replaced by fixtures; the Host daemon on this computer otherwise. */
  readonly source?: SigoDevicesModule;
}

/** Devices that can access this computer, with their notices and policy (`DeskDevices.dc.html`). */
export function OwnerDevicesSection(props: OwnerDevicesSectionProps) {
  const source = props.source ?? SigoDevices;
  const { data, readAtMs, readFailed, actionFailed, busy, refresh, decide } =
    createOwnerDevicesModel(source, props.visible);
  const unconfirmed = computed(() => (data()?.devices ?? []).filter((d) => !d.confirmed));

  return (
    <View testID="desk-settings-devices" class="flex-col gap-2">
      <View class="px-3 flex-row items-center justify-between gap-3">
        <Text class="text-(--text-body) font-semibold text-fg select-none">
          Devices that can access this computer
        </Text>
        <Button
          testID="desk-settings-account-add-phone"
          variant="secondary"
          size="sm"
          icon="plus"
          label="Add phone…"
          onPress={props.onAddPhone}
        />
      </View>

      {() =>
        actionFailed() ? (
          <Text
            testID="desk-settings-devices-error"
            role="alert"
            class="px-3 text-(--text-label) text-danger"
          >
            That didn't go through. The device or request may have changed, so check the list and
            try again.
          </Text>
        ) : null
      }

      <Each of={unconfirmed()} key={(device) => device.id}>
        {(device) => (
          <Notice
            testID={`new-device-${device().id}`}
            kind={device().kind}
            tone="accent"
            title={`${deviceName(device())} just connected to this computer through your account`}
            detail="If it wasn't you, revoke it now. It loses access right away"
          >
            <Button
              variant="ghost"
              size="sm"
              label="That's me"
              accessibilityLabel={`${deviceName(device())} is my device`}
              disabled={busy()}
              onPress={() => void decide(() => source.confirm(device().id))}
            />
            <Button
              variant="secondary"
              size="sm"
              label="Not me, revoke"
              accessibilityLabel={`Not me, revoke ${deviceName(device())}`}
              disabled={busy()}
              onPress={() => void decide(() => source.revokeNow(device().id))}
            />
          </Notice>
        )}
      </Each>

      <Each of={data()?.approvals ?? []} key={(request) => request.deviceId}>
        {(request) => (
          <ApprovalNotice
            request={request}
            nowMs={readAtMs}
            busy={busy}
            onDeny={() => void decide(() => source.deny(request().deviceId))}
            onApprove={() => {
              const { deviceId, code, expiresAtMs } = request();
              void decide(() => source.approve(deviceId, code, expiresAtMs));
            }}
          />
        )}
      </Each>

      {() => {
        if (data()) return null;
        return readFailed() ? (
          <Group>
            <View role="alert" class="px-3 py-2.5 flex-row items-center justify-between gap-3">
              <View class="flex-1 flex-col gap-0.5">
                <Text class="text-(--text-body) text-danger">
                  Couldn't read this computer's devices
                </Text>
                <Text class="text-(--text-label) text-fg-muted">
                  Sigo's background service didn't respond
                </Text>
              </View>
              <Button
                testID="desk-settings-devices-retry"
                size="sm"
                label="Try again"
                onPress={() => void refresh()}
              />
            </View>
          </Group>
        ) : (
          <View
            role="status"
            accessibilityLabel="Loading devices"
            class="h-[62px] rounded-(--radius-card) bg-fill-faint"
          />
        );
      }}

      {() =>
        data() ? (
          <>
            <Group>
              {() =>
                data()?.devices.length === 0 ? (
                  <Text class="px-3 py-2.5 text-(--text-label) text-fg-muted">
                    No devices can access this computer yet. Phones and browsers signed in to your
                    account show up here once they open it.
                  </Text>
                ) : null
              }
              <Each of={data()?.devices ?? []} key={(device) => device.id}>
                {(device) => (
                  <DeviceRow
                    device={device}
                    nowMs={readAtMs}
                    busy={busy}
                    onRevoke={() =>
                      void decide(() => source.revoke(device().id, deviceName(device())), true)
                    }
                  />
                )}
              </Each>
              {() =>
                (data()?.revoked.length ?? 0) > 0 ? (
                  <Text class="px-3 pt-3 pb-1 text-(--text-label) text-fg-subtle">
                    {`Revoked or denied (${data()?.revoked.length ?? 0}). Your account can't authorize them again; restore one you revoked by mistake.`}
                  </Text>
                ) : null
              }
              <Each of={data()?.revoked ?? []} key={(device) => device.id}>
                {(device) => (
                  <RevokedRow
                    device={device}
                    busy={busy}
                    onRestore={() => void decide(() => source.restore(device().id))}
                  />
                )}
              </Each>
            </Group>
            <Group>
              <View class="px-3 py-2.5 flex-row items-center justify-between gap-3">
                <View class="flex-1 flex-col gap-0.5">
                  <Text class="text-(--text-body) text-fg select-none">
                    Ask before a new device connects
                  </Text>
                  <Text class="text-(--text-label) text-fg-muted select-none">
                    {data()?.askBeforeConnecting
                      ? "A new device shows a code. It connects after you approve it here"
                      : "Off: any device signed in to your account connects right away"}
                  </Text>
                </View>
                <Switch
                  testID="desk-settings-devices-ask"
                  label="Ask before a new device connects"
                  checked={data()?.askBeforeConnecting ?? false}
                  disabled={busy()}
                  onChange={(ask) => void decide(() => source.setAskBeforeConnecting(ask))}
                />
              </View>
            </Group>
          </>
        ) : null
      }
    </View>
  );
}

function Group(props: { readonly children?: JSX.Element }) {
  return (
    <View class="rounded-(--radius-card) bg-surface-card border border-line-hair flex-col">
      {props.children}
    </View>
  );
}

function Notice(props: {
  readonly testID: string;
  readonly kind: string | null | undefined;
  readonly tone: IconTone;
  readonly title: string;
  readonly detail: JSX.Element;
  readonly children?: JSX.Element;
}) {
  return (
    <View
      testID={props.testID}
      role="status"
      class="rounded-(--radius-card) bg-fill-faint border border-line-hair px-3 py-3 flex-row items-center gap-3"
    >
      <Icon name={deviceIcon(props.kind)} size="sm" tone={props.tone} />
      <View class="flex-1 flex-col gap-0.5">
        <Text class="text-(--text-body) font-semibold text-fg">{props.title}</Text>
        <Text class="text-(--text-label) text-fg-muted">{props.detail}</Text>
      </View>
      {props.children}
    </View>
  );
}

function ApprovalNotice(props: {
  readonly request: Accessor<OwnerDeviceApproval>;
  readonly nowMs: Accessor<number>;
  readonly busy: Accessor<boolean>;
  readonly onDeny: () => void;
  readonly onApprove: () => void;
}) {
  const name = () => deviceName(props.request());
  return (
    <Notice
      testID={`device-approval-${props.request().deviceId}`}
      kind={props.request().kind}
      tone="attention"
      title={`${name()} requests access`}
      detail={
        <>
          {`Check the code on the ${deviceNoun(props.request().kind)}: `}
          <Text class="font-mono text-fg">{props.request().code}</Text>
          {` · expires in ${minutesLeft(props.request().expiresAtMs, props.nowMs())} min`}
        </>
      }
    >
      <Button
        variant="secondary"
        size="sm"
        label="Deny"
        accessibilityLabel={`Deny ${name()}`}
        disabled={props.busy()}
        onPress={props.onDeny}
      />
      <Button
        variant="primary"
        size="sm"
        label="Approve"
        accessibilityLabel={`Approve ${name()} with code ${props.request().code}`}
        disabled={props.busy()}
        onPress={props.onApprove}
      />
    </Notice>
  );
}

function DeviceRow(props: {
  readonly device: Accessor<OwnerDevice>;
  readonly nowMs: Accessor<number>;
  readonly busy: Accessor<boolean>;
  readonly onRevoke: () => void;
}) {
  const name = () => deviceName(props.device());
  return (
    <View
      testID={`device-${props.device().id}`}
      accessibilityLabel={name()}
      class="px-3 py-2.5 flex-row items-center gap-3"
    >
      <Icon name={deviceIcon(props.device().kind)} size="sm" tone="muted" />
      <View class="flex-1 flex-col gap-0.5">
        <Text class="text-(--text-body) text-fg">{name()}</Text>
        <View class="flex-row items-center gap-1.5">
          <View
            class={`w-[7px] h-[7px] shrink-0 rounded-(--radius-capsule) ${props.device().online ? "bg-status-done" : "bg-fg-subtle"}`}
          />
          <Text class="text-(--text-label) text-fg-muted">
            {deviceLine(props.device(), props.nowMs())}
          </Text>
        </View>
      </View>
      <Button
        variant="ghost"
        size="sm"
        label="Revoke…"
        accessibilityLabel={`Revoke ${name()}`}
        disabled={props.busy()}
        onPress={props.onRevoke}
      />
    </View>
  );
}

function RevokedRow(props: {
  readonly device: Accessor<RevokedOwnerDevice>;
  readonly busy: Accessor<boolean>;
  readonly onRestore: () => void;
}) {
  const shortId = () => props.device().id.slice(0, SHORT_ID_LENGTH);
  return (
    <View
      testID={`revoked-device-${props.device().id}`}
      accessibilityLabel={shortId()}
      class="px-3 py-2.5 flex-row items-center gap-3"
    >
      <View class="flex-1 flex-col gap-0.5">
        <Text class="font-mono text-(--text-body) text-fg">{shortId()}</Text>
        <Text class="text-(--text-label) text-fg-muted">
          {`Revoked ${shortDay(props.device().revokedAtMs)}`}
        </Text>
      </View>
      <Button
        variant="secondary"
        size="sm"
        label="Restore"
        accessibilityLabel={`Restore ${shortId()}`}
        disabled={props.busy()}
        onPress={props.onRestore}
      />
    </View>
  );
}
