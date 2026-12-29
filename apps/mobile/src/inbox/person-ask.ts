// What another person asks (board PhoneTerminals `people`): a row under `Needs you`, and one decision in its sheet.
import type { AccountNotification, WorkspaceInboxItem } from "@sigo/workspaces/contract";

import { roleLabel } from "../workspaces/workspace-join-state.ts";
import { OWN_LIMIT_COPY } from "./inbox-workspace-cards.tsx";

export interface PersonAsk {
  /** Who asks. */
  readonly name: string;
  /** The question: the sentence of the row and the title of the sheet. */
  readonly question: string;
  readonly text: string;
}

export function personAsk(item: WorkspaceInboxItem): PersonAsk {
  const workspace = item.workspace.name;
  switch (item.kind) {
    case "invitation":
      return {
        name: item.inviterName,
        question: `Join ${workspace}?`,
        text: `${item.inviterName} invited you as a ${roleLabel(item.role)}. ${
          item.role === "guest"
            ? "You will see its Tasks, Projects and Documents and can comment on them."
            : "You will see its Tasks, Projects and Documents."
        }`,
      };
    case "access_request": {
      const { name } = item.requester;
      const message = item.message?.trim();
      return {
        name,
        question: `Let ${name} into ${workspace}?`,
        text: `${name} asked to join as a Member.${message ? ` \u201c${message}\u201d` : ""}`,
      };
    }
    case "ownership_transfer":
      return {
        name: item.fromName,
        question: `Become the Owner of ${workspace}?`,
        text: item.canOwn
          ? `${item.fromName} wants to hand it over to you.`
          : `${item.fromName} wants to hand it over to you. ${OWN_LIMIT_COPY}`,
      };
  }
}

/** Who a notification is about; Sigo itself for the ones without a person. */
export function notificationName(notification: AccountNotification): string {
  return "actorName" in notification ? notification.actorName : "Sigo";
}
