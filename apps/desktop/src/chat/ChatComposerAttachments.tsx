import { type Accessor, computed, Image, View } from "nsh";

import { Icon } from "../ui/index.ts";
import type { ComposerAttachmentVm } from "./types.ts";

export interface ChatComposerAttachmentsProps {
  readonly attachments: Accessor<readonly ComposerAttachmentVm[]>;
  readonly onRemove: (id: string) => void;
}

/** 56px thumbnails above the draft; one still uploading dims under a working mark (decision 0090). */
export function ChatComposerAttachments(props: ChatComposerAttachmentsProps) {
  // Its own computed: the thumbnails stay mounted while images come, finish and go.
  const any = computed(() => props.attachments().length > 0);
  return (
    <>
      {() =>
        any() ? (
          <View
            testID="chat-composer-attachments"
            role="group"
            accessibilityLabel={`${props.attachments().length} ${
              props.attachments().length === 1 ? "image" : "images"
            }`}
            class="flex-row flex-wrap gap-2 px-1 pt-1"
          >
            <Each of={props.attachments()} key={(image) => image.id}>
              {(image, index) => {
                const uploading = () => image().reference === null;
                const name = () => `Picture ${index() + 1}`;
                return (
                  <View class="relative w-[56px] h-[56px]">
                    <View
                      testID={`chat-attachment-${index() + 1}`}
                      accessible={true}
                      role="image"
                      accessibilityLabel={uploading() ? `${name()}, uploading` : name()}
                      class={
                        uploading()
                          ? "w-[56px] h-[56px] items-center justify-center overflow-hidden rounded-(--radius-row) bg-surface-ground opacity-40"
                          : "w-[56px] h-[56px] items-center justify-center overflow-hidden rounded-(--radius-row) bg-surface-ground"
                      }
                    >
                      {() => {
                        const preview = image().preview;
                        if (preview)
                          return <Image src={preview} class="w-full h-full object-cover" />;
                        return uploading() ? null : <Icon name="image" size="md" tone="muted" />;
                      }}
                    </View>
                    {() =>
                      uploading() ? (
                        <View
                          class="absolute inset-0 items-center justify-center"
                          style={{ pointerEvents: "none" }}
                        >
                          <Icon name="loader-2" size="md" class="animate-spin" />
                        </View>
                      ) : null
                    }
                    <View
                      testID={`chat-remove-attachment-${index() + 1}`}
                      role="button"
                      accessibilityLabel={`Remove Picture ${index() + 1}`}
                      class="absolute -top-[6px] -right-[6px] w-[20px] h-[20px] items-center justify-center rounded-(--radius-capsule) bg-surface-popover border border-line hover:bg-fill-hover cursor-default"
                      onPress={() => props.onRemove(image().id)}
                    >
                      <Icon name="x" size="xs" tone="muted" />
                    </View>
                  </View>
                );
              }}
            </Each>
          </View>
        ) : null
      }
    </>
  );
}
