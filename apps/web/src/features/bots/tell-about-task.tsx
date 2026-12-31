import type { OwnerConversation } from "@sigo/bots/headless";
import { useState } from "react";

import { MessageComposer, toast } from "../../ui/index.ts";

/** The message field of the Task: what is written here is about it, and only the owner and the Bot read it. */
export function TellAboutTask({
  botName,
  offline,
  said: { content, send, stop },
}: {
  readonly botName: string;
  readonly offline: boolean;
  readonly said: OwnerConversation;
}) {
  const [draft, setDraft] = useState("");
  const turn = content?.activeTurn;
  return (
    <div className="mb-4 flex flex-col gap-1.5">
      <MessageComposer
        name={botName}
        placeholder={`Message ${botName} about this Task`}
        value={draft}
        onValueChange={setDraft}
        sendDisabled={offline || send.isPending}
        onSend={(text) => {
          send.mutate(
            { text },
            {
              onSuccess: () => setDraft((now) => (now.trim() === text ? "" : now)),
              onError: () => toast.error(`${botName} did not get it. Send it again.`),
            },
          );
          return "waits";
        }}
        onStop={turn && !offline ? () => stop.mutate(turn.turnId) : undefined}
        stopping={stop.isPending}
      />
      {turn && (
        <p role="status" className="m-0 text-label text-fg-subtle">
          {botName} is looking at it{"\u2026"}
        </p>
      )}
    </div>
  );
}
