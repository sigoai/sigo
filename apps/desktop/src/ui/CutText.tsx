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

/** Compares the two widths. They are no signals: nothing draws them, and a row of a list is used again for another text. */
function measure(props: Pick<CutTextProps, "hovered" | "onCut">) {
  const widths = { room: 0, wants: 0 };
  return (changed: Partial<typeof widths>) => {
    Object.assign(widths, changed);
    // Half a point is rounding, not a letter.
    if (props.hovered) props.onCut(widths.wants > widths.room + 0.5);
  };
}

/**
 * A name that is cut off when there is no room for it. The toolkit does not say when that happens, so
 * while the pointer is there the name is laid out once more, unseen and with all the room it wants.
 */
export function CutText(props: CutTextProps): JSX.Element {
  const measured = measure(props);
  return (
    <>
      <Text
        class={props.class}
        {...(props.style !== undefined && { style: props.style })}
        {...(props.testID !== undefined && { testID: props.testID })}
        onLayout={({ bounds }) => measured({ room: bounds.size.width })}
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
                onLayout={({ bounds }) => measured({ wants: bounds.size.width })}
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
