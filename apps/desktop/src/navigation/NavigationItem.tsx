import { type JSX, View } from "nsh";

import { opensOnPressDown, Tooltip } from "../ui/index.ts";

/** One 44px target of the navigation: an icon whose name is in its tooltip. */
export function NavigationItem(props: {
  readonly testID: string;
  /** Name for screen readers, with what waits there. */
  readonly label: string;
  readonly tooltip: string;
  /** Its Place is in front. */
  readonly selected: boolean;
  readonly onOpen: () => void;
  /** It opens a menu or a window, which waits for the release as other buttons do. */
  readonly onRelease?: boolean;
  readonly children: JSX.Element;
}) {
  const open = () => props.onOpen();
  const handlers = props.onRelease ? { onPress: open } : opensOnPressDown(open);
  return (
    <View
      testID={props.testID}
      role="button"
      accessible={true}
      focusable={true}
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.selected }}
      tooltip={
        <Tooltip placement="right" offset={6}>
          {props.tooltip}
        </Tooltip>
      }
      desktop={{ windowDrag: false }}
      class={`relative w-11 h-11 shrink-0 items-center justify-center rounded-(--radius-card) corner-squircle cursor-default select-none focus-visible:outline-2 focus-visible:outline-line-focus ${
        props.selected ? "bg-fill-selected" : "hover:bg-fill-hover"
      }`}
      {...handlers}
    >
      {props.children}
    </View>
  );
}
