// Feature Gallery entries for `BotAttachments` and for `pictureOpen` of `IOSBotChat`, with the data of the board.
import type {
  BotAttachment,
  BotConversationItem,
  SkippedAttachment,
  TaskAttachment,
} from "@sigo/bots/contract";
import {
  botAttachmentQueryOptions,
  copiesLeftKey,
  type BotActionTarget,
} from "@sigo/bots/headless";
import { createSigoQueryClient } from "@sigo/state/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { View } from "react-native";
import { toByteArray } from "react-native-quick-base64";

import { BotAttachments, BotAttachmentsProvider } from "../../../bots/bot-attachments.tsx";
import { LocalTaskFiles } from "../../../bots/bot-file-row.tsx";
import { BotOwnerMessage } from "../../../bots/bot-owner-message.tsx";
import { BotPictureViewer } from "../../../bots/bot-picture-viewer.tsx";
import { CannotSeeImages } from "../../../bots/bot-sight.tsx";
import { FIXED_NOW, noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";

// What is in the pictures of the board, 320 by 200, in grays that show on a light and on a dark ground.
export const ART = {
  page: "iVBORw0KGgoAAAANSUhEUgAAAUAAAADICAMAAACu2siZAAAAD1BMVEUAAAB4eIB6eoJoaHB4eID+Xs3pAAAABXRSTlMAOP//ZJCXuiEAAAFFSURBVHja7d3RCYAwDEXRaN1/ZiewFCqSxHNHOF95UDRCkiRJkiRJkiRJix0FAwgQIECAAAECBAgQIECAAAECBAgQIECAAAECfAPw3A4gQIAAAQIECBAgQEvEEgEIECBAgAABAgQIECBAgAABzgGvRAEECBAgQIAAAboDAQIECBAgQIAAAQLstUQAAgQIECBAgADdgQABAgQIECBAgAABAgQIECBAgAABAgQIEOCfAEeiAAIECBAgQIAAAQIECBAgQIAAAQIECBAgQIAAAQIECBAgQIDdAD3tAAgQIECAAAECBAgQIECAAAECBAgQIECA3wDm+VIgQIAAAQIECBCgOxAgQIAAAQIECBAgwLpLxA+aAQIECBAgQIDuQIAAAQIECBAgQIAAAQIECBAgQIAAAQIECBAgQIAAAQIECBAgQIAAAT50A1mvxN3vv9uXAAAAAElFTkSuQmCC",
  log: "iVBORw0KGgoAAAANSUhEUgAAAUAAAADICAMAAACu2siZAAAAD1BMVEUAAAB4eIB6eoJoaHB4eID+Xs3pAAAABXRSTlMAOP//ZJCXuiEAAADYSURBVHja7dzBDQAhCEVBtf+itQSiBwPMlPBO+zHZMXkyJBBQQAEFREABSwRcVwQUUEABBRRQQAF9BwooIAIKKKCARAMCAAAAAMAPTu4CCiiggAIKKKCHbwAAAGzhFAtXQAEFFFBAAQUEAACAoMUhoIACCiiggAImDAgAAIALdfdNK6CAAgoooIACAgAAQMotLKCAAgoooIACCggAAEAdswUBBRRQQAEFFNBfqAEAAPjPOhVQQAEFFFBAAQEAAKD2Fi6zrwUUUEABBRRQQFduAAAAAAAAAAA2DHJW84omElQAAAAASUVORK5CYII=",
  table:
    "iVBORw0KGgoAAAANSUhEUgAAAUAAAADICAMAAACu2siZAAAAD1BMVEUAAAB4eIB6eoJoaHB4eID+Xs3pAAAABXRSTlMAOP//ZJCXuiEAAAC/SURBVHja7drRDUAREEVB9F+0EiRYYs008JLz590tBQAAAAAgtTpFNwEF/CNgCyaggAIKKKCAAgoooIACCugpJ6CAAgoIAAAAAADn1S1OfGPl93vgHCuggAIKKKCAAt4KCAAAAAAAAENWObOmgAIKKKCAArqNAQAAAAAAICurnFlTQAEFFFBAAd3GAAAAAAAAkJVVzqwpoIACCiiggG5jAAAAAAAAyMoqZ9YUUEABBRRQQLcxAAAAAAAAAADAozp4Si+rcRy58QAAAABJRU5ErkJggg==",
} as const;

const PLACE = { botId: "iris", conversationId: "iris" };
/** Every picture is in the cache, so nothing is ever read. */
export const TARGET = { environmentKey: "gallery", environmentId: "gallery" } as BotActionTarget;
const cache = createSigoQueryClient();

cache.setQueryData(copiesLeftKey({ ...PLACE, target: TARGET }, "copy"), ["Claude Code"]);

function keep(id: string, data: Uint8Array, mediaType: string) {
  for (const conversationId of [PLACE.conversationId, "0"])
    for (const form of ["preview", "original"] as const)
      cache.setQueryData(
        botAttachmentQueryOptions({ ...PLACE, conversationId, target: TARGET }, id, form).queryKey,
        { data, mediaType },
      );
}

function picture(id: string, name: string, art: keyof typeof ART) {
  keep(id, toByteArray(ART[art]), "image/png");
  return {
    id,
    name,
    mediaType: "image/png",
    size: 421_888,
    kind: { type: "image", width: 1440, height: 900 },
    bytes: { state: "kept" },
    quoted: false,
  } as const;
}

function file(id: string, name: string, size: number): BotAttachment {
  keep(id, new TextEncoder().encode("id,amount\n1,20\n"), "text/csv");
  return {
    id,
    name,
    size,
    mediaType: "text/csv",
    kind: { type: "file" },
    bytes: { state: "kept" },
    quoted: false,
  };
}

const pay = picture("pay", "safari-pay.png", "page");
const log = picture("log", "safari-console.png", "log");
const chrome = picture("chrome", "chrome-pay.png", "page");
export const EXPORT_PICTURE = picture("export", "payout-export.png", "table");
export const EXPORT_FILE = file("november", "payouts-november.csv", 1_258_291);
const ten = [pay, log, chrome, EXPORT_PICTURE, log, pay, EXPORT_PICTURE, chrome, log, pay].map(
  (one, index) =>
    picture(
      `ten-${index}`,
      one.name,
      one === log ? "log" : one === EXPORT_PICTURE ? "table" : "page",
    ),
);
const files = [
  file("december", "receipts-december.csv", 1_258_291),
  file("retry", "receipts-that-support-heard-about-after-the-webhook-retry.csv", 86_016),
];
const skipped: readonly SkippedAttachment[] = [
  { name: "pay-click.mov", reason: "not_accepted" },
  { name: "safari-trace.zip", reason: "too_large" },
];

const TASK_FILES: readonly TaskAttachment[] = [
  { conversationId: PLACE.conversationId, attachment: pay },
  {
    conversationId: PLACE.conversationId,
    attachment: {
      ...EXPORT_FILE,
      bytes: { state: "awaited", environmentId: "former", computerName: "MacBook Pro" },
    },
  },
  {
    conversationId: PLACE.conversationId,
    attachment: { ...log, bytes: { state: "removed", reason: "by_owner" } },
  },
];

export function GalleryAttachments({
  live = true,
  children,
}: {
  readonly live?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <QueryClientProvider client={cache}>
      <BotAttachmentsProvider
        target={TARGET}
        live={live}
        botName="Iris"
        computerName="Cloud computer"
        items={[]}
      >
        {children}
      </BotAttachmentsProvider>
    </QueryClientProvider>
  );
}

function message(
  text: string,
  attachments: readonly BotAttachment[],
  more: {
    readonly via?: true;
    readonly skipped?: readonly SkippedAttachment[];
    readonly cannotSee?: true;
  } = {},
) {
  const item: Extract<BotConversationItem, { kind: "user_message" }> = {
    ...PLACE,
    id: "owner",
    kind: "user_message",
    turnId: "owner",
    seq: 1,
    createdAt: FIXED_NOW,
    text,
    source: more.via ? { kind: "chat_account", label: "Lark" } : { kind: "trusted_device" },
    attachments,
    skippedAttachments: more.skipped,
  };
  return (
    <BotOwnerMessage
      delivery={{ state: "delivered" }}
      onAction={noop}
      botId="iris"
      computerName="MacBook Pro"
      online
      item={item}
      botName="Iris"
      sight={
        more.cannotSee && <CannotSeeImages place="message" botName="Iris" onChangeModel={noop} />
      }
    />
  );
}

const outside = (attachments: readonly BotAttachment[]) => (
  <BotAttachments {...PLACE} attachments={attachments} side="start" />
);

const ask = "People can\u2019t pay in Safari. Can you look?";
const without = (reason: "by_owner" | "no_room" | "not_moved") =>
  message(ask, [{ ...pay, id: reason, bytes: { state: "removed", reason } }]);
const gone = {
  removedByYou: without("by_owner"),
  removedCopyLeft: message("Which of these arrived twice?", [
    {
      ...file("copy", "receipts-december.csv", 1_258_291),
      bytes: { state: "removed", reason: "by_owner" },
    },
  ]),
  removedForRoom: without("no_room"),
  notMoved: without("not_moved"),
};
const STATES: Readonly<Record<string, ReactNode>> = {
  picture: message(ask, [pay]),
  pictures: message("Nothing happens in Safari. In Chrome it works.", [pay, log, chrome]),
  picturesTen: message("Every step from the cart to the receipt.", ten),
  file: message("Which of these arrived twice?", files),
  skipped: message(ask, [pay], { via: true, skipped }),
  viaLark: message(ask, [pay], { via: true }),
  cannotSee: message(ask, [pay], { cannotSee: true }),
  ...gone,
  // This device has shown the first one before.
  away: message("Nothing happens in Safari. In Chrome it works.", [
    pay,
    { ...log, id: "new-log" },
    { ...chrome, id: "new-chrome" },
  ]),
  outside: outside([EXPORT_PICTURE]),
  outsideFile: outside([EXPORT_FILE]),
};

export const attachmentGalleryEntries: readonly GalleryEntry[] = [
  {
    component: "BotAttachments",
    states: Object.entries(STATES).map(([state, shown]) => ({
      label: `state=${state}`,
      render: () => (
        <GalleryAttachments live={state !== "away"}>
          <View className="bg-surface-canvas p-4">{shown}</View>
        </GalleryAttachments>
      ),
    })),
  },
  {
    component: "LocalTaskFiles",
    states: [
      {
        label: "state=taskFilesAwaited",
        render: () => (
          <QueryClientProvider client={cache}>
            <View className="bg-surface-modal p-4">
              <LocalTaskFiles target={TARGET} live botId={PLACE.botId} files={TASK_FILES} />
            </View>
          </QueryClientProvider>
        ),
      },
    ],
  },
  {
    component: "BotPictureViewer",
    states: [
      {
        label: "state=pictureOpen",
        render: () => (
          <QueryClientProvider client={cache}>
            <View className="h-[800px]">
              <BotPictureViewer
                place={{ ...PLACE, target: TARGET }}
                pictures={[pay, log, chrome]}
                first={pay.id}
                own
                live
                botName="Iris"
                computerName="Cloud computer"
                onClose={noop}
              />
            </View>
          </QueryClientProvider>
        ),
      },
    ],
  },
];
