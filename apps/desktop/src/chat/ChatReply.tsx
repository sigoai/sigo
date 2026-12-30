import { type Accessor, computed, Text } from "nsh";
import { TextView, type TextViewCustomNode } from "nsh/base";
import { SigoFiles } from "sigo-native";

import { openInEditor, revealInFinder } from "../files/local-file-actions.ts";
import { copyText, openLink, popupMenu } from "../ui/index.ts";
import { hasExtension, readReply } from "./chat-files.ts";
import type { OpenChatFile } from "./ChatLines.tsx";

/** Where the files are that the agent names. */
export interface ChatFilePlace {
  readonly folder: Accessor<string>;
  /** They are on this computer, so its apps and Finder can open them. */
  readonly isLocal: Accessor<boolean>;
}

export interface ChatReplyProps {
  readonly testID: string;
  readonly text: string;
  readonly streaming: boolean;
  readonly place: ChatFilePlace;
  readonly onOpenFile: OpenChatFile;
}

/** What the agent wrote. A file it names opens with a press (`ChatBlocks`, `files`, decision 0247). */
export function ChatReply(props: ChatReplyProps) {
  const document = computed(() => readReply(props.text, props.place.folder(), props.streaming));
  return (
    <TextView
      testID={props.testID}
      document={document()}
      options={{ streaming: props.streaming }}
      selectable
      codeBlockScrollbar={false}
      codeBlockActions={[{ id: "copy", label: "Copy code" }]}
      classes={{ link: "text-fg underline decoration-line-control" }}
      class="text-(--text-body-xl) text-fg"
      onLinkPress={({ url }) => {
        if (/^(?:https?|mailto):/iu.test(url)) void openLink(url);
      }}
      renderCustom={(node) => (
        <NamedFile node={node} place={props.place} onOpenFile={props.onOpenFile} />
      )}
    />
  );
}

function NamedFile(
  props: Pick<ChatReplyProps, "place" | "onOpenFile"> & { readonly node: TextViewCustomNode },
) {
  const path = () => props.node.attributes?.["path"] ?? "";
  const words = () =>
    TextView.plainText({ blocks: [{ type: "paragraph", content: props.node.content ?? [] }] });
  const isCode = () => props.node.content?.[0]?.type === "code";
  const peek = () => props.onOpenFile({ path: path() });
  const open = () => {
    if (!props.place.isLocal() || hasExtension(path())) {
      peek();
      return;
    }
    // Only macOS knows whether a name without an extension is a folder. What is none opens here.
    void SigoFiles.openInFinder(path())
      .catch(() => "failed")
      .then((refusal) => {
        if (refusal !== null) peek();
      });
  };
  return (
    <Text
      role="link"
      class={`underline decoration-line-control ${isCode() ? "font-mono text-[13px] bg-fill-regular rounded-(--radius-inner)" : ""}`}
      onPress={open}
      onContextMenu={({ pagePosition }) => {
        const isLocal = props.place.isLocal();
        void popupMenu(
          [
            { id: "chat-file-peek", label: "Peek", icon: "eye", onSelect: peek },
            isLocal && {
              id: "chat-file-open",
              label: "Open in default app",
              icon: "external-link",
              onSelect: () => openInEditor(path()),
            },
            isLocal && {
              id: "chat-file-reveal",
              label: "Reveal in Finder",
              icon: "folder-open",
              onSelect: () => revealInFinder(path()),
            },
            { type: "separator" },
            {
              id: "chat-file-copy-path",
              label: "Copy path",
              icon: "copy",
              onSelect: () => void copyText(path(), "the path"),
            },
          ],
          { menuId: "chat-file-menu", at: pagePosition },
        );
      }}
    >
      {words()}
    </Text>
  );
}
