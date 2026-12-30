// The sheet of what a person asks (board PhoneTerminals `invitation`, `accessRequest`): one decision, two buttons.
import { WORKSPACE_ERROR_CODES, type WorkspaceInboxItem } from "@sigo/workspaces/contract";
import { workspaceErrorCode } from "@sigo/workspaces/headless";
import { useState } from "react";
import { Text, View } from "react-native";

import { compactElapsed } from "../account/pane-geometry.ts";
import { Button, Callout, IconButton, PersonMark } from "../ui/index.ts";
import { overLimitLabel, OWN_LIMIT_COPY } from "./inbox-workspace-cards.tsx";
import type { WorkspaceInboxHandlers } from "./inbox-workspace-rows.tsx";
import { personAsk } from "./person-ask.ts";

interface Decision {
  readonly yes: string | undefined;
  readonly accept: () => Promise<void>;
  readonly decline: () => Promise<void>;
  /** What to say when accepting fails; undefined when another page takes over. */
  readonly refusal: (error: unknown) => string | undefined;
  readonly declineFailed: string;
}

function decisionOf(
  item: WorkspaceInboxItem,
  handlers: WorkspaceInboxHandlers,
  asGuest: boolean,
  onLimit: () => void,
): Decision {
  switch (item.kind) {
    case "invitation":
      return {
        yes: item.canJoin ? "Join" : overLimitLabel,
        accept: async () => {
          if (item.canJoin) await handlers.onAcceptInvitation(item);
          else handlers.onOpenInvitation(item);
        },
        decline: () => handlers.onDeclineInvitation(item),
        refusal: (error) => {
          if (workspaceErrorCode(error) !== WORKSPACE_ERROR_CODES.joinLimitReached)
            return "Could not join this Workspace. Please try again.";
          handlers.onOpenInvitation(item);
          return undefined;
        },
        declineFailed: "Could not decline this invitation. Please try again.",
      };
    case "access_request":
      return {
        yes: asGuest ? "Approve as Guest" : "Approve",
        accept: () => handlers.onApproveAccessRequest(item, asGuest ? "guest" : "member"),
        decline: () => handlers.onDeclineAccessRequest(item),
        refusal: (error) => {
          if (asGuest || workspaceErrorCode(error) !== WORKSPACE_ERROR_CODES.joinLimitReached)
            return "Could not approve this request. Please try again.";
          onLimit();
          return `${item.requester.name} needs to upgrade to join as a Member. You can approve as Guest instead.`;
        },
        declineFailed: "Could not decline this request. Please try again.",
      };
    case "ownership_transfer":
      return {
        yes: item.canOwn ? "Accept" : undefined,
        accept: () => handlers.onAcceptTransfer(item),
        decline: () => handlers.onDeclineTransfer(item),
        refusal: (error) =>
          workspaceErrorCode(error) === WORKSPACE_ERROR_CODES.limitReached
            ? OWN_LIMIT_COPY
            : "Could not accept ownership transfer. Please try again.",
        declineFailed: "Could not decline ownership transfer. Please try again.",
      };
  }
}

export function PersonSheetBody({
  item,
  handlers,
  now,
  onClose,
}: {
  readonly item: WorkspaceInboxItem;
  readonly handlers: WorkspaceInboxHandlers;
  readonly now: number;
  readonly onClose: () => void;
}) {
  const [busy, setBusy] = useState<"accept" | "decline">();
  const [problem, setProblem] = useState<string>();
  const [asGuest, setAsGuest] = useState(false);
  const { name, question, text } = personAsk(item);
  const decision = decisionOf(item, handlers, asGuest, () => setAsGuest(true));

  function answer(kind: "accept" | "decline") {
    setBusy(kind);
    setProblem(undefined);
    decision[kind]().then(onClose, (error: unknown) => {
      setBusy(undefined);
      const said = kind === "accept" ? decision.refusal(error) : decision.declineFailed;
      if (said === undefined) onClose();
      else setProblem(said);
    });
  }

  return (
    <View className="px-5 pb-1 pt-4" testID={`person-sheet-${item.id}`}>
      <View className="flex-row items-center gap-[10px]">
        <PersonMark name={name} />
        <Text numberOfLines={1} className="min-w-0 flex-1 text-body text-fg-muted">
          {[name, compactElapsed(item.createdAt, now)].filter(Boolean).join(" \u00b7 ")}
        </Text>
        <IconButton name="close" accessibilityLabel="Close" onPress={onClose} />
      </View>
      <Text accessibilityRole="header" className="mt-[14px] text-title-lg font-semibold text-fg">
        {question}
      </Text>
      <Text className="mt-[6px] text-callout text-fg-muted">{text}</Text>
      {problem !== undefined && (
        <Callout tone="warning" alert className="mt-[14px]" testID="person-sheet-problem">
          {problem}
        </Callout>
      )}
      <View className="mt-[20px] flex-row gap-[8px]">
        <Button
          variant="secondary"
          className="flex-1"
          disabled={busy !== undefined}
          loading={busy === "decline"}
          testID="person-sheet-decline"
          onPress={() => answer("decline")}
        >
          Decline
        </Button>
        {decision.yes !== undefined && (
          <Button
            variant="primary"
            className="flex-1"
            disabled={busy !== undefined}
            loading={busy === "accept"}
            testID="person-sheet-accept"
            onPress={() => answer("accept")}
          >
            {decision.yes}
          </Button>
        )}
      </View>
    </View>
  );
}
