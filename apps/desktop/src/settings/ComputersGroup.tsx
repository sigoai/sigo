import { type Accessor, computed, signal } from "nsh";
import {
  type ComputerEntrySnapshot,
  type ComputersSnapshot,
  SigoComputers,
  type SigoComputersModule,
} from "sigo-native";

import {
  Dialog,
  DialogBody,
  Icon,
  SettingsButton,
  SettingsMenuButton,
  SettingsRow,
  SettingsSection,
} from "../ui/index.ts";
import { ComputerConflictNotice } from "./ComputerConflictNotice.tsx";
import { computerState, linkedComputers } from "./owner-devices-format.ts";

export type ComputerActions = Pick<
  SigoComputersModule,
  | "refresh"
  | "retryComputer"
  | "requestRemoveComputer"
  | "confirmRemoveComputer"
  | "takeAccountPlace"
>;

export interface ComputersGroupProps {
  readonly computers: Accessor<ComputersSnapshot>;
  readonly nowMs: Accessor<number>;
  /** Replaced by fixtures. */
  readonly actions?: ComputerActions;
}

/**
 * Every computer linked to your account, with development instances in a group of their own (decision 0190). Only one that
 * is offline can be removed.
 */
export function ComputersGroup(props: ComputersGroupProps) {
  const actions = props.actions ?? SigoComputers;
  const removing = signal<ComputerEntrySnapshot | undefined>(undefined);
  const linked = computed(() => linkedComputers(props.computers()));
  const development = computed(() => linked().filter((computer) => computer.development));
  const quota = () => {
    const { quota: most } = props.computers();
    return most > 0 ? `${linked().length} of ${most}` : String(linked().length);
  };
  const row = (computer: Accessor<ComputerEntrySnapshot>) => (
    <ComputerRow
      computer={computer}
      nowMs={props.nowMs}
      actions={actions}
      onRemove={(entry) => removing.set(entry)}
    />
  );
  actions.refresh().catch(() => {
    // The last known list stays.
  });

  return (
    <>
      <ComputerConflictNotice computers={props.computers} actions={actions} />
      <SettingsSection testID="desktop-computers-list" title="Computers" value={quota()}>
        <Each
          of={linked().filter((computer) => !computer.development)}
          key={(computer) => computer.environmentId}
        >
          {row}
        </Each>
      </SettingsSection>
      {() =>
        development().length > 0 ? (
          <SettingsSection testID="desktop-development-list" title="Development">
            <Each of={development()} key={(computer) => computer.environmentId}>
              {row}
            </Each>
          </SettingsSection>
        ) : null
      }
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

function ComputerRow(props: {
  readonly computer: Accessor<ComputerEntrySnapshot>;
  readonly nowMs: Accessor<number>;
  readonly actions: ComputerActions;
  readonly onRemove: (computer: ComputerEntrySnapshot) => void;
}) {
  return (
    <SettingsRow
      testID={`computer-row-${props.computer().environmentId}`}
      mark={<Icon name="laptop" size="sm" tone="subtle" />}
      title={props.computer().name}
      value={computerState(props.computer(), props.nowMs())}
      description={
        props.computer().status === "pending_approval"
          ? `Approve this computer there. The code is ${props.computer().verificationCode}`
          : props.computer().status === "refused"
            ? "It doesn't let this computer in"
            : undefined
      }
      tone={props.computer().status === "refused" ? "danger" : "attention"}
    >
      {() =>
        props.computer().status === "refused" ? (
          <SettingsButton
            testID={`computer-retry-${props.computer().environmentId}`}
            variant="fix"
            label="Try again"
            accessibilityLabel={`Try ${props.computer().name} again`}
            onPress={() => {
              props.actions.retryComputer(props.computer().environmentId).catch(() => {
                // The row keeps saying that it was refused.
              });
            }}
          />
        ) : null
      }
      {() =>
        props.computer().actions.canRemove ? (
          <SettingsMenuButton
            testID={`computer-more-${props.computer().environmentId}`}
            menuId="desk-settings-computer"
            accessibilityLabel={`More for ${props.computer().name}`}
            items={() => [
              { id: "remove", label: "Remove…", onSelect: () => props.onRemove(props.computer()) },
            ]}
          />
        ) : null
      }
    </SettingsRow>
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
      const now = linkedComputers(list).find((entry) => entry.environmentId === environmentId);
      if (!now) return undefined;
      if (now.generation !== generation || !now.actions.canRemove) {
        return `${name} signed in again just now. Close this and check the list`;
      }
    }
    return "Couldn't remove it. Check your network, then try again";
  }

  const title = `Remove ${props.computer.name}?`;
  return (
    <Dialog
      open
      size="question"
      role="alertdialog"
      closeOnEscape
      accessibilityLabel={title}
      testID="desktop-computer-remove-dialog"
      onOpenChange={({ open }) => {
        if (!open) props.onClose();
      }}
    >
      <DialogBody
        title={title}
        description="To add it back, sign in on that computer again."
        problem={problem() || undefined}
        problemTestID="desktop-computer-remove-error"
        cancel={{ testID: "desktop-computer-remove-cancel", onPress: () => props.onClose() }}
        action={{
          testID: "desktop-computer-remove-confirm",
          tone: "danger",
          label: "Remove",
          busy: busy() ? "Removing…" : undefined,
          onPress: () => void remove(),
        }}
      />
    </Dialog>
  );
}
