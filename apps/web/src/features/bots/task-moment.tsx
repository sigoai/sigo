import type { BotSummary, TaskMoment } from "@sigo/bots/contract";
import { User } from "lucide-react";
import type { ReactNode } from "react";

import { ReplyMarkdown } from "../../ui/code/reply-markdown.tsx";
import { AgentMark, BotAvatar, cn, TaskSign } from "../../ui/index.ts";

export function Moment({
  moment: { by, key, said, seq, sign, text, when, wrote },
  bot,
  last,
  children,
}: {
  readonly moment: TaskMoment;
  readonly bot: BotSummary;
  readonly last: boolean;
  readonly children: ReactNode;
}) {
  const isNow = key === "now";
  let mark: ReactNode;
  if (by === "bot")
    mark = (
      <BotAvatar seed={bot.avatar.seed} tone={bot.avatar.tone} size="xs" className="size-4.5" />
    );
  else if (by === "you") mark = <User className="size-4 text-fg-muted" />;
  else mark = <AgentMark agent={by} fallback="agent" className="size-4.5" />;
  return (
    <li data-message={seq} tabIndex={-1} className="flex gap-2.5 outline-none">
      <span aria-hidden="true" className="flex w-4.5 flex-none flex-col items-center">
        {mark}
        {!last && <span className="my-1.25 w-px flex-1 bg-line" />}
      </span>
      <div className={cn("min-w-0 flex-1", !last && "pb-3.5")}>
        <div className="flex gap-2.5 leading-4.5">
          <span
            className={cn(
              "min-w-0 flex-1 text-pretty",
              isNow ? "font-medium text-fg" : "text-fg-muted",
            )}
          >
            {text}
          </span>
          {when && <span className="flex-none text-label text-fg-subtle tabular-nums">{when}</span>}
          {sign && (
            <span className="flex h-4.5 flex-none items-center">
              <TaskSign sign={sign} />
            </span>
          )}
        </div>
        {wrote && (
          <div className="mt-1">
            <ReplyMarkdown text={wrote} />
          </div>
        )}
        {/* Words of a person, an agent or a program: plain text, never Markdown. */}
        {said && (
          <p className="m-0 mt-1 line-clamp-6 wrap-anywhere whitespace-pre-wrap text-fg-muted">
            {said}
          </p>
        )}
        {children && <div className="mt-2">{children}</div>}
      </div>
    </li>
  );
}
