import { Ellipsis, PlusIcon } from "lucide-react";
import { useState } from "react";

import { RenameField } from "../../features/workbench/workbench-rename-field.tsx";
import {
  AgentMark,
  Badge,
  Button,
  ChatThread,
  PaneCard,
  PaneCardFrame,
  PaneCardHeader,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  ScrollArea,
  ScrollBar,
  type PaneCardView,
  type RequestOption,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import {
  GALLERY_CHAT_COMPOSER,
  GALLERY_CHAT_ENTRIES,
  GALLERY_REQUEST,
  GALLERY_REQUEST_OPTIONS,
  GALLERY_TERMINALS,
} from "../fixtures.ts";
import { GalleryState } from "../gallery-frame.tsx";
import { galleryMarkdown } from "./chat-stream.tsx";

const noop = () => undefined;

const PANE_CARD_STATES = ["attention", "active", "idle", "exited"] as const;

function PaneCardGallery() {
  return (
    <>
      {PANE_CARD_STATES.map((status) => (
        <GalleryState key={status} title={`status=${status}`}>
          <div className="flex gap-1.5 bg-surface-ground p-1.5">
            {[true, false].map((focused) => (
              <div key={String(focused)} className="flex h-36 w-80">
                <PaneCard
                  className="flex-1"
                  status={status}
                  focused={focused}
                  title={`${focused ? "SIGO-13" : "SIGO-22"} ${status}`}
                  agent="claude"
                  meta="claude · sigo-13 · feat/sigo-13"
                  view="terminal"
                  menu={
                    <Button size="small" variant="ghost" iconOnly aria-label="Pane menu">
                      <PlusIcon aria-hidden="true" />
                    </Button>
                  }
                >
                  <code>$ pnpm check</code>
                </PaneCard>
              </div>
            ))}
          </div>
        </GalleryState>
      ))}
      <GalleryState title="Offline">
        <div className="flex gap-1.5 bg-surface-ground p-1.5">
          <div className="flex h-36 w-80">
            <PaneCard
              className="flex-1"
              status="idle"
              focused={false}
              offline
              title="Tokyo deploy logs"
              meta="vps-tokyo"
            >
              <code>$ tail -f deploy.log</code>
            </PaneCard>
          </div>
        </div>
      </GalleryState>
      <GalleryState title="Solo visible pane">
        <div className="flex gap-1.5 bg-surface-ground p-1.5">
          <div className="flex h-36 w-80">
            <PaneCard
              className="flex-1"
              status="attention"
              focused
              solo
              title="zsh"
              meta="berth · develop"
            >
              <code>$ pwd</code>
            </PaneCard>
          </div>
        </div>
      </GalleryState>
      <GalleryState title="Shared frame (non-terminal pane)" code="PaneCardFrame + PaneCardHeader">
        <div className="flex gap-1.5 bg-surface-ground p-1.5">
          {[true, false].map((focused) => (
            <div key={String(focused)} className="flex h-36 w-80">
              <PaneCardFrame
                slot="file-pane-card"
                aria-label={`workbench-layout.tsx ${focused ? "focused" : "unfocused"}`}
                focused={focused}
                className="flex-1"
              >
                <PaneCardHeader>
                  <span className="truncate font-semibold text-fg">workbench-layout.tsx</span>
                  <span className="min-w-0 flex-1 truncate text-label text-fg-muted">
                    sigo-13 · feat/sigo-13
                  </span>
                </PaneCardHeader>
                <div className="p-3 font-mono text-label text-fg-muted">const GAP = 6;</div>
              </PaneCardFrame>
            </div>
          ))}
        </div>
      </GalleryState>
      <GalleryState title="Agent marks" code="AgentMark">
        <div className="flex flex-wrap items-center gap-3 rounded-row bg-surface-ground px-3 py-2">
          {(
            [
              "claude",
              "codex",
              "agy",
              "opencode",
              "cursor",
              "copilot",
              "gemini",
              "kimi",
              "kiro",
              "amp",
              "pi",
              "crush",
              "agent",
            ] as const
          ).map((id) => (
            <AgentMark key={id} agent={id} />
          ))}
          <AgentMark agent={null} fallback="shell" />
          <AgentMark agent="claude" size="sm" />
        </div>
      </GalleryState>
    </>
  );
}

/** PaneCard chat view (SIGO-142): controlled `view` swaps body; request card replaces the waiting bar. */
function PaneCardChatDemo({
  initial,
  chatAvailable,
  options,
}: {
  initial: PaneCardView;
  chatAvailable: boolean;
  options?: readonly RequestOption[] | undefined;
}) {
  const [view, setView] = useState<PaneCardView>(initial);
  return (
    <div className="flex h-155 w-180 bg-surface-ground p-1.5">
      <PaneCard
        className="flex-1"
        status="attention"
        focused
        title="SIGO-13 wrap-up"
        agent="claude"
        meta="claude · sigo-13 · feat/sigo-13"
        view={view}
        chatAvailable={chatAvailable}
        onView={setView}
        chat={
          <ChatThread
            bare
            entries={GALLERY_CHAT_ENTRIES}
            renderMarkdown={galleryMarkdown}
            request={{ ...GALLERY_REQUEST, options }}
            composer={GALLERY_CHAT_COMPOSER}
            onSend={noop}
            onKey={noop}
            onTerminal={() => setView("terminal")}
          />
        }
      >
        <code>$ claude</code>
      </PaneCard>
    </div>
  );
}

function PaneCardChatGallery() {
  return (
    <>
      <GalleryState
        title="Plain terminal: chat unavailable"
        code="view=terminal chatAvailable=false"
      >
        <PaneCardChatDemo initial="terminal" chatAvailable={false} />
      </GalleryState>
      <GalleryState
        title="Agent terminal: can switch to chat"
        code="view=terminal chatAvailable=true"
      >
        <PaneCardChatDemo initial="terminal" chatAvailable />
      </GalleryState>
      <GalleryState title="Chat view" code="view=chat requestMode=keys">
        <PaneCardChatDemo initial="chat" chatAvailable />
      </GalleryState>
      <GalleryState title="Chat view" code="view=chat requestMode=options">
        <PaneCardChatDemo initial="chat" chatAvailable options={GALLERY_REQUEST_OPTIONS} />
      </GalleryState>
    </>
  );
}

function ResizableGallery() {
  return (
    <GalleryState title="Horizontal and vertical">
      <div className="h-40 w-96 rounded-card border border-line">
        <ResizablePanelGroup orientation="horizontal">
          <ResizablePanel defaultSize="40%">
            <div className="p-3">Left</div>
          </ResizablePanel>
          <ResizableHandle withHandle />
          <ResizablePanel defaultSize="60%">
            <ResizablePanelGroup orientation="vertical">
              <ResizablePanel defaultSize="50%">
                <div className="p-3">Top right</div>
              </ResizablePanel>
              <ResizableHandle />
              <ResizablePanel defaultSize="50%">
                <div className="p-3">Bottom right</div>
              </ResizablePanel>
            </ResizablePanelGroup>
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
    </GalleryState>
  );
}

function ScrollAreaGallery() {
  return (
    <GalleryState title="Vertical and horizontal">
      <ScrollArea className="h-32 w-60 rounded-card border border-line">
        <div className="p-3">
          {Array.from({ length: 12 }, (_, index) => (
            <p key={index} className="m-0">{`Line ${index + 1}`}</p>
          ))}
        </div>
      </ScrollArea>
      <ScrollArea className="w-60 rounded-card border border-line whitespace-nowrap">
        <div className="flex gap-2 p-3">
          {GALLERY_TERMINALS.map((terminal) => (
            <Badge key={terminal.id}>{terminal.name}</Badge>
          ))}
        </div>
        <ScrollBar orientation="horizontal" />
      </ScrollArea>
    </GalleryState>
  );
}

function PaneCardRenameGallery() {
  const title = "Release checklist";
  return (
    <GalleryState title="Renaming a pane">
      <div className="flex h-36 w-96 bg-surface-ground p-1.5">
        <PaneCard
          className="flex-1"
          status="attention"
          focused
          title={title}
          titleEditor={
            <RenameField
              pane
              label={`Rename pane ${title}`}
              value={title}
              onDone={noop}
              onCancel={noop}
            />
          }
          agent="claude"
          meta="claude · sigo-13 · feat/sigo-13"
          menu={
            <Button size="small" variant="ghost" iconOnly aria-label="Pane menu">
              <Ellipsis aria-hidden="true" />
            </Button>
          }
        >
          <code>$ pnpm check</code>
        </PaneCard>
      </div>
    </GalleryState>
  );
}

export const layoutPaneEntries = {
  "pane-card": {
    covers: [PaneCard, PaneCardFrame, PaneCardHeader, AgentMark],
    render: PaneCardGallery,
  },
  "pane-card-rename": { covers: [PaneCard], render: PaneCardRenameGallery },
  "pane-card-chat": { covers: [PaneCard, ChatThread], render: PaneCardChatGallery },
  resizable: {
    covers: [ResizableHandle, ResizablePanel, ResizablePanelGroup],
    render: ResizableGallery,
  },
  "scroll-area": { covers: [ScrollArea, ScrollBar], render: ScrollAreaGallery },
} satisfies GalleryGroup;
