import type * as React from "react";

import { ChatComposer, MessageComposer, RequestCard } from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GALLERY_REQUEST, GALLERY_REQUEST_OPTIONS, GALLERY_REQUEST_QUESTION } from "../fixtures.ts";
import { GalleryState } from "../gallery-frame.tsx";
import { REQUEST_MODES } from "./chat-stream.tsx";

// Request card and capsule composer states; both sit in the Chat view or the Bot chat footer.

const noop = () => undefined;

/** The request as it shows: inside the composer, above its text field (decision 0117). */
function InComposer({ refused, children }: { refused?: string; children: React.ReactNode }) {
  return (
    <div className="w-140 bg-surface-card">
      <ChatComposer onSend={noop} question={children} refused={refused} />
    </div>
  );
}

function RequestCardGallery() {
  return (
    <>
      {REQUEST_MODES.map(({ mode, options }) => (
        <GalleryState key={mode} title="Desk request card" code={`requestMode=${mode}`}>
          <InComposer
            refused={options ? "Pick an option to continue" : "Answer in the terminal to continue"}
          >
            <RequestCard {...GALLERY_REQUEST} options={options} onKey={noop} onTerminal={noop} />
          </InComposer>
        </GalleryState>
      ))}
      {/* Decision 0119: Claude Code's question tool gives the header, each option's description, and Other reply. */}
      <GalleryState title="Desk request card" code="requestMode=question">
        <InComposer refused="Pick an option to continue">
          <RequestCard
            {...GALLERY_REQUEST}
            {...GALLERY_REQUEST_QUESTION}
            onKey={noop}
            onTerminal={noop}
          />
        </InComposer>
      </GalleryState>
      <GalleryState title="Desk request card" code="requestMode=terminal">
        <InComposer refused="Answer in the terminal to continue">
          <RequestCard {...GALLERY_REQUEST} inTerminal onKey={noop} onTerminal={noop} />
        </InComposer>
      </GalleryState>
      {/* Decision 0092: answered elsewhere, the request shows who answered and what, then leaves. */}
      <GalleryState title="Answered on another device" code="requestMode=options settled">
        <InComposer>
          <RequestCard
            {...GALLERY_REQUEST}
            options={GALLERY_REQUEST_OPTIONS}
            settled={{ device: "iPhone", answer: { key: "1" } }}
            onKey={noop}
            onTerminal={noop}
          />
        </InComposer>
      </GalleryState>
      <GalleryState title="Answered in the terminal" code="settled device=null">
        <InComposer>
          <RequestCard
            {...GALLERY_REQUEST}
            settled={{ device: null }}
            onKey={noop}
            onTerminal={noop}
          />
        </InComposer>
      </GalleryState>
      <GalleryState title="Waiting, just started" code="waitedSince=now">
        <InComposer refused="Answer in the terminal to continue">
          <RequestCard
            {...GALLERY_REQUEST}
            waitedSince={GALLERY_REQUEST.now}
            onKey={noop}
            onTerminal={noop}
          />
        </InComposer>
      </GalleryState>
    </>
  );
}

// Capsule message composer (decision 0055): bottom of Bot chat, width matches DeskBotChat 680px column.
function MessageComposerGallery() {
  return (
    <>
      <GalleryState title="Full: attach, voice, send" code="onAttach onVoice">
        <div className="w-170 bg-surface-ground p-4">
          <MessageComposer
            label="Message Iris"
            placeholder="Message Iris"
            onSend={noop}
            onAttach={noop}
            onVoice={noop}
          />
        </div>
      </GalleryState>
      <GalleryState title="Send only" code="onSend">
        <div className="w-170 bg-surface-ground p-4">
          <MessageComposer label="Message Iris" placeholder="Message Iris" onSend={noop} />
        </div>
      </GalleryState>
      <GalleryState title="Disabled" code="disabled">
        <div className="w-170 bg-surface-ground p-4">
          <MessageComposer
            label="Message Iris"
            placeholder="Iris is paused"
            onSend={noop}
            onAttach={noop}
            onVoice={noop}
            disabled
          />
        </div>
      </GalleryState>
    </>
  );
}

export const chatComposeEntries = {
  "message-composer": { covers: [MessageComposer], render: MessageComposerGallery },
  "request-card": { covers: [RequestCard, ChatComposer], render: RequestCardGallery },
} satisfies GalleryGroup;
