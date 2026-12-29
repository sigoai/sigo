import type { ReactNode } from "react";

import { MessageComposer, type MessageImages } from "../../ui/index.ts";

/** The field takes images, and there are none. */
export const NO_IMAGES: MessageImages = {
  tray: null,
  some: false,
  waiting: false,
  accept: "image/png",
  onAdd: () => false,
};

const noop = () => undefined;

/** The card at the bottom of a Bot's conversation: what waits, and the message field as its last row. */
export function BotDock({
  children,
  placeholder,
}: {
  readonly children: ReactNode;
  readonly placeholder?: string | undefined;
}) {
  return (
    <div className="w-180 bg-surface-pane p-3">
      <MessageComposer
        name="Iris"
        top={children}
        placeholder={placeholder}
        onSend={noop}
        images={NO_IMAGES}
      />
    </div>
  );
}
