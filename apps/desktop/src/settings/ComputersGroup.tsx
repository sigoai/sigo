import { type Accessor, signal, Text } from "nsh";
import {
  type ComputerEntrySnapshot,
  type ComputersSnapshot,
  SigoComputers,
  type SigoComputersModule,
} from "sigo-native";

import {
  Dialog,
  Icon,
  SettingsButton,
  SettingsDialogBody,
  SettingsMenuButton,
  SettingsRow,
  SettingsSection,
} from "../ui/index.ts";
import { computerState } from "./owner-devices-format.ts";

export type ComputerActions = Pick<
  SigoComputersModule,
  "refresh" | "retryComputer" | "requestRemoveComputer" | "confirmRemoveComputer"
>;

export interface ComputersGroupProps {
  readonly computers: Accessor<ComputersSnapshot>;
  readonly nowMs: Accessor<number>;
  /** Replaced by fixtures. */
  readonly actions?: ComputerActions;
}

/** Every computer linked to your account. Only one that is offline can be removed. */
export function ComputersGroup(props: ComputersGroupProps) {
  const actions = props.actions ?? SigoComputers;
  const removing = signal<ComputerEntrySnapshot | undefined>(undefined);
  const quota = () => {
    const { computers, quota: most } = props.computers();
    return most > 0 ? `${computers.length} of ${most}` : String(computers.length);
  };
  actions.refresh().catch(() => {
    // The last known list stays.
  });

  return (
    <>
      <SettingsSection testID="desktop-computers-list" title="Computers" value={quota()}>
        <Each of={props.computers().computers} key={(computer) => computer.environmentId}>
          {(computer) => (
            <SettingsRow
              testID={`computer-row-${computer().environmentId}`}
              mark={<Icon name="laptop" size="sm" tone="subtle" />}
              title={computer().name}
              value={computerState(computer(), props.nowMs())}
              description={
                computer().status === "pending_approval"
                  ? `Approve this computer there. The code is ${computer().verificationCode}`
                  : computer().status === "refused"
                    ? "It doesn't let this computer in"
                    : undefined
              }
              tone={computer().status === "refused" ? "danger" : "attention"}
            >
              {() =>
                computer().status === "refused" ? (
                  <SettingsButton
                    testID={`computer-retry-${computer().environmentId}`}
                    variant="fix"
                    label="Try again"
                    accessibilityLabel={`Try ${computer().name} again`}
                    onPress={() => {
                      actions.retryComputer(computer().environmentId).catch(() => {
                        // The row keeps saying that it was refused.
                      });
                    }}
                  />
                ) : null
              }
              {() =>
                computer().canRemove ? (
                  <SettingsMenuButton
                    testID={`computer-more-${computer().environmentId}`}
                    menuId="desk-settings-computer"
                    accessibilityLabel={`More for ${computer().name}`}
                    items={() => [
                      { id: "remove", label: "Remove…", onSelect: () => removing.set(computer()) },
                    ]}
                  />
                ) : null
              }
            </SettingsRow>
          )}
        </Each>
      </SettingsSection>
      {() => {
        const computer = removing();
        return computer ? (
          <RemoveComputerDialog
            computer={computer}
            actions={actions}
            onClose={() => removing.set(undefined)}
          />
        ) : null;
      }}
    </>
  );
}

function RemoveComputerDialog(props: {
  readonly computer: ComputerEntrySnapshot;
  readonly actions: ComputerActions;
  readonly onClose: () => void;
}) {
  const busy = signal(false);
  const problem = signal("");

  async function remove() {
    const { environmentId } = props.computer;
    busy.set(true);
    problem.set("");
    try {
      await props.actions.requestRemoveComputer(environmentId);
      await props.actions.confirmRemoveComputer(environmentId);
      props.onClose();
    } catch (error) {
      const left = await explain(error);
      if (left === undefined) props.onClose();
      else problem.set(left);
    } finally {
      busy.set(false);
    }
  }

  /** Reads the list again to tell a computer that came back from a failed request. */
  async function explain(error: unknown): Promise<string | undefined> {
    const { environmentId, generation, name } = props.computer;
    // A stable Service code, the only part of the message that is read.
    if (error instanceof Error && error.message.includes("unlink_pending")) {
      return `Sigo is still disconnecting ${name}. Try again in a moment`;
    }
    const list = await props.actions.refresh().catch(() => undefined);
    if (list) {
      const now = list.computers.find((entry) => entry.environmentId === environmentId);
      if (!now) return undefined;
      if (now.generation !== generation || !now.canRemove) {
        return `${name} signed in again just now. Close this and check the list`;
      }
    }
    return "Couldn't remove it. Check your network, then try again";
  }

  const title = `Remove ${props.computer.name}?`;
  return (
    <Dialog
      open
      size="confirm"
      role="alertdialog"
      closeOnEscape
      accessibilityLabel={title}
      testID="desktop-computer-remove-dialog"
      onOpenChange={({ open }) => {
        if (!open) props.onClose();
      }}
    >
      <SettingsDialogBody
        title={title}
        description="To add it back, sign in on that computer again."
        actions={
          <>
            <SettingsButton
              inset
              testID="desktop-computer-remove-cancel"
              label="Cancel"
              onPress={() => props.onClose()}
            />
            <SettingsButton
              testID="desktop-computer-remove-confirm"
              variant="danger"
              label={busy() ? "Removing…" : "Remove"}
              disabled={busy()}
              onPress={() => void remove()}
            />
          </>
        }
      >
        {() =>
          problem() ? (
            <Text
              testID="desktop-computer-remove-error"
              role="alert"
              class="text-(--text-label) text-danger"
            >
              {problem()}
            </Text>
          ) : null
        }
      </SettingsDialogBody>
    </Dialog>
  );
}
