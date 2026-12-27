import { type Accessor, Text, View } from "nsh";
import { Button as NshButton } from "nsh/base";

import { Icon, type IconName, Tooltip } from "../ui/index.ts";
import { formatFileCount } from "./file-helpers.ts";

/** What the Files card shows. */
export type FilesView = "files" | "changes";

export interface FilesViewButtonsProps {
  /** The view in the card, or null while the card is closed. */
  readonly view: Accessor<FilesView | null>;
  /** Files that differ from the last commit. 0 has no number. */
  readonly changedFiles: Accessor<number>;
  /** Only the icons where there is no room for the words. */
  readonly words: Accessor<boolean>;
  readonly onPress: (view: FilesView) => void;
}

/**
 * The two views of the Files card, above it at the end of the tabs (`DeskShell.dc.html`, decision
 * 0195). A press on the one that is open closes the card.
 */
export function FilesViewButtons(props: FilesViewButtonsProps) {
  const button = (view: FilesView, name: string, icon: IconName, count: Accessor<number>) => {
    const open = () => props.view() === view;
    return (
      <NshButton
        testID={`tab-${view}`}
        class={`h-7 ${props.words() ? "px-[9px]" : "px-[7px]"} flex-row items-center gap-1.5 rounded-(--radius-row) corner-squircle cursor-default select-none focus-visible:outline-2 focus-visible:outline-line-focus ${open() ? "bg-fill-selected" : "hover:bg-fill-hover"}`}
        accessibilityLabel={count() > 0 ? `${name}, ${formatFileCount(count())}` : name}
        accessibilityState={{ pressed: open() }}
        tooltip={
          <Tooltip placement="bottom" disabled={props.words()}>
            {name}
          </Tooltip>
        }
        onPress={() => props.onPress(view)}
      >
        <Icon name={icon} size="sm" tone={open() ? "default" : "muted"} />
        {() =>
          props.words() ? (
            <Text
              class={`text-(--text-label) font-medium select-none ${open() ? "text-fg" : "text-fg-muted"}`}
            >
              {name}
            </Text>
          ) : null
        }
        {() =>
          count() > 0 ? (
            <Text
              testID={`tab-${view}-count`}
              class="text-(--text-label) text-fg-subtle tabular-nums select-none"
            >
              {`${count()}`}
            </Text>
          ) : null
        }
      </NshButton>
    );
  };
  return (
    <View
      testID="files-views"
      role="group"
      accessibilityLabel="Beside the panes"
      class="shrink-0 flex-row items-center gap-0.5"
      desktop={{ windowDrag: false }}
    >
      {button("files", "Files", "file", () => 0)}
      {button("changes", "Changes", "git-branch", props.changedFiles)}
    </View>
  );
}
