import { type Accessor, type JSX, type Point, signal, View } from "nsh";

import { CutTooltip, opensOnPressDown } from "../ui/index.ts";

/** What a row gives its names, so that the tooltip says one that is cut off. */
export interface PageRowNames {
  readonly hovered: Accessor<boolean>;
  readonly onCut: (cut: boolean) => void;
}

export interface PageRowProps {
  readonly testID: string;
  /** All of the row in words, for screen readers. */
  readonly label: string;
  /** All of what can be cut off. */
  readonly names: string;
  /** Its page is in front. */
  readonly selected: boolean;
  /** Whether its pages are listed; `null` on a row that has none. */
  readonly expanded: boolean | null;
  readonly class: string;
  readonly onOpen: () => void;
  readonly onMenu?: (at: Point) => void;
  readonly children: (names: PageRowNames) => JSX.Element;
}

/**
 * A row that opens a page: a Bot, a Workspace or one of its pages. It opens as the button goes
 * down, as every row that only brings something to the front does.
 */
export function PageRow(props: PageRowProps) {
  const hovered = signal(false);
  const cut = signal(false);
  const handlers = opensOnPressDown(() => props.onOpen());
  return (
    <View
      testID={props.testID}
      role="button"
      accessible={true}
      focusable={true}
      accessibilityLabel={props.label}
      accessibilityState={{
        selected: props.selected,
        ...(props.expanded !== null && { expanded: props.expanded }),
      }}
      tooltip={<CutTooltip cut={cut()} text={props.names} />}
      class={`relative shrink-0 pr-2.5 flex-row items-center rounded-(--radius-row) corner-squircle cursor-default select-none focus-visible:outline-2 focus-visible:outline-line-focus ${
        props.selected ? "bg-fill-selected" : "hover:bg-fill-hover"
      } ${props.class}`}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onContextMenu={(event) => props.onMenu?.(event.pagePosition)}
      {...handlers}
    >
      {props.children({ hovered, onCut: (next) => cut.set(next) })}
    </View>
  );
}
