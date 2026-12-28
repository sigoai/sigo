import type { ReactNode } from "react";

/** The card beside the conversation of a Bot, at the board's 332px. */
export function BotPanelFrame({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex h-225 w-87 flex-none">
      <div className="bot-page">
        <div className="bot-page-card bot-page-home w-83">{children}</div>
      </div>
    </div>
  );
}
