import type { BotPicture } from "@sigo/bots/contract";
import { useBotPicture } from "@sigo/bots/headless";
import { QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

import { MessageAttachments } from "../../features/bots/bot-message-attachments.tsx";
import { BotUserMessage } from "../../features/bots/bot-user-message.tsx";
import { CannotSeeLine } from "../../features/bots/message-sight.tsx";
import {
  FileRow,
  MessageNote,
  MessagePictures,
  PictureTile,
  PictureViewer,
  SkippedAttachmentNotes,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";
import {
  GALLERY_MESSAGE,
  GALLERY_REACH,
  GONE_MESSAGES,
  OUTSIDE,
  PICTURES,
  SAMPLE_MESSAGES,
  TEN_PICTURES,
  readPictures,
} from "./bot-attachments-fixtures.ts";

const noop = () => undefined;

function Pictures({ children }: { readonly children: ReactNode }) {
  const [queries] = useState(readPictures);
  return <QueryClientProvider client={queries}>{children}</QueryClientProvider>;
}

/** The ground and the margins of the board. */
function Ground({ children }: { readonly children: ReactNode }) {
  return <div className="box-border w-full max-w-170 bg-surface-pane p-4">{children}</div>;
}

function Sample({ message }: { readonly message: (typeof SAMPLE_MESSAGES)[number] }) {
  const { state, title, via, away, cannotSee, ...said } = message;
  return (
    <GalleryState title={title} code={`state=${state}`}>
      <Ground>
        <BotUserMessage
          delivery={{ state: "delivered" }}
          onAction={noop}
          botId="iris"
          botName="Iris"
          reach={{ ...GALLERY_REACH, online: !away }}
          sight={cannotSee && <CannotSeeLine botName="Iris" onChangeModel={noop} />}
          item={{
            ...GALLERY_MESSAGE,
            ...said,
            kind: "user_message",
            id: state,
            seq: 1,
            turnId: state,
            createdAt: 0,
            source: via ? { kind: "chat_account", label: via } : { kind: "trusted_device" },
          }}
        />
      </Ground>
    </GalleryState>
  );
}

const [first] = PICTURES;

export const botAttachmentsEntries = {
  "bot-attachments": {
    covers: [FileRow, MessageNote, MessagePictures, PictureTile, SkippedAttachmentNotes],
    render: () => (
      <Pictures>
        {SAMPLE_MESSAGES.map((message) => (
          <Sample key={message.state} message={message} />
        ))}
      </Pictures>
    ),
  },
  "bot-attachments-more": {
    covers: [],
    render: () => (
      <Pictures>
        <Sample message={TEN_PICTURES} />
        {Object.entries(OUTSIDE).map(([state, attachments]) => (
          <GalleryState key={state} title="In an Outside conversation" code={`state=${state}`}>
            <Ground>
              <MessageAttachments
                reach={GALLERY_REACH}
                message={GALLERY_MESSAGE}
                attachments={attachments}
                side="start"
                botName="Iris"
              />
            </Ground>
          </GalleryState>
        ))}
        {first && (
          <GalleryState title="Not there yet, and not loaded">
            {[false, true].map((failed) => (
              <PictureTile
                key={String(failed)}
                picture={first}
                alone={false}
                shown={{ data: undefined, failed, retry: noop }}
                missing={undefined}
                onOpen={noop}
              />
            ))}
          </GalleryState>
        )}
      </Pictures>
    ),
  },
  "bot-attachments-gone": {
    covers: [],
    render: () => (
      <Pictures>
        {GONE_MESSAGES.map((message) => (
          <Sample key={message.state} message={message} />
        ))}
      </Pictures>
    ),
  },
  "bot-picture-open": {
    covers: [PictureViewer],
    render: () => <Pictures>{first && <OpenPicture picture={first} />}</Pictures>,
  },
} satisfies GalleryGroup;

function OpenPicture({ picture }: { readonly picture: BotPicture }) {
  const place = { ...GALLERY_MESSAGE, target: GALLERY_REACH.target };
  const original = useBotPicture(place, picture, "original", false);
  return (
    <PictureViewer
      picture={picture}
      position={0}
      count={PICTURES.length}
      original={original}
      preview={undefined}
      online
      onStep={noop}
      onSave={noop}
      onRemove={noop}
      onClose={noop}
    />
  );
}
