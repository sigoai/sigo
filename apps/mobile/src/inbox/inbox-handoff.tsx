import type { Handoff } from "@sigo/terminals/contract";

import { ActionCard } from "../ui/index.ts";

// Handoff card at top of Inbox: "Just left <computer>" / "Pick up <terminal>", with an "Open" pill on the right; iOS/Android board differences live in ActionCard.
// The entire card is a button that opens that terminal; once opened, the computer clears handoff and the card disappears from the Inbox stream.

export function HandoffCard({
  handoff,
  computerName,
  disabled,
  onOpen,
}: {
  handoff: Handoff;
  computerName: string;
  disabled: boolean;
  onOpen: () => void;
}) {
  return (
    <ActionCard
      testID="inbox-handoff"
      eyebrow={`Just left ${computerName}`}
      title={`Pick up ${handoff.title}`}
      action="Open"
      icon="laptop-outline"
      disabled={disabled}
      onPress={onOpen}
    />
  );
}
