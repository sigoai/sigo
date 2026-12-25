import { useChat } from "@sigo/conversations/headless";
import { useState } from "react";

import { createChatDrafts } from "../../ui/chat-drafts.ts";
import { ChatThread } from "../../ui/chat-thread.tsx";
import { AgentMark, MessageActions, MessageComposer } from "../../ui/index.ts";
// oxlint-disable-next-line sigo/no-test-doubles -- The Gallery is a development page; production bundles leave it out.
import { fakeChat, type FakeChatScript } from "../../ui/testing/fake-chat.ts";
import type { GalleryGroup } from "../entry.ts";
import { GALLERY_CHAT_CARDS, GALLERY_CHAT_THREADS } from "../fixtures.ts";
import { GalleryState } from "../gallery-frame.tsx";

const noop = () => undefined;
const FILES = { onOpenFile: noop, onViewChanges: noop, searchFiles: async () => [] };

/** The whole view on a scripted computer, so the states are what the protocol can really say. */
function Chat({ script, className }: { script: FakeChatScript; className: string }) {
  const [{ chat }] = useState(() => fakeChat(script));
  const [draftSlot] = useState(() => createChatDrafts().slot("gallery"));
  return (
    <div className={`flex w-180 ${className}`}>
      <ChatThread
        chat={chat}
        snapshot={useChat(chat, 100)}
        app="claude-code"
        agentName="Claude Code"
        computer="MacBook Pro"
        folder="sigo"
        files={FILES}
        draftSlot={draftSlot}
      />
    </div>
  );
}

function ChatThreadGallery() {
  return (
    <>
      <GalleryState title="A finished turn" code="state=result">
        <Chat script={GALLERY_CHAT_THREADS.result} className="h-240" />
      </GalleryState>
      <GalleryState title="Working, with its plan and a queued message" code="state=working">
        <Chat script={GALLERY_CHAT_THREADS.working} className="h-160" />
      </GalleryState>
      <GalleryState title="A new conversation" code="state=notStarted">
        <Chat script={GALLERY_CHAT_THREADS.notStarted} className="h-120" />
      </GalleryState>
      <GalleryState title="A conversation Sigo cannot read" code="state=unavailable">
        <Chat script={GALLERY_CHAT_THREADS.unavailable} className="h-80" />
      </GalleryState>
    </>
  );
}

function ChatCardGallery() {
  return Object.entries(GALLERY_CHAT_CARDS).map(([state, script]) => (
    <GalleryState key={state} title="Bottom card" code={`state=${state}`}>
      <Chat script={script} className="h-140" />
    </GalleryState>
  ));
}

/** ChatComposer `state=plus`: a click on the first button opens it. */
function ChatComposerPlusGallery() {
  return (
    <GalleryState title="Chat composer" code="state=plus">
      <div data-gallery-trigger>
        <Chat script={{ status: { phase: { case: "idle", value: {} } } }} className="h-80" />
      </div>
    </GalleryState>
  );
}

// Bot chat composer (DeskBotChat board): the bottom stack's 720 column with its 12px padding, on the session card.
function MessageComposerGallery() {
  return (
    <>
      <GalleryState title="Attach and send" code="onAttach">
        <div className="w-180 bg-surface-card p-3">
          <MessageComposer
            label="Message Iris"
            placeholder="Message Iris"
            onSend={noop}
            onAttach={noop}
          />
        </div>
      </GalleryState>
      <GalleryState title="Send only" code="onSend">
        <div className="w-180 bg-surface-card p-3">
          <MessageComposer label="Message Iris" placeholder="Message Iris" onSend={noop} />
        </div>
      </GalleryState>
      <GalleryState title="Disabled" code="disabled">
        <div className="w-180 bg-surface-card p-3">
          <MessageComposer
            label="Message Iris"
            placeholder="Iris is paused"
            onSend={noop}
            onAttach={noop}
            disabled
          />
        </div>
      </GalleryState>
    </>
  );
}

export const chatEntries = {
  "chat-thread": { covers: [AgentMark], render: ChatThreadGallery },
  "chat-card": { covers: [], render: ChatCardGallery },
  "chat-composer-plus": { covers: [], render: ChatComposerPlusGallery },
  "message-composer": { covers: [MessageComposer, MessageActions], render: MessageComposerGallery },
} satisfies GalleryGroup;
