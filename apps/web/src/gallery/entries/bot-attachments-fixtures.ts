import type { BotAttachment, BotPicture, SkippedAttachment } from "@sigo/bots/contract";
import {
  copiesLeftKey,
  botAttachmentQueryOptions,
  type AttachmentPlace,
} from "@sigo/bots/headless";
// oxlint-disable-next-line sigo/no-test-doubles -- The Gallery is a development page; production bundles leave it out.
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createSigoQueryClient } from "@sigo/state/react";

import type { AttachmentReach } from "../../features/bots/bot-message-attachments.tsx";

// The sample pictures of the BotAttachments board, drawn in the theme of the page. Nothing is read from a computer.

export const GALLERY_REACH: AttachmentReach = {
  target: {
    environmentKey: "gallery",
    rpc: createFakeRpcClient(() => Promise.reject(new Error("The Gallery has no computer."))),
  },
  online: true,
  computerName: "Cloud computer",
};

export const GALLERY_MESSAGE = { botId: "iris", conversationId: "iris" };

type Bar = readonly [x: number, y: number, w: number, h: number, fill: string, r?: number];
const STRONG = "--fg-subtle";
const SOFT = "--fill-strong";
const MUTED = "--fg-muted";

const ARTS = {
  page: [
    [70, 20, 180, 190, SOFT, 12],
    [90, 40, 66, 9, STRONG],
    [90, 62, 140, 7, SOFT],
    [90, 78, 112, 7, SOFT],
    [90, 104, 140, 26, MUTED, 13],
    [90, 148, 90, 7, SOFT],
    [90, 164, 140, 7, SOFT],
  ],
  log: [
    [0, 0, 320, 22, SOFT, 0],
    [14, 8, 54, 7, STRONG],
    [14, 40, 210, 7, SOFT],
    [14, 58, 168, 7, SOFT],
    [14, 76, 262, 7, STRONG],
    [30, 94, 190, 7, STRONG],
    [30, 112, 142, 7, STRONG],
    [14, 130, 230, 7, SOFT],
    [14, 148, 120, 7, SOFT],
    [14, 166, 204, 7, SOFT],
  ],
  table: [
    [20, 20, 96, 10, STRONG],
    [246, 16, 54, 18, SOFT, 9],
    ...[52, 80, 108, 136, 164].flatMap((y): readonly Bar[] => [
      [20, y, 70, 7, SOFT],
      [120, y, 96, 7, SOFT],
      [250, y, 50, 7, STRONG],
    ]),
  ],
} satisfies Record<string, readonly Bar[]>;
type Art = keyof typeof ARTS;

const color = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function draw(art: Art): Uint8Array {
  const canvas = document.createElement("canvas");
  canvas.width = 1440;
  canvas.height = 900;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("The Gallery needs a canvas.");
  context.scale(4.5, 4.5);
  context.fillStyle = color("--surface-ground");
  context.fillRect(0, 0, 320, 200);
  for (const [x, y, w, h, fill, r = 4] of ARTS[art] as readonly Bar[]) {
    context.fillStyle = color(fill);
    context.beginPath();
    context.roundRect(x, y, w, h, r);
    context.fill();
  }
  const [, base64 = ""] = canvas.toDataURL("image/png").split(",");
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
}

const kept = { mediaType: "image/png", bytes: { state: "kept" }, quoted: false } as const;

function picture(id: string, name: string, art: Art): BotPicture & { readonly art: Art } {
  const kind = { type: "image", width: 1440, height: 900 } as const;
  return { ...kept, id, name, size: 421_888, kind, art };
}

const file = (id: string, name: string, size: number): BotAttachment => ({
  ...kept,
  id,
  name,
  size,
  mediaType: "text/csv",
  kind: { type: "file" },
});

const NAMED = {
  pay: ["safari-pay.png", "page"],
  log: ["safari-console.png", "log"],
  chrome: ["chrome-pay.png", "page"],
  slow: ["payout-export.png", "table"],
} as const;
const pictures = (...names: readonly (keyof typeof NAMED)[]) =>
  names.map((name, index) => picture(`${name}-${String(index)}`, NAMED[name][0], NAMED[name][1]));

const pay = pictures("pay");
export const PICTURES = pictures("pay", "log", "chrome");
const skipped: readonly SkippedAttachment[] = [
  { name: "pay-click.mov", reason: "not_accepted" },
  { name: "safari-trace.zip", reason: "too_large" },
];

