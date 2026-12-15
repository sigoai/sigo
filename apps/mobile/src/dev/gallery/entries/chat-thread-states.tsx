import { useWindowDimensions, View, type ViewProps } from "react-native";

import { ChatThread } from "../../../ui/index.ts";
import { CHAT_REQUEST, CHAT_THREAD_ENTRIES, noop, sent } from "../fixtures.ts";
import type { GalleryState } from "../gallery-types.ts";

export function ChatGalleryFrame({ children }: { readonly children: ViewProps["children"] }) {
  const { height } = useWindowDimensions();
  return <View style={{ height: Math.min(720, height - 40) }}>{children}</View>;
}

export const chatComposerAndBackgroundStates: readonly GalleryState[] = [
  ...(["short", "typing", "mention", "image"] as const).map((state) => ({
    label: `IOSChat composer=${state}`,
    render: () => (
      <ChatGalleryFrame>
        <ChatThread
          entries={CHAT_THREAD_ENTRIES}
          autoFocus={state !== "image"}
          draft={
            {
              short: "hello",
              typing:
                "Use the settled state from the board, run design:check, then send me the renders before committing.",
              mention: "Make the running strip match @chat-th",
              image: "Make the card match this",
            }[state]
          }
          request={state === "typing" ? CHAT_REQUEST : undefined}
          searchFiles={
            state === "mention"
              ? async () => [
                  {
                    name: "ChatThread.dc.html",
                    mention: "docs/design/ChatThread.dc.html",
                    dir: "docs/design",
                    matches: [[0, 10]],
                  },
                  {
                    name: "chat-thread.tsx",
                    mention: "apps/web/src/ui/chat-thread.tsx",
                    dir: "apps/web/src/ui",
                    matches: [[0, 7]],
                  },
                  {
                    name: "ChatThread.tsx",
                    mention: "apps/mobile/src/ui/patterns/chat-thread/ChatThread.tsx",
                    dir: "apps/mobile/src/ui/patterns",
                    matches: [[0, 10]],
                  },
                  {
                    name: "chat-thread.spec.md",
                    mention: "apps/web/src/ui/chat-thread.spec.md",
                    dir: "apps/web/src/ui",
                    matches: [[0, 7]],
                  },
                ]
              : undefined
          }
          images={
            state === "image"
              ? {
                  items: [
                    { id: "first", uri: "", status: "ready" },
                    { id: "second", uri: "", status: "uploading" },
                  ],
                  pending: true,
                  failed: false,
                  onRemove: noop,
                }
              : undefined
          }
          onSend={sent}
          onKey={noop}
          onTerminal={noop}
          onInbox={noop}
          onAttach={noop}
        />
      </ChatGalleryFrame>
    ),
  })),
  ...(["agents", "collapsed"] as const).map((activity) => ({
    label: `IOSChat activity=${activity}`,
    render: () => (
      <ChatGalleryFrame>
        <ChatThread
          entries={[
            ...CHAT_THREAD_ENTRIES,
            ...Array.from({ length: activity === "collapsed" ? 4 : 2 }, (_, index) => ({
              kind: "subagent" as const,
              id: `active-${index}`,
              agent: {
                type: index % 2 === 0 ? "Explore" : "Review",
                task:
                  index % 2 === 0
                    ? "Find transcript record kinds"
                    : "Check ChatThread against its board",
                status: "running" as const,
                background: true,
                meta: "Background",
                toolCount: index % 2 === 0 ? 9 : 4,
                durationMs: index % 2 === 0 ? 134_000 : 48_000,
                activity: {
                  verb: "Read",
                  subject: index % 2 === 0 ? "subagents/agent-a3f.jsonl" : "ChatThread.dc.html",
                },
                tools: [],
              },
            })),
          ]}
          onSend={sent}
          onKey={noop}
          onTerminal={noop}
          onInbox={noop}
          onAttach={noop}
        />
      </ChatGalleryFrame>
    ),
  })),
];
