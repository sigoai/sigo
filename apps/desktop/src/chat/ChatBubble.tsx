import { Image, Text, View } from "nsh";

import { Icon } from "../ui/index.ts";
import type { OpenChatFile } from "./ChatLines.tsx";

export interface ChatImages {
  /** The picture of an image that was sent from here. */
  readonly imageOf: (path: string) => string | undefined;
  readonly onOpenFile: OpenChatFile;
}

/** What a person wrote, in a bubble at the right, under the images it was sent with. */
export function ChatBubble(
  props: ChatImages & {
    readonly text: string;
    readonly images: readonly string[];
    readonly testID: string;
  },
) {
  return (
    <View testID={props.testID} class="items-end gap-2">
      {() =>
        props.images.length > 0 ? (
          <View
            role="group"
            accessibilityLabel={
              props.images.length === 1 ? "1 image" : `${props.images.length} images`
            }
            class="max-w-[78%] flex-row flex-wrap justify-end gap-2"
          >
            <Each of={props.images}>
              {(path) => (
                <SentImage path={path()} imageOf={props.imageOf} onOpenFile={props.onOpenFile} />
              )}
            </Each>
          </View>
        ) : null
      }
      {() =>
        props.text === "" ? null : (
          <View class="max-w-[78%] rounded-(--radius-bubble) bg-fill-regular px-4 py-2.5">
            <Text class="text-(--text-body-xl) text-fg">{props.text}</Text>
          </View>
        )
      }
    </View>
  );
}

function SentImage(props: ChatImages & { readonly path: string }) {
  const name = () => props.path.split(/[\\/]/).at(-1) ?? props.path;
  return (
    <View
      role="button"
      accessibilityLabel={`Open image ${name()}`}
      class="w-[168px] h-[112px] items-center justify-center gap-1.5 overflow-hidden rounded-(--radius-card) corner-squircle bg-fill-regular hover:opacity-90 focus-visible:outline-2 focus-visible:outline-line-focus cursor-default"
      onPress={() => props.onOpenFile({ path: props.path })}
    >
      {() => {
        const picture = props.imageOf(props.path);
        if (picture) return <Image src={picture} class="w-full h-full object-cover" />;
        return (
          <>
            <Icon name="image" size="lg" tone="subtle" />
            <Text class="max-w-[144px] truncate text-(--text-label) text-fg-subtle select-none">
              {name()}
            </Text>
          </>
        );
      }}
    </View>
  );
}
