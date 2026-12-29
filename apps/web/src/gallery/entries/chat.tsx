import { useChat } from "@sigo/conversations/headless";
import { useEffect, useRef, useState } from "react";

import { ChatComposer } from "../../ui/chat-composer.tsx";
import { createChatDrafts } from "../../ui/chat-drafts.ts";
import { ChatThread } from "../../ui/chat-thread.tsx";
import { AgentMark, MessageActions, MessageComposer } from "../../ui/index.ts";
// oxlint-disable-next-line sigo/no-test-doubles -- The Gallery is a development page; production bundles leave it out.
import { fakeChat, type FakeChatScript } from "../../ui/testing/fake-chat.ts";
import type { GalleryGroup } from "../entry.ts";
import {
  GALLERY_CHAT_CARDS,
  GALLERY_CHAT_COMMANDS,
  GALLERY_CHAT_SETTINGS,
  GALLERY_CHAT_STATUS,
  GALLERY_CHAT_THREADS,
} from "../fixtures.ts";
import { GalleryState } from "../gallery-frame.tsx";
import { NO_IMAGES } from "./bot-dock.tsx";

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

/** Types into the message field and presses its keys as a person does, so the menu is the real one. */
async function typeInto(
  field: HTMLTextAreaElement,
  { words, up, signal }: { words: string; up: number; signal: AbortSignal },
) {
  field.setRangeText(words, 0, field.value.length, "end");
  field.dispatchEvent(new Event("input", { bubbles: true }));
  for (let pressed = 0; pressed < up;) {
    await new Promise(requestAnimationFrame);
    if (signal.aborted) return;
    if (!field.getAttribute("aria-activedescendant")) continue;
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    pressed += 1;
  }
}

/** The message field alone, on the frame of its board. */
function ComposerMenu({ agent, typed, up = 0, read }: (typeof GALLERY_CHAT_COMMANDS)[number]) {
  const [{ chat }] = useState(() =>
    fakeChat({
      status: {
        ...GALLERY_CHAT_STATUS,
        phase: { case: "idle", value: {} },
        settings: GALLERY_CHAT_SETTINGS[agent],
      },
      replies: { ReadCommands: read },
    }),
  );
  const [draftSlot] = useState(() => createChatDrafts().slot("gallery"));
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const field = frame.current?.querySelector("textarea");
    const controller = new AbortController();
    if (field) void typeInto(field, { words: typed, up, signal: controller.signal });
    return () => controller.abort();
  }, [typed, up]);
  return (
    <div ref={frame} className="flex h-95 w-160 flex-col justify-end bg-surface-pane px-3 pb-1.5">
      <ChatComposer
        chat={chat}
        agentName={agent === "codex" ? "Codex" : "Claude Code"}
        folder="sigo"
        status={useChat(chat, 0).state?.status}
        target={{ kind: "message" }}
        top={undefined}
        draftSlot={draftSlot}
        searchFiles={FILES.searchFiles}
        onBlank={noop}
      />
    </div>
  );
}

function ChatComposerCommandsGallery() {
  return GALLERY_CHAT_COMMANDS.map((menu) => (
    <GalleryState
      key={`${menu.agent}-${menu.state}`}
      title="Commands and skills"
      code={`agent=${menu.agent} state=${menu.state}`}
    >
      <ComposerMenu {...menu} />
    </GalleryState>
  ));
}

// Bot chat composer (DeskBotChat board): the bottom stack's 720 column with its 12px padding, on the session card.
function MessageComposerGallery() {
  return (
    <>
      <GalleryState title="Attach and send" code="images">
        <div className="w-180 bg-surface-card p-3">
          <MessageComposer name="Iris" onSend={noop} images={NO_IMAGES} />
        </div>
      </GalleryState>
      <GalleryState title="Send only" code="onSend">
        <div className="w-180 bg-surface-card p-3">
          <MessageComposer name="Iris" onSend={noop} />
        </div>
      </GalleryState>
      <GalleryState title="What the words are for" code="about">
        <div className="w-180 bg-surface-card p-3">
          <MessageComposer
            name="Iris"
            about={{ text: "What should change?", clear: "Do not ask for changes", onClear: noop }}
            onSend={noop}
            images={NO_IMAGES}
          />
        </div>
      </GalleryState>
      <GalleryState title="Disabled" code="disabled">
        <div className="w-180 bg-surface-card p-3">
          <MessageComposer
            name="Iris"
            placeholder="Iris is paused"
            onSend={noop}
            images={NO_IMAGES}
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
  "chat-composer-commands": { covers: [], render: ChatComposerCommandsGallery },
  "message-composer": { covers: [MessageComposer, MessageActions], render: MessageComposerGallery },
} satisfies GalleryGroup;
