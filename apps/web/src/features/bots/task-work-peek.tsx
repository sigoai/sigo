import { formatBotRelativeTime, type TaskWorkRef } from "@sigo/bots/contract";
import type { BotActionTarget } from "@sigo/bots/headless";
import { readPastDetail, readPastRows } from "@sigo/conversations/client";
import { queryKeys } from "@sigo/state/react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { ChatSkeleton } from "../../ui/chat-start.tsx";
import { ChatStream } from "../../ui/chat-stream.tsx";
import {
  AgentMark,
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { PeekFrame } from "../peek/peek-sheet.tsx";

/** How many rows are read at once. */
const PAGE = 100;

export interface ShownTaskWork extends TaskWorkRef {
  /** The name of the Task. */
  readonly title: string;
}

/** The peek of a page: `open` shows it, and it closes by itself. */
export function useTaskWorkPeek(
  target: Pick<BotActionTarget, "environmentKey" | "rpc">,
  computer: string,
  offline: boolean,
) {
  const [work, setWork] = useState<ShownTaskWork>();
  const peek = work && (
    <TaskWorkPeek
      target={target}
      computer={computer}
      offline={offline}
      work={work}
      onClose={() => setWork(undefined)}
    />
  );
  return { open: setWork, peek };
}

/**
 * What an agent did on a Task (TaskWorkPeek board, decision 0264). It is read from what the agent wrote down on the
 * computer: nothing starts, and nothing stays when it closes.
 */
export function TaskWorkPeek({
  target,
  computer,
  offline,
  work: { agentName, conversation, endedAt, title },
  onClose,
}: {
  readonly target: Pick<BotActionTarget, "environmentKey" | "rpc">;
  readonly computer: string;
  readonly offline: boolean;
  readonly work: ShownTaskWork;
  readonly onClose: () => void;
}) {
  const now = useNow();
  const since = endedAt === undefined ? undefined : formatBotRelativeTime(endedAt, now);
  useFocusBack();
  const { rpc, environmentKey } = target;
  const { data, isPending, isFetching, fetchNextPage, hasNextPage, refetch } = useInfiniteQuery({
    queryKey: queryKeys.environment(
      environmentKey,
      "past-conversation",
      conversation.agent,
      conversation.id,
    ),
    queryFn: async ({ pageParam, signal }) =>
      (await readPastRows(rpc, conversation, { before: pageParam, rows: PAGE, signal })) ?? null,
    initialPageParam: "",
    getNextPageParam: (page) => (page?.older ? page.rows[0]?.id : undefined),
    enabled: !offline,
    gcTime: 0,
  });
  const pages = data?.pages ?? [];
  const rows = pages.toReversed().flatMap((page) => page?.rows ?? []);

  let body: ReactNode;
  if (rows.length > 0)
    body = (
      <ChatStream
        chat={{ readDetail: (id, signal) => readPastDetail(rpc, conversation, id, signal) }}
        rows={rows}
        ownSend={undefined}
        onLoadOlder={
          hasNextPage && !offline
            ? async () => {
                await fetchNextPage();
              }
            : undefined
        }
      />
    );
  else if (offline)
    body = (
      <Nothing
        title={`${computer} is offline`}
        text={`What ${agentName} did is kept there. Wake or turn on the computer, and it shows here.`}
      />
    );
  else if (isPending) body = <ChatSkeleton />;
  else if (data)
    body = (
      <Nothing
        title={`The details are no longer on ${computer}`}
        text={`${agentName} removes them after a while. The result is still on the Task.`}
      />
    );
  else
    body = (
      <Nothing title={`${computer} did not answer`} text="It may still have what you want to see.">
        <Button
          type="button"
          variant="primary"
          disabled={isFetching}
          onClick={() => void refetch()}
        >
          Try again
        </Button>
      </Nothing>
    );

  return (
    <PeekFrame
      slot="task-work-peek"
      label={`What ${agentName} did: ${title}`}
      width="fill"
      onClose={onClose}
      header={
        <>
          <AgentMark agent={conversation.agent} fallback="agent" className="size-4 flex-none" />
          <h2 className="m-0 min-w-0 truncate text-body font-medium">{title}</h2>
          <span className="flex-none text-fg-subtle">What {agentName} did</span>
          <span className="flex-1" />
          {since && (
            <span className="flex-none text-fg-subtle">
              {since === "just now" ? "Finished just now" : `Finished ${since} ago`}
            </span>
          )}
          <button
            type="button"
            aria-label="Close"
            className="right-rail-icon-btn"
            onClick={onClose}
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </>
      }
    >
      {body}
    </PeekFrame>
  );
}

function Nothing({
  title,
  text,
  children,
}: {
  readonly title: string;
  readonly text: string;
  readonly children?: ReactNode;
}) {
  return (
    <Empty role="status">
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{text}</EmptyDescription>
      </EmptyHeader>
      {children && <EmptyContent>{children}</EmptyContent>}
    </Empty>
  );
}

/** The keyboard goes back to the button that opened it, once the page under it takes input again. */
function useFocusBack() {
  const opener = useRef<Element | null>(null);
  opener.current ??= document.activeElement;
  useEffect(
    () => () => {
      const back = opener.current;
      requestAnimationFrame(() => {
        if (back instanceof HTMLElement && document.activeElement === document.body) back.focus();
      });
    },
    [],
  );
}
