import { type JSX, signal, Text, type TextProps, View } from "nsh";
import type { Placement } from "nsh/base";

import { Tooltip } from "./Overlays.tsx";

export interface CutTextProps {
  readonly text: string;
  readonly class: string;
  readonly style?: TextProps["style"];
  readonly testID?: string;
  /** The pointer is on the row or the tab this is the name of. */
  readonly hovered: boolean;
  /** Whether a part of the text is not shown. Told while the pointer is there. */
  readonly onCut: (cut: boolean) => void;
}

/** Wider than any name, so the text is laid out on one line and takes only what it needs. */
const ALL_THE_ROOM = 9999;

/**
 * A name that is cut off when there is no room for it. The toolkit does not say when that happens, so
 * while the pointer is there the name is laid out once more, unseen and with all the room it wants.
 */
export function CutText(props: CutTextProps): JSX.Element {
  const room = signal(0);
  const wants = signal(0);
  // Half a point is rounding, not a letter.
  const tell = () => props.onCut(wants() > room() + 0.5);
  return (
    <>
      <Text
        class={props.class}
        {...(props.style !== undefined && { style: props.style })}
        {...(props.testID !== undefined && { testID: props.testID })}
        onLayout={({ bounds }) => {
          room.set(bounds.size.width);
          tell();
        }}
      >
        {props.text}
      </Text>
      {() =>
        props.hovered ? (
          <View
            class="absolute w-0 h-0 flex-row overflow-hidden"
            accessibilityElementsHidden
            style={{ pointerEvents: "none" }}
          >
            <View class="shrink-0 flex-row" style={{ width: ALL_THE_ROOM }}>
              <Text
                class={props.class}
                style={{ flexGrow: 0, flexShrink: 0, flexBasis: "auto", maxWidth: ALL_THE_ROOM }}
                onLayout={({ bounds }) => {
                  wants.set(bounds.size.width);
                  tell();
                }}
              >
                {props.text}
              </Text>
            </View>
          </View>
        ) : null
      }
    </>
  );
}

/** Says all of a name while it is cut off, and nothing else (rule M21). */
export function CutTooltip(props: {
  readonly cut: boolean;
  readonly text: string;
  readonly placement?: Placement;
}): JSX.Element {
  // The pointer can ask before the name was measured, so what it asked is kept.
  const asked = signal(false);
  return (
    <Tooltip
      open={asked() && props.cut}
      {...(props.placement !== undefined && { placement: props.placement })}
      onOpenChange={({ open }) => asked.set(open)}
    >
      {props.text}
    </Tooltip>
  );
}
