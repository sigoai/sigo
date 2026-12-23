import type { Accessor } from "nsh";
import { TextView, type TextViewClasses } from "nsh/base";
import { type FilePeekSliceVm, SigoFiles } from "sigo-native";

import { Scroll, toast } from "../ui/index.ts";

/** The type scale of the article in `FilePeek.dc.html` (`peek=markdown`). */
const ARTICLE_CLASSES: TextViewClasses = {
  heading1: "text-(--text-headline) font-semibold",
  heading2: "text-(--text-title-lg) font-semibold",
  heading3: "text-(--text-title) font-semibold",
  code: "font-mono text-(--text-body) bg-fill-regular",
  codeBlock: "bg-fill-faint border-line-hair rounded-(--radius-row)",
  link: "text-fg underline",
};

/** A Markdown file as an article. Its text is not trusted: it loads nothing and runs nothing. */
export function FileMarkdown(props: {
  readonly testID: string;
  readonly file: Accessor<FilePeekSliceVm>;
}) {
  const followLink = (href: string) => {
    const { environmentId, coreId, resolvedPath } = props.file();
    let refused: string | null;
    try {
      refused = SigoFiles.openFileLink(environmentId, coreId, resolvedPath, href);
    } catch {
      // The native side refused the address, so there is nowhere to go.
      return;
    }
    if (typeof refused !== "string") return;
    toast({
      title: `Cannot open ${refused.split("/").at(-1) ?? refused} while offline.`,
      description: "Open it again when the computer is back.",
      tone: "danger",
    });
  };
  return (
    <Scroll testID={props.testID} class="flex-1" contentClass="px-7 pt-3 pb-7">
      <TextView
        markdown={props.file().content}
        // An image would be read from the network or from this Mac, whichever computer has the file.
        options={{ images: false }}
        selectable
        classes={ARTICLE_CLASSES}
        class="max-w-[624px] text-(--text-body-xl) text-fg"
        onLinkPress={({ url }) => followLink(url)}
      />
    </Scroll>
  );
}
