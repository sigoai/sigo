import { type Accessor, computed, type NotificationPermission, signal, untracked, View } from "nsh";
import {
  type CommandIssue,
  type ComputerSnapshot,
  SigoComputer,
  type UpdaterSnapshot,
} from "sigo-native";

import { ComputerServiceCard } from "../computer/index.ts";
import {
  Dialog,
  DialogBody,
  SettingsButton,
  SettingsField,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "../ui/index.ts";
import { setDownloadsByItself } from "../updater/update-actions.ts";
import { UpdateStatusRow } from "../updater/UpdateStatusRow.tsx";
import { asksBeforeClosing, setAsksBeforeClosing } from "../workbench/chrome/closing-settings.ts";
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
        <SettingsRow title="Ask before closing an agent at work">
          <SettingsSwitch
            testID="desk-settings-general-ask-close"
            accessibilityLabel="Ask before closing an agent at work"
            checked={asksBeforeClosing()}
            onChange={setAsksBeforeClosing}
          />
        </SettingsRow>
        {props.updaterSnapshot ? <UpdateStatusRow updater={props.updaterSnapshot} /> : null}
        {props.computerSnapshot ? <CommandIssueRow snapshot={props.computerSnapshot} /> : null}
        <AdvancedRows {...props} />
      </SettingsSection>
    </View>
  );
}

const COMMAND_ISSUES: Readonly<Record<Exclude<CommandIssue, "none">, string>> = {
  occupied: "Another program named sigo is in ~/.local/bin. Move it, then try again.",
  missing: "Check that Sigo can write to ~/.local/bin, then try again.",
};

/** Sigo installs its command by itself, so only a command that is not there has a row (ADR-0125). */
function CommandIssueRow(props: { readonly snapshot: Accessor<ComputerSnapshot> }) {
  const issue = computed(() => props.snapshot().commandIssue);
  return (
    <>
      {() => {
        const current = issue();
        if (current === "none") return null;
        return (
          <SettingsRow
            testID="desk-settings-general-command"
            title="The sigo command is not installed"
            description={COMMAND_ISSUES[current]}
          >
            <SettingsButton
              testID="desk-settings-general-command-retry"
              variant="fix"
              label="Try again"
              disabled={props.snapshot().actionInFlight}
              onPress={() => void SigoComputer.installCommand()}
            />
          </SettingsRow>
        );
      }}
    </>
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
              onChange={setDownloadsByItself}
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
      size="question"
      role="alertdialog"
      closeOnEscape
      accessibilityLabel="Remove Sigo from this computer?"
      testID="desk-settings-remove-dialog"
      onOpenChange={({ open }) => {
        if (!open) props.onClose();
      }}
    >
      <DialogBody
        title="Remove Sigo from this computer?"
        description="It stops running in the background, and your other devices can't reach this computer any more. You can then delete the app."
        cancel={{ onPress: () => props.onClose() }}
        action={{
          testID: "desk-settings-remove-confirm",
          tone: "danger",
          label: "Remove Sigo",
          onPress: () => {
            void SigoComputer.removeSigo();
            props.onClose();
          },
        }}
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
      size="question"
      closeOnEscape
      accessibilityLabel="Choose core"
      testID="desk-settings-core-dialog"
      onOpenChange={({ open }) => {
        if (!open) props.onClose();
      }}
    >
      <DialogBody
        title="Choose core"
        cancel={{ disabled: busy(), onPress: () => props.onClose() }}
        action={{
          label: "Choose core",
          waiting: !socket().trim(),
          disabled: busy(),
          onPress: () => void choose(),
        }}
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
      </DialogBody>
    </Dialog>
  );
}
