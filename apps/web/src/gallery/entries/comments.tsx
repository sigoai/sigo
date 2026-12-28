import { useEffect, useRef, useState } from "react";

import { CommentBody } from "../../features/comments/comment-body.tsx";
import {
  CommentComposer,
  type CommentComposerProps,
} from "../../features/comments/comment-composer.tsx";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

// The field and the text of a comment (TaskActivity board, decision 0215), at the 680px of the board.

const WIDTH_CLASS = "w-full max-w-170";

function noop() {}

function Composer({
  initial = "",
  ...props
}: { initial?: string } & Partial<Omit<CommentComposerProps, "value" | "onValueChange">>) {
  const [value, setValue] = useState(initial);
  return (
    <div className={WIDTH_CLASS}>
      <CommentComposer
        label="Add a comment"
        submitLabel="Comment"
        onSubmit={() => setValue("")}
        {...props}
        value={value}
        onValueChange={setValue}
      />
    </div>
  );
}

const TEST_IT = "I will test it on an iPad this afternoon.";
const EVERY_FORMAT = [
  "**Bold**, `code` and a [link](https://example.test/trace).",
  "",
  "1. Open the address form",
  "2. Press Pay",
  "",
  "- [x] Reproduced on 17.2",
  "- [ ] Fixed",
  "",
  "> Keep Chrome and Firefox unchanged.",
  "",
  "```ts",
  'button.addEventListener("pointerup", pay);',
  "```",
].join("\n");

function CommentComposerGallery() {
  return (
    <>
      <GalleryState title="Empty" code="state=empty">
        <Composer />
      </GalleryState>
      <GalleryState title="With the focus" code="state=writing">
        <Composer
          autoFocus
          initial={
            "VoiceOver reads the label but not the price yet. Two things to check:\n\n- iPhone, with the address form open\n- iPad, with a keyboard"
          }
        />
      </GalleryState>
      <GalleryState title="Refused, the text is back" code="state=refused">
        <Composer
          initial={TEST_IT}
          problem="Not posted. Sigo could not save it. Your text is still here."
        />
      </GalleryState>
      <GalleryState title="Edit of a comment" code="state=editing">
        <Composer label="Edit comment" submitLabel="Save" initial={TEST_IT} onCancel={noop} />
      </GalleryState>
      <GalleryState title="Every format">
        <Composer label="Leave a reply…" submitLabel="Reply" initial={EVERY_FORMAT} />
      </GalleryState>
    </>
  );
}

const AGENT_REPORT = [
  "# Cause",
  "",
  "The click is lost while the address form closes. `pointerup` arrives every time.",
  "",
  "## Results",
  "",
  "| Browser | Click | Result |",
  "| --- | :-: | --: |",
  "| Safari 17.0 | Lost | 12 of 12 |",
  "| Chrome 143 | Arrives | 0 of 12 |",
  "",
  "```ts",
  'button.addEventListener("pointerup", pay);',
  "```",
  "",
  "<details>",
  "<summary>How it was measured</summary>",
  "",
  "With a WebKit trace of each press.",
  "</details>",
  "",
  "> [!WARNING]",
  "> Private windows were not measured.",
].join("\n");

const LONG_LIST = [
  "I went through the reports of November by hand. What they have in common:",
  "",
  "- The address form is open when the button is pressed",
  "- The card was saved before, or belongs to a company",
  "- The keyboard of the iPad is on the screen",
  "- Waiting for two seconds and pressing again helps",
  "- Private windows make no difference",
  "- It happens with and without a content blocker",
  "- Nobody saw it on a Mac",
  "- Two people saw it on an iPhone",
].join("\n");

// oxlint-disable-next-line sigo/ui-copy -- The spec asks to look at comments in Chinese; this is what a person wrote.
const CHINESE = "已在 **17.2** 上确认，17.1 没问题。";

function Body({ markdown }: { markdown: string }) {
  return (
    <div className={WIDTH_CLASS}>
      <CommentBody markdown={markdown} />
    </div>
  );
}

function CommentBodyGallery() {
  return (
    <>
      <GalleryState title="One line">
        <Body markdown="Only Safari 17 is affected. Keep Chrome and Firefox unchanged." />
      </GalleryState>
      <GalleryState title="Written by an agent, cut after eight lines" code="state=long">
        <Body markdown={LONG_LIST} />
      </GalleryState>
      <GalleryState title="Every format of the field, and Chinese">
        <Body markdown={`${EVERY_FORMAT.split("\n").slice(0, 6).join("\n")}\n\n${CHINESE}`} />
      </GalleryState>
      <GalleryState title="Headings, a table, code, and blocks, all shown" code="expanded">
        <Expanded markdown={AGENT_REPORT} />
      </GalleryState>
    </>
  );
}

/** A Gallery page shows a long comment the way its reader does: by pressing `Show all`. */
function Expanded({ markdown }: { markdown: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() =>
      box.current?.querySelector<HTMLButtonElement>("button[aria-expanded=false]")?.click(),
    );
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <div ref={box} className={WIDTH_CLASS}>
      <CommentBody markdown={markdown} />
    </div>
  );
}

export const commentEntries = {
  "comment-body": { covers: [], render: CommentBodyGallery },
  "comment-composer": { covers: [], render: CommentComposerGallery },
} satisfies GalleryGroup;
