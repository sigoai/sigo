import type { Accessor } from "nsh";
import type { SidebarBotItemSliceVm } from "sigo-native";

import { BotMark, Dialog, DialogBody, SettingsRow, SettingsSection } from "../ui/index.ts";
import { type ConnectionRowData, disconnectText, LEVEL_LABELS } from "./connectors-model.ts";
import { UNKNOWN_BOT } from "./ConnectorsComputerSection.tsx";

/** Ends a sign-in for every Bot, after naming them (rule D10). There is no `Undo`. */
export function DisconnectConnectorDialog(props: {
  readonly row: ConnectionRowData;
  readonly computerName: string;
  readonly botOf: (botId: string) => SidebarBotItemSliceVm | undefined;
  readonly busy: Accessor<boolean>;
  readonly problem: Accessor<string>;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  const { row } = props;
  const title = `Disconnect ${row.name}?`;
  return (
    <Dialog
      open
      size="question"
      role="alertdialog"
      closeOnEscape
      accessibilityLabel={title}
      testID="desk-settings-disconnect"
      onOpenChange={({ open }) => {
        if (!open) props.onCancel();
      }}
    >
      <DialogBody
        title={title}
        description={disconnectText(row, props.computerName)}
        problem={props.problem() || undefined}
        problemTestID="desk-settings-disconnect-problem"
        cancel={{ testID: "desk-settings-disconnect-cancel", onPress: props.onCancel }}
        action={{
          testID: "desk-settings-disconnect-confirm",
          tone: "danger",
          label: "Disconnect",
          busy: props.busy() ? "Disconnecting…" : undefined,
          onPress: props.onConfirm,
        }}
      >
        {row.uses.length > 0 ? (
          <SettingsSection testID="desk-settings-disconnect-bots">
            {row.uses.map(({ botId, level }) => {
              const bot = props.botOf(botId);
              return (
                <SettingsRow
                  dense
                  mark={bot ? <BotMark seed={bot.avatarSeed} tone={bot.avatarTone} /> : null}
                  title={bot?.name ?? UNKNOWN_BOT}
                  value={LEVEL_LABELS[level]}
                />
              );
            })}
          </SettingsSection>
        ) : null}
      </DialogBody>
    </Dialog>
  );
}
