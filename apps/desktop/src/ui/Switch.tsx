import { View } from "nsh";

export interface SwitchProps {
  readonly checked: boolean;
  readonly label: string;
  readonly onChange: (checked: boolean) => void;
  readonly disabled?: boolean;
  readonly testID?: string;
}

/** On/off setting that applies at once. `label` is its accessible name. */
export function Switch(props: SwitchProps) {
  const toggle = () => {
    if (!props.disabled) props.onChange(!props.checked);
  };
  return (
    <View
      {...(props.testID !== undefined && { testID: props.testID })}
      role="switch"
      focusable
      accessibilityLabel={props.label}
      accessibilityState={{ checked: props.checked, disabled: Boolean(props.disabled) }}
      class={`w-[36px] h-[20px] shrink-0 rounded-(--radius-capsule) p-0.5 flex-row items-center cursor-default focus-visible:outline-2 focus-visible:outline-line-focus ${
        props.checked ? "bg-fill-switch-on justify-end" : "bg-fill-switch-off justify-start"
      } ${props.disabled ? "opacity-45" : ""}`}
      onPress={toggle}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") toggle();
      }}
    >
      <View class="w-4 h-4 rounded-(--radius-capsule) bg-fill-switch-thumb" />
    </View>
  );
}
