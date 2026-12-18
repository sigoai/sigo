import type { TerminalReference } from "@sigo/terminals/contract";
// Inbox degraded computer panel: no agent status reported, with direct terminal shortcuts.
import { StyleSheet, View } from "react-native";

import { Button, EmptyState } from "../ui/index.ts";
import type { DegradedComputer } from "./inbox-view.ts";

const styles = StyleSheet.create({ degraded: { gap: 8 } });

export function Degraded({
  degraded: { computer, terminals },
  single,
  disabled,
  openTerminal,
}: {
  readonly degraded: DegradedComputer;
  readonly single: boolean;
  readonly disabled: boolean;
  readonly openTerminal: (reference: TerminalReference, title?: string) => void;
}) {
  return (
    <View style={styles.degraded} testID={`inbox-empty-${computer.id}`}>
      <EmptyState
        icon="file-tray-outline"
        title={`No agent status reported from ${single ? "this computer" : computer.name}`}
        text={
          terminals.length
            ? "You can open any running terminal below directly."
            : "No terminals are currently running."
        }
      />
      {terminals.map(({ reference, title }) => (
        <Button
          key={reference.coreId + reference.terminalId}
          variant="secondary"
          size="regular"
          full
          accessibilityLabel={`Open terminal ${title}`}
          disabled={disabled}
          onPress={() => openTerminal(reference, title)}
        >
          {title}
        </Button>
      ))}
    </View>
  );
}
