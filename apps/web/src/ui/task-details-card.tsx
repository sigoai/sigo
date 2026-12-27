import type { TaskDetailsView } from "@sigo/bots/contract";
import type { SaveTaskWords } from "@sigo/bots/headless";
import { useState } from "react";

import { TaskFields } from "./bot-lend-card-fields.tsx";
import {
  Action,
  Effect,
  Footer,
  Offline,
  Quiet,
  Surface,
  TaskWords,
} from "./bot-lend-card-parts.tsx";
import { CardClose } from "./decision-card-parts.tsx";

/** A Task that the Bot handed out, over the page (board BotLendCard, `handed` to `handedOffline`). */
export function TaskDetailsCard({
  view,
  botName,
  onSave,
  onTell,
  onCancelTask,
  onShowInChat,
  onClose,
}: {
  readonly view: TaskDetailsView;
  readonly botName: string;
  readonly onSave: SaveTaskWords;
  /** Leads to the message field of the Bot. */
  readonly onTell: () => void;
  readonly onCancelTask: () => void;
  /** Undefined when the conversation shows no card of the Task. */
  readonly onShowInChat?: (() => void) | undefined;
  readonly onClose: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const off = view.offline !== undefined;
  return (
    <Surface aria-label={`Task: ${view.title}`} className="shadow-overlay ring-[0.5px] ring-line">
      <header data-slot="bot-lend-card-head" className="flex items-center gap-2 text-fg-subtle">
        <span className="min-w-0 flex-1 truncate">{view.what}</span>
        <CardClose onClose={onClose} />
      </header>
      {editing ? (
        <TaskFields view={view} onSave={onSave} onDone={() => setEditing(false)} />
      ) : (
        <>
          <TaskWords view={view} />
          {view.says && <Effect role="status">{view.says}</Effect>}
          {view.offline && <Offline text={view.offline} />}
          <Footer>
            {view.canTell && (
              <Action disabled={off} onClick={onTell}>
                Tell {botName} what to do…
              </Action>
            )}
            {view.canEdit && (
              <Action disabled={off} onClick={() => setEditing(true)}>
                Edit
              </Action>
            )}
            <Action disabled={off} onClick={onCancelTask}>
              Cancel Task…
            </Action>
            {onShowInChat && <Quiet onClick={onShowInChat}>Show in chat</Quiet>}
          </Footer>
        </>
      )}
    </Surface>
  );
}
