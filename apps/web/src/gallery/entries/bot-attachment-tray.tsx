import { ATTACHMENT_OVER_SIZE, TOO_MANY_ATTACHMENTS } from "@sigo/bots/contract";
import { useState } from "react";

import {
  AttachmentDropArea,
  BotAttachmentTray,
  CannotSeeImages,
  DropNotice,
  type BotAttachmentTrayProps,
} from "../../ui/index.ts";
import type { ComposerImage } from "../../ui/use-composer-images.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";
import { chosenFiles } from "./bot-attachments-fixtures.ts";

const noop = () => undefined;

type State = "saved" | "uploading" | { readonly problem: string; readonly again: boolean };
type Sample = Partial<BotAttachmentTrayProps> & {
  readonly state: string;
  readonly title: string;
  readonly second?: State;
  /** After the pictures. */
  readonly file?: { readonly name: string; readonly size: number; readonly state?: State };
};

const SAMPLES: readonly Sample[] = [
  { state: "attached", title: "Ready to send" },
  {
    state: "uploading",
    title: "One uploads, beside a file",
    second: "uploading",
    file: { name: "receipts-december.csv", size: 1_258_291 },
  },
  { state: "uploadingSent", title: "Send was pressed", second: "uploading", waiting: true },
  { state: "notAdded", title: "Not added", second: { problem: "Not added.", again: true } },
  {
    state: "tooBig",
    title: "A file that is too large",
    file: {
      name: "safari-trace.zip",
      size: 22_020_096,
      state: { problem: ATTACHMENT_OVER_SIZE, again: false },
    },
  },
  {
    state: "noSpace",
    title: "No room on the computer",
    second: { problem: "MacBook Pro is out of space.", again: true },
  },
  {
    state: "attachedCannotSee",
    title: "The model cannot see",
    blind: { botName: "Iris", onChangeModel: noop },
  },
  { state: "away", title: "The computer is offline", second: "uploading", online: false },
];

function image(picked: File, index: number, state: State = "saved"): ComposerImage {
  const id = String(index);
  if (state === "uploading") return { id, picked, state };
  if (state === "saved") return { id, picked, state, savedAs: id };
  return { id, picked, state: "unsaved", ...state };
}

/** A file of that size without its bytes. */
function sampleFile({ name, size, state }: NonNullable<Sample["file"]>): ComposerImage {
  const file = new File([], name);
  Object.defineProperty(file, "size", { value: size });
  return image(file, 2, state);
}

function Tray({
  images,
  ...rest
}: Partial<BotAttachmentTrayProps> & Pick<BotAttachmentTrayProps, "images">) {
  return (
    <div className="box-border w-full max-w-170 bg-surface-popover p-4">
      <BotAttachmentTray
        online
        waiting={false}
        problem={undefined}
        blind={undefined}
        onRemove={noop}
        onRetry={noop}
        {...rest}
        images={images}
      />
    </div>
  );
}

function Trays() {
  const [two] = useState(() => chosenFiles("pay", "log"));
  const [ten] = useState(() =>
    chosenFiles("pay", "log", "chrome", "slow", "log", "pay", "slow", "chrome", "log", "pay"),
  );
  return (
    <>
      {SAMPLES.map(({ state, title, second, file, ...rest }) => (
        <GalleryState key={state} title={title} code={`state=${state}`}>
          <Tray
            {...rest}
            images={[
              // The board has the file that is too large beside one picture.
              ...(state === "tooBig" ? two.slice(0, 1) : two).map((chosen, index) =>
                image(chosen, index, index === 1 ? second : "saved"),
              ),
              ...(file ? [sampleFile(file)] : []),
            ]}
          />
        </GalleryState>
      ))}
      <GalleryState title="More than ten" code="state=tooMany">
        <Tray
          images={ten.map((file, index) => image(file, index))}
          problem={TOO_MANY_ATTACHMENTS}
        />
      </GalleryState>
    </>
  );
}

export const botAttachmentTrayEntries = {
  "bot-attachment-tray": { covers: [BotAttachmentTray, CannotSeeImages], render: Trays },
  "bot-attachment-drop": {
    covers: [AttachmentDropArea, DropNotice],
    render: () => (
      <GalleryState title="Files are held over the conversation" code="state=drop">
        <div className="relative h-60 w-full max-w-170 overflow-hidden rounded-card bg-surface-pane p-4">
          <p className="m-0 text-body-xl">
            I found it. Safari holds the click back until the payment window is ready.
          </p>
          <DropNotice onLeave={noop} />
        </div>
      </GalleryState>
    ),
  },
} satisfies GalleryGroup;
