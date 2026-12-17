import type { ConversationsClient } from "@sigo/conversations/client";
import {
  CHAT_DRAFT_GUARD_DESCRIPTION,
  CHAT_DRAFT_GUARD_OPEN_TERMINAL,
  CHAT_DRAFT_GUARD_REPLACE,
  CHAT_DRAFT_GUARD_TITLE,
  CHAT_SEND_FAILURE_COPY,
} from "@sigo/conversations/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useRef, useState } from "react";
import { Modal, ScrollView, Text, View } from "react-native";

import { Button } from "./ui/index.ts";

interface PendingDraftConflict {
  readonly draft: string;
  readonly message: string;
  readonly readyImageIds: readonly string[];
  readonly resolve: (sent: boolean) => void;
}

interface ReadyAttachment {
  readonly id: string;
  readonly status: string;
  readonly reference?: string | undefined;
}

/**
 * Manages Chat message sending and draft-protection confirmation state on Mobile (ADR-0086, SIGO-1037).
 */
export function useTerminalChatDraftGuard({
  client,
  reference,
  images,
  onClearImages,
  onNotice,
  onTerminal,
}: {
  readonly client: ConversationsClient | undefined;
  readonly reference: TerminalReference;
  readonly images: readonly ReadyAttachment[];
  readonly onClearImages: (ids: string[]) => void;
  readonly onNotice: (text: string) => void;
  readonly onTerminal: () => void;
}) {
  const [draftConflict, setDraftConflict] = useState<PendingDraftConflict>();
  const [replacingDraft, setReplacingDraft] = useState(false);
  const conflictRef = useRef<PendingDraftConflict | undefined>(undefined);
  useEffect(
    () => () => {
      conflictRef.current?.resolve(false);
    },
    [],
  );

  async function send(text: string): Promise<boolean> {
    onNotice("");
    const ready = images.filter((image) => image.status === "ready");
    const message = [...ready.map((image) => image.reference), text].filter(Boolean).join(" ");
    const outcome = client ? await client.send(reference, message) : "not_open";
    if (outcome === "sent") {
      if (ready.length) onClearImages(ready.map(({ id }) => id));
      return true;
    }
    if (typeof outcome !== "string") {
      return new Promise<boolean>((resolve) => {
        conflictRef.current?.resolve(false);
        const next: PendingDraftConflict = {
          draft: outcome.draft,
          message,
          readyImageIds: ready.map(({ id }) => id),
          resolve,
        };
        conflictRef.current = next;
        setDraftConflict(next);
      });
    }
    onNotice(CHAT_SEND_FAILURE_COPY[outcome]);
    return false;
  }

  async function replace() {
    const conflict = draftConflict;
    if (!conflict || replacingDraft) return;
    setReplacingDraft(true);
    try {
      const outcome = client
        ? await client.send(reference, conflict.message, { replaceDraft: true })
        : "not_open";
      conflictRef.current = undefined;
      setDraftConflict(undefined);
      if (outcome === "sent") {
        if (conflict.readyImageIds.length) onClearImages([...conflict.readyImageIds]);
        conflict.resolve(true);
        return;
      }
      const reason = typeof outcome === "string" ? outcome : outcome.reason;
      onNotice(CHAT_SEND_FAILURE_COPY[reason]);
      conflict.resolve(false);
    } finally {
      setReplacingDraft(false);
    }
  }

  function openTerminal() {
    const conflict = draftConflict;
    if (!conflict || replacingDraft) return;
    conflictRef.current = undefined;
    setDraftConflict(undefined);
    conflict.resolve(false);
    onTerminal();
  }

  function cancel() {
    const conflict = draftConflict;
    if (!conflict || replacingDraft) return;
    conflictRef.current = undefined;
    setDraftConflict(undefined);
    conflict.resolve(false);
  }

  return {
    draft: draftConflict?.draft,
    replacing: replacingDraft,
    send,
    replace,
    openTerminal,
    cancel,
  };
}

/**
 * Confirmation modal shown on Mobile when Chat detects user-typed draft text in the terminal input
 * line (ADR-0086, SIGO-1037, revised decision 0119 §8).
 */
export function TerminalChatDraftGuard({
  draft,
  replacing,
  onReplace,
  onOpenTerminal,
  onCancel,
}: {
  readonly draft: string | undefined;
  readonly replacing: boolean;
  readonly onReplace: () => void;
  readonly onOpenTerminal: () => void;
  readonly onCancel: () => void;
}) {
  if (draft === undefined) return null;
  return (
    <Modal
      transparent
      visible
      animationType="fade"
      onRequestClose={() => {
        if (!replacing) onCancel();
      }}
    >
      <View
        testID="chat-draft-guard-dialog"
        className="flex-1 items-center justify-center bg-fill-scrim px-5"
      >
        <View className="rounded-panel w-full max-w-md gap-3 border border-line-overlay bg-surface-modal p-5">
          <Text className="text-title font-semibold text-fg">{CHAT_DRAFT_GUARD_TITLE}</Text>
          <Text className="text-body text-fg-muted">{CHAT_DRAFT_GUARD_DESCRIPTION}</Text>
          <ScrollView className="rounded-control max-h-36 border border-line-hair bg-fill-faint px-3 py-2">
            <Text testID="chat-draft-guard-text" className="text-body-sm font-mono text-fg">
              {draft}
            </Text>
          </ScrollView>
          <View className="mt-1 flex-row justify-end gap-2">
            <Button
              variant="secondary"
              size="small"
              disabled={replacing}
              testID="chat-draft-guard-open-terminal"
              onPress={onOpenTerminal}
            >
              {CHAT_DRAFT_GUARD_OPEN_TERMINAL}
            </Button>
            <Button
              variant="primary"
              size="small"
              loading={replacing}
              disabled={replacing}
              testID="chat-draft-guard-replace"
              onPress={onReplace}
            >
              {CHAT_DRAFT_GUARD_REPLACE}
            </Button>
          </View>
        </View>
      </View>
    </Modal>
  );
}
