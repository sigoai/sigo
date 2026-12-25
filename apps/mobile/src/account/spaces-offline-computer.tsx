import { StyleSheet, View } from "react-native";

import { Callout } from "../ui/index.ts";
import { computerStatus } from "./computer-status.ts";
import { ComputerSectionHeader } from "./spaces-computer-section-header.tsx";
import type { ComputerRemoval } from "./use-computer-removal.ts";
import type { Computer } from "./use-computers.ts";

/** An offline computer whose Spaces this phone never read: its header, and what became of its approval request. */
export function OfflineComputerSection({
  computer,
  removal,
  now,
  requestInterrupted,
}: {
  readonly computer: Computer;
  readonly removal: ComputerRemoval;
  readonly now: number;
  /** This phone was waiting for approval when the computer went offline. */
  readonly requestInterrupted: boolean;
}) {
  return (
    <View style={styles.section} testID={`spaces-computer-${computer.id}`}>
      <ComputerSectionHeader
        name={computer.name}
        via={computerStatus(computer, now)}
        tone="offline"
        removal={removal}
        testID={`spaces-computer-header-${computer.id}`}
      />
      {requestInterrupted && (
        <Callout tone="neutral" alert testID={`computer-approval-interrupted-${computer.id}`}>
          {`${computer.name} went offline before it approved this phone. Turn it on and connect it to the internet. This phone then asks again with a new code.`}
        </Callout>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 8 },
});
