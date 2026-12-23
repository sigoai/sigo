import { Text, View } from "nsh";

import { Button } from "../ui/index.ts";

export interface FileStopProps {
  readonly testID: string;
  readonly role: "alert" | "status";
  readonly title: string;
  readonly text: string;
  readonly action: {
    readonly testID: string;
    readonly label: string;
    readonly onPress: () => void;
  };
}

/**
 * Stands where the content would be when there is none to show (`FilePeek.dc.html`
 * `peek=error|paneError|binary|paneBinary`): why, and the one way on.
 */
export function FileStop(props: FileStopProps) {
  return (
    <View
      testID={props.testID}
      role={props.role}
      accessibilityLabel={`${props.title}. ${props.text}`}
      class="flex-1 flex-col items-center justify-center px-6 pb-11"
    >
      <Text class="text-(--text-body-xl) font-semibold text-fg select-none">{props.title}</Text>
      <Text class="max-w-[360px] mt-1 mb-4 text-center text-(--text-body) text-fg-muted">
        {props.text}
      </Text>
      <Button
        testID={props.action.testID}
        variant="primary"
        accessibilityLabel={props.action.label}
        onPress={() => props.action.onPress()}
      >
        {props.action.label}
      </Button>
    </View>
  );
}