/** The same pictures as files that the person chose. */
export const chosenFiles = (...names: readonly (keyof typeof NAMED)[]): readonly File[] =>
  names.map(
    (name) =>
      new File([new Uint8Array(draw(NAMED[name][1]))], NAMED[name][0], { type: "image/png" }),
  );

interface SampleMessage {
  readonly state: string;
  readonly title: string;
  readonly text: string;
  readonly attachments: readonly BotAttachment[];
  readonly via?: string;
  /** The computer is offline. */
  readonly away?: true;
  readonly cannotSee?: true;
  readonly skippedAttachments?: readonly SkippedAttachment[];
}

const ASK = "People can\u2019t pay in Safari. Can you look?";

export const SAMPLE_MESSAGES: readonly SampleMessage[] = [
  { state: "picture", title: "One picture", text: ASK, attachments: pay },
  {
    state: "pictures",
    title: "Several pictures",
    text: "Nothing happens in Safari. In Chrome it works.",
    attachments: PICTURES,
  },
  {
    state: "file",
    title: "Files",
    text: "Which of these arrived twice?",
    attachments: [
      file("csv", "receipts-december.csv", 1_258_291),
      file("long", "receipts-that-support-heard-about-after-the-webhook-retry.csv", 86_016),
    ],
  },
  {
    state: "skipped",
    title: "Not added",
    text: ASK,
    attachments: pay,
    via: "Lark",
    skippedAttachments: skipped,
  },
  { state: "viaLark", title: "From a chat app", text: ASK, attachments: pay, via: "Lark" },
  {
    state: "cannotSee",
    title: "The model cannot see",
    text: ASK,
    attachments: pay,
    cannotSee: true,
  },
];

const gone = (state: string, title: string, reason: "by_owner" | "no_room" | "not_moved") =>
  ({
    state,
    title,
    text: ASK,
    attachments: [
      { ...picture(state, "safari-pay.png", "page"), bytes: { state: "removed", reason } },
    ],
  }) satisfies SampleMessage;

/** The bytes are not there. */
export const GONE_MESSAGES: readonly SampleMessage[] = [
  gone("removedByYou", "Removed by the owner", "by_owner"),
  {
    state: "removedCopyLeft",
    title: "Removed on this device, and a copy may be left",
    text: "Which of these arrived twice?",
    attachments: [
      {
        ...file("copy", "receipts-december.csv", 1_258_291),
        bytes: { state: "removed", reason: "by_owner" },
      },
    ],
  },
  gone("removedForRoom", "Removed for newer ones", "no_room"),
  gone("notMoved", "Left behind by a move", "not_moved"),
  {
    state: "away",
    title: "The computer is offline, and this device has shown the first one",
    text: "Nothing happens in Safari. In Chrome it works.",
    away: true,
    attachments: [...pay, picture("new-log", ...NAMED.log), picture("new-chrome", ...NAMED.chrome)],
  },
];

export const TEN_PICTURES: SampleMessage = {
  state: "picturesTen",
  title: "Ten pictures",
  text: "Every step from the cart to the receipt.",
  attachments: pictures(
    "pay",
    "log",
    "chrome",
    "slow",
    "log",
    "pay",
    "slow",
    "chrome",
    "log",
    "pay",
  ),
};

export const OUTSIDE = {
  outside: pictures("slow"),
  outsideFile: [file("november", "payouts-november.csv", 1_258_291)],
};

/** A cache in which this device has read every sample picture before. */
export function readPictures() {
  const queries = createSigoQueryClient();
  const bytes = { page: draw("page"), log: draw("log"), table: draw("table") };
  const place: AttachmentPlace = { target: GALLERY_REACH.target, ...GALLERY_MESSAGE };
  for (const [art, data] of Object.entries(bytes))
    for (const [name, [, of]] of Object.entries(NAMED))
      if (of === art)
        for (let index = 0; index < 10; index += 1)
          for (const form of ["preview", "original"] as const)
            queries.setQueryData(
              botAttachmentQueryOptions(place, `${name}-${String(index)}`, form).queryKey,
              { data, mediaType: "image/png" },
            );
  queries.setQueryData(copiesLeftKey(place, "copy"), ["Claude Code"]);
  return queries;
}
