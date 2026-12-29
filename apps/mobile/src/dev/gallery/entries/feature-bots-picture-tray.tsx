// Feature Gallery entries for what stands above the message field of `BotAttachments`, with the data of the board.
import { ATTACHMENT_OVER_SIZE, TOO_MANY_ATTACHMENTS } from "@sigo/bots/contract";
import { View } from "react-native";

import { BotPictureTray, type BotPictureTrayProps } from "../../../bots/bot-picture-tray.tsx";
import { CannotSeeImages } from "../../../bots/bot-sight.tsx";
import type { TrayPicture } from "../../../picture-sources.ts";
import { ChatBottomCard } from "../../../ui/patterns/chat-thread/ChatBottomCard.tsx";
import { ChatField, ChatFieldAttach } from "../../../ui/patterns/chat-thread/ChatField.tsx";
import { noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";
import { ART } from "./feature-bots-attachments.tsx";

type Shape = "saved" | "uploading" | { readonly problem: string; readonly again: boolean };

function picture(art: keyof typeof ART, name: string, shape: Shape = "saved"): TrayPicture {
  const added = {
    id: name,
    picked: {
      uri: `data:image/png;base64,${ART[art]}`,
      name,
      mediaType: "image/png",
      read: async () => new Uint8Array(),
    },
  };
  if (shape === "saved") return { ...added, state: "saved", savedAs: name };
  return shape === "uploading"
    ? { ...added, state: "uploading" }
    : { ...added, ...shape, state: "unsaved" };
}

function file(name: string, size: number, shape?: Shape): TrayPicture {
  const { picked, ...rest } = picture("page", name, shape);
  return { ...rest, picked: { ...picked, uri: "", mediaType: "application/octet-stream", size } };
}

const pay = picture("page", "safari-pay.png");
const log = (shape?: Shape) => picture("log", "safari-console.png", shape);
const ten = (
  ["page", "log", "page", "table", "log", "page", "table", "page", "log", "page"] as const
).map((art, index) => picture(art, `ten-${index}.png`));

type Sample = Pick<BotPictureTrayProps, "items"> &
  Partial<BotPictureTrayProps> & { readonly draft?: string };

const PRESS = "Nothing happens when I press";
const STATES: Readonly<Record<string, Sample>> = {
  attached: { items: [pay, log()] },
  uploading: {
    items: [pay, log("uploading"), file("receipts-december.csv", 1_258_291)],
    draft: PRESS,
  },
  uploadingSent: { items: [pay, log("uploading")], draft: PRESS, waiting: true },
  notAdded: { items: [pay, log({ problem: "Not added.", again: true })], draft: PRESS },
  tooBig: {
    items: [
      pay,
      file("safari-trace.zip", 22_020_096, { problem: ATTACHMENT_OVER_SIZE, again: false }),
    ],
    draft: "Here is what Safari recorded",
  },
  tooMany: { items: ten, problem: TOO_MANY_ATTACHMENTS },
  noSpace: {
    items: [pay, log({ problem: "MacBook Pro is out of space.", again: true })],
    draft: PRESS,
  },
  attachedCannotSee: {
    items: [pay, log()],
    sight: <CannotSeeImages place="field" botName="Iris" onChangeModel={noop} />,
  },
  away: { items: [pay, log("uploading")], draft: "The console says this too", live: false },
};

export const pictureTrayGalleryEntry: GalleryEntry = {
  component: "BotPictureTray",
  states: Object.entries(STATES).map(([state, { draft = "", ...tray }]) => ({
    label: `state=${state}`,
    render: () => {
      const { live = true, waiting = false } = tray;
      return (
        <View className="bg-surface-canvas">
          <ChatBottomCard upper={null}>
            <ChatField
              value={draft}
              onChangeText={noop}
              placeholder="Message Iris"
              canSend={live && !waiting}
              onSend={noop}
              locked={waiting}
              leading={<ChatFieldAttach label="Add a picture or file" onPress={noop} />}
              pictures={
                <BotPictureTray
                  problem=""
                  onRemove={noop}
                  onRetry={noop}
                  {...tray}
                  live={live}
                  waiting={waiting}
                />
              }
            />
          </ChatBottomCard>
        </View>
      );
    },
  })),
};
