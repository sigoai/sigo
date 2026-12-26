import { StyleSheet, View } from "react-native";

import { Callout } from "../ui/index.ts";
import { ComputerSectionHeader } from "./computer-section-header.tsx";
import { computerStatus } from "./computer-status.ts";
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
    <View style={styles.section} testID={`computer-section-${computer.id}`}>
      <ComputerSectionHeader
        name={computer.name}
        note={computerStatus(computer, now)}
        removal={removal}
        testID={`computer-header-${computer.id}`}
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
