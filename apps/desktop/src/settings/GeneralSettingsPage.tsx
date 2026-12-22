import { type Accessor, type NotificationPermission, signal, untracked, View } from "nsh";
import {
  type ComputerSnapshot,
  SigoComputer,
  SigoUpdater,
  type UpdaterSnapshot,
} from "sigo-native";

import { ComputerServiceCard } from "../computer/index.ts";
import {
  Dialog,
  SettingsButton,
  SettingsDialogBody,
  SettingsField,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "../ui/index.ts";
import { UpdateStatusRow } from "../updater/UpdatePrompts.tsx";
import { NotificationSettingsSection } from "./NotificationSettingsSection.tsx";

export interface GeneralSettingsPageProps {
  readonly computerSnapshot?: Accessor<ComputerSnapshot>;
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot>;
  /** Fixtures name these. The app asks macOS, and opens Advanced when the local core is down. */
  readonly notificationPermission?: Accessor<NotificationPermission>;
  readonly advancedOpen?: boolean;
}

/** General (`DeskSettingsGeneral.dc.html`, Decision 0167). Changes apply at once. */
export function GeneralSettingsPage(props: GeneralSettingsPageProps) {
  if (props.computerSnapshot) {
    void SigoComputer.refresh().catch(() => {
      // The existing snapshot stays visible while diagnostics are unavailable.
    });
  }
  return (
    <View testID="desk-settings-page-general" class="flex-col gap-[26px]">
      {props.computerSnapshot ? (
        <ComputerServiceCard
          snapshot={props.computerSnapshot}
          {...(props.updaterSnapshot ? { updaterSnapshot: props.updaterSnapshot } : {})}
        />
      ) : null}
      <NotificationSettingsSection
        {...(props.notificationPermission ? { permission: props.notificationPermission } : {})}
      />
      <SettingsSection>
        {() => (props.updaterSnapshot ? <UpdateStatusRow snap={props.updaterSnapshot()} /> : null)}
        <AdvancedRows {...props} />
      </SettingsSection>
    </View>
  );
}

/** What people rarely change. It opens by itself only when the local core is the problem. */
function AdvancedRows(props: GeneralSettingsPageProps) {
  const coreConnected = () => props.computerSnapshot?.().corePhase === "connected";
  const open = signal(props.advancedOpen ?? !untracked(coreConnected));
  const choosingCore = signal(false);
  const removing = signal(false);

  const rows = () => (
    <>
      {() =>
        props.updaterSnapshot ? (
          <SettingsRow title="Download updates automatically">
            <SettingsSwitch
              testID="desktop-updater-auto-toggle"
              checked={props.updaterSnapshot().autoCheck}
              accessibilityLabel="Download updates automatically"
              onChange={(enabled) => void SigoUpdater.setAutoCheckPreference(enabled)}
            />
          </SettingsRow>
        ) : null
      }
      {() => (
        <SettingsRow
          title="Local core"
          description={coreConnected() ? undefined : "Not responding"}
          tone="attention"
        >
          <SettingsButton
            testID="desk-settings-general-choose-core"
            label={coreConnected() ? "Change…" : "Choose…"}
            onPress={() => choosingCore.set(true)}
          />
          {coreConnected() ? null : (
            <SettingsButton
              variant="fix"
              label="Find again"
              onPress={() => void SigoComputer.retry()}
            />
          )}
        </SettingsRow>
      )}
      <SettingsRow title="Remove Sigo from this computer">
        <SettingsButton
          testID="desk-settings-general-remove-sigo"
          label="Remove…"
          accessibilityLabel="Remove Sigo from this computer"
          onPress={() => removing.set(true)}
        />
      </SettingsRow>
    </>
  );

  return (
    <>
      {() => (
        <SettingsRow
          testID="desk-settings-general-advanced"
          title="Advanced"
          chevron={open() ? "open" : "closed"}
          onPress={() => open.set(!open())}
        />
      )}
      {() => (open() ? rows() : null)}
      {() =>
        choosingCore() ? (
          <ChooseCoreDialog
            socket={props.computerSnapshot?.().coreSocket ?? ""}
            onClose={() => choosingCore.set(false)}
          />
        ) : null
      }
      {() => (removing() ? <RemoveSigoDialog onClose={() => removing.set(false)} /> : null)}
    </>
  );
}

function RemoveSigoDialog(props: { readonly onClose: () => void }) {
  return (
    <Dialog
      open
      size="confirm"
      role="alertdialog"
      closeOnEscape
      accessibilityLabel="Remove Sigo from this computer?"
      testID="desk-settings-remove-dialog"
      onOpenChange={({ open }) => {
        if (!open) props.onClose();
      }}
    >
      <SettingsDialogBody
        title="Remove Sigo from this computer?"
        description="It stops running in the background, and your other devices can't reach this computer any more. You can then delete the app."
        actions={
          <>
            <SettingsButton inset label="Cancel" onPress={() => props.onClose()} />
            <SettingsButton
              testID="desk-settings-remove-confirm"
              variant="danger"
              label="Remove Sigo"
              onPress={() => {
                void SigoComputer.removeSigo();
                props.onClose();
              }}
            />
          </>
        }
      />
    </Dialog>
  );
}

function ChooseCoreDialog(props: { readonly socket: string; readonly onClose: () => void }) {
  const socket = signal(props.socket);
  const error = signal("");
  const busy = signal(false);

  async function choose() {
    if (busy() || !socket().trim()) return;
    busy.set(true);
    error.set("");
    try {
      await SigoComputer.selectCore(socket().trim());
      props.onClose();
    } catch (reason) {
      error.set(String(reason));
    } finally {
      busy.set(false);
    }
  }

  return (
    <Dialog
      open
      size="confirm"
      closeOnEscape
      accessibilityLabel="Choose core"
      testID="desk-settings-core-dialog"
      onOpenChange={({ open }) => {
        if (!open) props.onClose();
      }}
    >
      <SettingsDialogBody
        title="Choose core"
        actions={
          <>
            <SettingsButton
              inset
              label="Cancel"
              disabled={busy()}
              onPress={() => props.onClose()}
            />
            <SettingsButton
              variant="primary"
              label="Choose core"
              disabled={busy() || !socket().trim()}
              onPress={() => void choose()}
            />
          </>
        }
      >
        <SettingsField label="Core socket path" error={error()}>
          <SettingsInput
            testID="desk-settings-general-core-path"
            mono
            value={socket()}
            autoCorrect={false}
            accessibilityLabel="Core socket path"
            onChange={({ value }) => socket.set(value)}
          />
        </SettingsField>
      </SettingsDialogBody>
    </Dialog>
  );
}
