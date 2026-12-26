import { View, split } from "nsh";

/** The 7px red dot: something needs you (decision 0168). */
export function AttentionDot(props: {
  readonly accessibilityLabel?: string;
  readonly class?: string;
  readonly testID?: string;
}) {
  const [passed] = split(props, ["testID"]);
  return (
    <View
      {...passed}
      accessible={true}
      role="image"
      accessibilityLabel={props.accessibilityLabel ?? "Needs you"}
      class={`w-[7px] h-[7px] shrink-0 rounded-(--radius-capsule) bg-status-attention ${props.class ?? ""}`}
      style={{ pointerEvents: "none" }}
    />
  );
}
