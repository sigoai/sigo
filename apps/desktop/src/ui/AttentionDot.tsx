import { View } from "nsh";

/** The 7px red dot: something needs you (decision 0168). */
export function AttentionDot(props: {
  readonly accessibilityLabel?: string;
  readonly class?: string;
  readonly testID?: string;
}) {
  return (
    <View
      {...(props.testID !== undefined && { testID: props.testID })}
      accessible={true}
      role="image"
      accessibilityLabel={props.accessibilityLabel ?? "Needs you"}
      class={`w-[7px] h-[7px] shrink-0 rounded-(--radius-capsule) bg-status-attention ${props.class ?? ""}`}
      style={{ pointerEvents: "none" }}
    />
  );
}
