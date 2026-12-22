import { type Accessor, computed, type JSX, View } from "nsh";
import { SigoShell } from "sigo-native";

/**
 * The main window's content, out of focus while Settings is in front of it (Decision 0167). The
 * system window controls are outside the content, so they stay sharp.
 */
export function BehindSettings(props: {
  readonly active: Accessor<boolean>;
  readonly children: JSX.Element;
}) {
  // shortcut: Reduce transparency is read when Settings comes to the front, so a change made while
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
            testID="desk-behind-settings"
            class="absolute inset-0 bg-fill-scrim opacity-40"
            style={{ pointerEvents: "none" }}
          />
        ) : null
      }
    </>
  );
}
