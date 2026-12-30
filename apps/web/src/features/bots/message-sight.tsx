import { useBotSeesImages } from "@sigo/model-access/headless";

import { CannotSeeImages } from "../../ui/index.ts";
import type { AttachmentReach } from "./bot-message-attachments.tsx";

/** Under the message that `lastPictureMessage` names, while the model of the Bot cannot see images. */
export function MessageSight({
  reach: { target, online },
  bot,
  onChangeModel,
}: {
  readonly reach: AttachmentReach;
  readonly bot: { readonly id: string; readonly name: string };
  readonly onChangeModel: () => void;
}) {
  const sees = useBotSeesImages(target.environmentKey, target.rpc, bot.id, online);
  return sees === false ? <CannotSeeLine botName={bot.name} onChangeModel={onChangeModel} /> : null;
}

export function CannotSeeLine(line: {
  readonly botName: string;
  readonly onChangeModel: () => void;
}) {
  return (
    <p className="m-0 ml-4 flex items-center justify-end gap-2 text-label text-fg-muted">
      <CannotSeeImages {...line} />
    </p>
  );
}
