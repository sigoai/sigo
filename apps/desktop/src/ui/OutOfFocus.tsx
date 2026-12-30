import { type Accessor, type JSX, View } from "nsh";

/** Dim the main window behind dialogs. The dialog owns input and dismissal. */
export function OutOfFocus(props: {
  readonly active: Accessor<boolean>;
  readonly children: JSX.Element;
}) {
  return (
    <>
      <View class="flex-1">{props.children}</View>
      {() =>
        props.active() ? (
          <View
            testID="desk-out-of-focus"
            class="absolute inset-0 bg-fill-scrim opacity-40"
            style={{ pointerEvents: "none" }}
          />
        ) : null
      }
    </>
  );
}
