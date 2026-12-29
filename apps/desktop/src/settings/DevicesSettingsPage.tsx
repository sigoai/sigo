import { type Accessor, computed, signal, Text, View } from "nsh";
import {
  type ComputersSnapshot,
  type OwnerDevice,
  type OwnerDeviceApproval,
  type RevokedOwnerDevice,
  SigoDevices,
  type SigoDevicesModule,
  type WaitingDeviceVm,
  type WaitingSliceVm,
} from "sigo-native";

import { waitingDevices } from "../inbox/request-card.ts";
import {
  Icon,
  SettingsButton,
  SettingsLoading,
  SettingsMenuButton,
  SettingsNotice,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "../ui/index.ts";
import { type ComputerActions, ComputersGroup } from "./ComputersGroup.tsx";
import { LinkComputerDialog } from "./LinkComputerDialog.tsx";
import {
  deviceIcon,
  deviceName,
  deviceOrigin,
  deviceState,
  shortDay,
} from "./owner-devices-format.ts";
import { createOwnerDevicesModel } from "./owner-devices-model.ts";
import { OwnerDecisionFailed } from "./OwnerDecisionFailed.tsx";
import type { DesktopSettingsSection } from "./settings-sections.ts";
import { SettingsPageFrame } from "./SettingsPageFrame.tsx";

/** Revocation keeps only the id, so its start identifies the row. */
const SHORT_ID_LENGTH = 12;

export interface DevicesSettingsPageProps {
  readonly computers?: Accessor<ComputersSnapshot>;
  /** Everything that waits, for the new devices of the other computers. */
  readonly waiting?: Accessor<WaitingSliceVm>;
  /** False while the Settings window is closed, which pauses refreshing. */
  readonly windowOpen?: Accessor<boolean>;
  readonly onNavigateSection?: (section: DesktopSettingsSection) => void;
  /** Replaced by fixtures; the Host daemon on this computer otherwise. */
  readonly source?: SigoDevicesModule;
  readonly computerActions?: ComputerActions;
}

/**
 * Your computers, and the phones and browsers that can open this one (`DeskDevices.dc.html`,
 * Decision 0167). A page inside Account; what you revoked is a page inside this one.
 */
export function DevicesSettingsPage(props: DevicesSettingsPageProps) {
  const source = props.source ?? SigoDevices;
  const { data, readAtMs, readFailed, actionFailed, busy, refresh, decide } =
    createOwnerDevicesModel(source, () => props.windowOpen?.() ?? true);
  // Those of this computer come with its own list.
  const elsewhere = computed(() => {
    const here = props.computers?.().computers.find(({ isSelf }) => isSelf)?.environmentId;
    return waitingDevices(props.waiting?.()).filter(
      ({ environmentId }) => here !== undefined && environmentId !== here,
    );
  });
  const linking = signal(false);
  const openedRevoked = signal(false);
  const revokedCount = computed(() => data()?.revoked.length ?? 0);
  const onRevoked = computed(() => openedRevoked() && revokedCount() > 0);

  return (
    <>
      {() => (onRevoked() ? revokedPage() : devicesPage())}
      {() => (linking() ? <LinkComputerDialog onClose={() => linking.set(false)} /> : null)}
    </>
  );

  function devicesPage() {
    return (
      <SettingsPageFrame
        title="Devices"
        backLabel="Back to Account"
        onBack={() => props.onNavigateSection?.("account")}
        action={
          <View class="flex-row items-center gap-1.5">
            <SettingsButton
              inset
              testID="desk-settings-devices-add-phone"
              icon="plus"
              label="Add phone"
              onPress={() => props.onNavigateSection?.("add-phone")}
            />
            <SettingsMenuButton
              testID="desk-settings-devices-more"
              menuId="desk-settings-devices-more"
              accessibilityLabel="More"
              items={() => [
                {
                  id: "link-computer",
                  label: "Link a computer with a code…",
                  onSelect: () => linking.set(true),
                },
              ]}
            />
          </View>
        }
      >
        <View testID="desk-settings-page-devices" class="flex-col gap-[26px]">
          <OwnerDecisionFailed failed={actionFailed} />
          <Each of={data()?.approvals ?? []} key={(request) => request.deviceId}>
            {(request) => (
              <ApprovalNotice
                request={request}
                approve={({ deviceId, code, expiresAtMs }) =>
                  source.approve(deviceId, code, expiresAtMs)
                }
                deny={({ deviceId }) => source.deny(deviceId)}
              />
            )}
          </Each>
          <Each of={elsewhere()} key={(one) => `${one.environmentId}:${one.deviceId}`}>
            {(request) => (
              <ApprovalNotice
                request={request}
                computer={() => request().computerName}
                approve={({ deviceId, code, expiresAtMs }) =>
                  source.approveOn(request().environmentId, deviceId, code, expiresAtMs)
                }
                deny={({ deviceId }) => source.denyOn(request().environmentId, deviceId)}
              />
            )}
          </Each>
          {props.computers ? (
            <ComputersGroup
              computers={props.computers}
              nowMs={readAtMs}
              {...(props.computerActions ? { actions: props.computerActions } : {})}
            />
          ) : null}
          {() => {
            if (data()) return devicesGroups();
            return readFailed() ? (
              <SettingsNotice
                role="alert"
                title="Couldn't read this computer's devices"
                description="Sigo's background service didn't answer"
              >
                <SettingsButton
                  testID="desk-settings-devices-retry"
                  inset
                  variant="fix"
                  label="Try again"
                  onPress={() => void refresh()}
                />
              </SettingsNotice>
            ) : (
              <SettingsLoading label="Loading devices" />
            );
          }}
        </View>
      </SettingsPageFrame>
    );
  }

  function devicesGroups() {
    return (
      <>
        <SettingsSection testID="desk-settings-devices" title="Phones and browsers">
          {() =>
            data()?.devices.length === 0 ? (
              <SettingsRow title="None yet" description="Add your phone to use Sigo from there" />
            ) : null
          }
          <Each of={data()?.devices ?? []} key={(device) => device.id}>
            {(device) => <DeviceRow device={device} />}
          </Each>
          {() =>
            revokedCount() > 0 ? (
              <SettingsRow
                testID="desk-settings-devices-revoked"
                title="Revoked"
                value={String(revokedCount())}
                chevron="page"
                onPress={() => openedRevoked.set(true)}
              />
            ) : null
          }
        </SettingsSection>
        <SettingsSection>
          <SettingsRow title="Ask before a new device connects">
            <SettingsSwitch
              testID="desk-settings-devices-ask"
              accessibilityLabel="Ask before a new device connects"
              checked={data()?.askBeforeConnecting ?? false}
              disabled={busy()}
              onChange={(ask) => void decide(() => source.setAskBeforeConnecting(ask))}
            />
          </SettingsRow>
        </SettingsSection>
      </>
    );
  }

  function revokedPage() {
    return (
      <SettingsPageFrame
        title="Revoked"
        backLabel="Back to Devices"
        onBack={() => openedRevoked.set(false)}
      >
        <View testID="desk-settings-page-revoked" class="flex-col gap-[26px]">
          <OwnerDecisionFailed failed={actionFailed} />
          <SettingsSection>
            <Each of={data()?.revoked ?? []} key={(device) => device.id}>
              {(device) => <RevokedRow device={device} />}
            </Each>
          </SettingsSection>
        </View>
      </SettingsPageFrame>
    );
  }

  function ApprovalNotice<Request extends OwnerDeviceApproval | WaitingDeviceVm>(notice: {
    readonly request: Accessor<Request>;
    /** The computer it wants to use, when that is not this one. */
    readonly computer?: Accessor<string>;
    readonly approve: (request: Request) => Promise<boolean>;
    readonly deny: (request: Request) => Promise<boolean>;
  }) {
    const name = () => deviceName(notice.request());
    const place = () => (notice.computer ? ` to ${notice.computer()}` : "");
    return (
      <SettingsNotice
        testID={`device-approval-${notice.request().deviceId}`}
        title={`${name()} wants to connect${place()}`}
        description={
          <>
            {"Its screen should show "}
            <Text class="font-mono">{notice.request().code}</Text>
          </>
        }
      >
        <SettingsButton
          inset
          label="Deny"
          accessibilityLabel={`Deny ${name()}${place()}`}
          disabled={busy()}
          onPress={() => void decide(() => notice.deny(notice.request()))}
        />
        <SettingsButton
          variant="primary"
          label="Approve"
          accessibilityLabel={`Approve ${name()}${place()} with code ${notice.request().code}`}
          disabled={busy()}
          onPress={() => void decide(() => notice.approve(notice.request()))}
        />
      </SettingsNotice>
    );
  }

  function DeviceRow(row: { readonly device: Accessor<OwnerDevice> }) {
    const name = () => deviceName(row.device());
    return (
      <SettingsRow
        testID={`device-${row.device().id}`}
        mark={<Icon name={deviceIcon(row.device().kind)} size="sm" tone="subtle" />}
        title={name()}
        value={deviceState(row.device(), readAtMs())}
      >
        <SettingsMenuButton
          testID={`device-more-${row.device().id}`}
          menuId="desk-settings-device"
          accessibilityLabel={`More for ${name()}`}
          disabled={busy()}
          items={() => [
            { id: "origin", label: deviceOrigin(row.device()), disabled: true },
            { type: "separator" },
            {
              id: "revoke",
              label: "Revoke…",
              onSelect: () => void decide(() => source.revoke(row.device().id, name()), true),
            },
          ]}
        />
      </SettingsRow>
    );
  }

  function RevokedRow(row: { readonly device: Accessor<RevokedOwnerDevice> }) {
    const shortId = () => row.device().id.slice(0, SHORT_ID_LENGTH);
    return (
      <SettingsRow
        testID={`revoked-device-${row.device().id}`}
        title={shortId()}
        value={shortDay(row.device().revokedAtMs)}
      >
        <SettingsButton
          label="Restore"
          accessibilityLabel={`Restore ${shortId()}`}
          disabled={busy()}
          onPress={() => void decide(() => source.restore(row.device().id))}
        />
      </SettingsRow>
    );
  }
}
