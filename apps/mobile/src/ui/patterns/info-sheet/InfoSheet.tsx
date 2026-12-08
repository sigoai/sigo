// Reusable "tap info icon -> explanation text + Done" bottom sheet.
import type { ReactNode } from "react";
import { Text, View } from "react-native";

import { Button } from "../../primitives/button/Button.tsx";
import { SheetHeader } from "../sheet-header/SheetHeader.tsx";

export interface InfoSheetProps {
  readonly title: string;
  readonly description: ReactNode;
  readonly onClose: () => void;
  readonly titleTestID?: string | undefined;
  readonly bodyTestID?: string | undefined;
  readonly closeTestID?: string | undefined;
  /** Close button label; defaults to "Done". */
  readonly closeLabel?: string;
}

export function InfoSheet({
  title,
  description,
  onClose,
  titleTestID,
  bodyTestID,
  closeTestID,
  closeLabel = "Done",
}: InfoSheetProps) {
  return (
    <View>
      <SheetHeader title={title} titleTestID={titleTestID} />
      <View className="gap-5 px-5 pb-1">
        <Text testID={bodyTestID} className="text-body leading-[20px] text-fg-muted">
          {description}
        </Text>
        <Button
          testID={closeTestID}
          accessibilityLabel={closeLabel}
          onPress={onClose}
          variant="primary"
          size="large"
          full
        >
          {closeLabel}
        </Button>
      </View>
    </View>
  );
}
