import { type Accessor, computed, signal, Text, View } from "nsh";
import { TextView, type TextViewClasses, type TextViewCustomNode } from "nsh/base";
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

const HEADING = "mt-1.5 -mb-2 text-(--text-body-xl) leading-[24px] tracking-normal font-semibold";
/** The text of the ChatBlocks board, as on the web: one size, 16px between blocks, tables as rows with a hairline. */
const REPLY_CLASSES: TextViewClasses = {
  root: "gap-4 leading-[24px]",
  heading: HEADING,
  heading1: HEADING,
  heading2: HEADING,
  heading3: HEADING,
  heading4: HEADING,
  heading5: HEADING,
  heading6: HEADING,
  link: "text-fg underline decoration-line-control",
  code: "px-1.5 py-0.5 rounded-(--radius-inner) bg-fill-regular",
  keyboard: "px-1.5 py-0.5 rounded-(--radius-inner) bg-fill-regular",
  highlight: "px-0.5 rounded-(--radius-inner) bg-accent-dim text-fg",
  blockquote: "border-s-0 ps-5 text-fg-muted italic",
  alert: "border-s ps-4 not-italic text-fg",
  listMarker: "text-fg",
  rule: "my-0",
  summaryMarker: "me-1.5",
  codeBlock: "border-0 rounded-(--radius-row) bg-fill-faint leading-[20px]",
  codeBlockCode: "px-3.5 py-3",
  codeBlockHeader: "opacity-100 top-[10px] right-[11px]",
  tableGrid: "border-0",
  tableRow: "border-t-[0.5px] border-line",
  tableHead: "border-t-0 bg-transparent",
  tableHeaderCell: "pt-0 pb-2 font-medium text-fg-muted",
  tableCell: "border-0 ps-0 pe-4 py-2",
};
const COPY_CODE = [{ id: "copy-code", label: "Copy code" }];
const COPIED_MS = 1600;

/** What the agent wrote. A file it names opens with a press (`ChatBlocks`, `files`, decision 0247). */
export function ChatReply(props: ChatReplyProps) {
  const document = computed(() => readReply(props.text, props.place.folder(), props.streaming));
  const copied = signal(false);
  return (
    <TextView
      testID={props.testID}
      document={document()}
      options={{ streaming: props.streaming }}
      selectable
      codeBlockScrollbar={false}
      codeBlockActions={COPY_CODE}
      renderCodeBlockAction={() => <CopyWord copied={copied} />}
      onCodeBlockAction={({ code }) => {
        void copyText(code.code, "the code");
        copied.set(true);
        setTimeout(() => copied.set(false), COPIED_MS);
      }}
      classes={REPLY_CLASSES}
      class="text-(--text-body-xl) text-fg antialiased"
      onLinkPress={({ url }) => {
        if (/^(?:https?|mailto):/iu.test(url)) void openLink(url);
      }}
      renderCustom={(node) => (
        <NamedFile node={node} place={props.place} onOpenFile={props.onOpenFile} />
      )}
    />
  );
}

/** The code blocks of a reply share one state: only the one under the pointer says `Copied`. */
function CopyWord(props: { readonly copied: Accessor<boolean> }) {
  const isOver = signal(false);
  return (
    // As large as the button around it, whose edge copies as well.
    <View
      class="-mx-[5px] px-[5px] py-1"
      onMouseEnter={() => isOver.set(true)}
      onMouseLeave={() => isOver.set(false)}
    >
      <Text class="text-(--text-label) leading-[16px] text-fg-subtle select-none">
        {() => (props.copied() && isOver() ? "Copied" : "Copy")}
      </Text>
    </View>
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
      class={`underline decoration-line-control ${isCode() ? "font-mono text-[13px] px-1.5 py-0.5 bg-fill-regular rounded-(--radius-inner)" : ""}`}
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
