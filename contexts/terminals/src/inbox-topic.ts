import type { ChannelTopic } from "@sigo/relay/contract";

import {
  INBOX_SUBSCRIPTION_PATH,
  applyInboxEvent,
  inboxSubscriptionFrameSchema,
  type TerminalInbox,
} from "./inbox.ts";

export const inboxChannelTopic: ChannelTopic<TerminalInbox> = {
  path: INBOX_SUBSCRIPTION_PATH,
  early: true,
  parse(value) {
    const frame = inboxSubscriptionFrameSchema.parse(value);
    const { kind, cursor } = frame;
    if (kind === "caught-up") return { kind, cursor };
    if (kind === "snapshot") return { kind, cursor, apply: () => frame.inbox };
    return {
      kind,
      cursor,
      from: frame.from,
      apply(inbox) {
        const updated = frame.changes.reduce(applyInboxEvent, inbox);
        return { ...updated, ...(inbox.approvals && { approvals: inbox.approvals }) };
      },
    };
  },
};
