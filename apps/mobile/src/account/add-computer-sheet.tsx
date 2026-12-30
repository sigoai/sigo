import { Text, View } from "react-native";

import { Sheet, SheetHeader, type SheetController } from "../ui/index.ts";
import { AddComputerSteps } from "./no-computer-guide.tsx";

/** Behind `Computer` in the sheet of Spaces: how another computer comes into this account. */
export function AddComputerSheet({
  controller,
  accountName,
  onConfirmDevice,
}: {
  readonly controller: SheetController<void>;
  readonly accountName: string;
  readonly onConfirmDevice: () => void;
}) {
  return (
    <Sheet controller={controller} testID="add-computer-sheet">
      <SheetHeader title="Add computer" close />
      <View className="gap-4 px-4 pb-6 pt-2">
        <Text className="px-1 text-body text-fg-muted">
          Install Sigo on the computer and sign in as {accountName}. It then shows up here.
        </Text>
        <AddComputerSteps
          onConfirmDevice={() => {
            controller.cancel();
            onConfirmDevice();
          }}
        />
      </View>
    </Sheet>
  );
}
