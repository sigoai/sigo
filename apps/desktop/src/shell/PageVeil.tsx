import { View } from "nsh";

/** What lies under a side panel. A press there closes the panel and does nothing else (rule M15). */
export function PageVeil(props: {
  readonly testID: string;
  readonly label: string;
  readonly class: string;
  readonly onPress: () => void;
}) {
  return (
    <View
      testID={props.testID}
      role="button"
      accessibilityLabel={props.label}
      class={`absolute rounded-(--radius-card) corner-squircle bg-surface-pane ${props.class}`}
      style={{ opacity: 0.62 }}
      onPress={() => props.onPress()}
    />
  );
}
