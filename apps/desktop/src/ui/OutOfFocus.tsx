import { type Accessor, computed, type JSX, View } from "nsh";
import { SigoShell } from "sigo-native";

/**
 * The main window's content, out of focus while a dialog is over it (decision 0197). Settings is a
 * window of its own and leaves it sharp (decision 0210). The system window controls are outside the
 * content, so they stay sharp, and so does a dialog, which the toolkit draws beside it.
 */
export function OutOfFocus(props: {
  readonly active: Accessor<boolean>;
  readonly children: JSX.Element;
}) {
  // shortcut: Reduce transparency is read when something comes to the front, so a change made while
  // it is there shows the next time. Observe the system notification if that matters.
  const blurred = computed(() => props.active() && !SigoShell.reduceTransparency());
  return (
    <>
      <View class="flex-1" style={{ filter: blurred() ? "blur(8px)" : "none" }}>
        {props.children}
      </View>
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
