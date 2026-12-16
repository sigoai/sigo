import { captureAnchor, locateSelectionAnchor } from "@sigo/explainers/client";
import {
  buildCommentFollowUpPrompt,
  type ExplainerCommentThread,
  type ExplainerVersion,
  type FollowUp,
  type FollowUpCommentQuote,
  type FollowUpResponder,
  type SelectionAnchor,
  type SelectionLocation,
  type SelectionPage,
  type SelectionRect,
} from "@sigo/explainers/contract";
import { useEffect, useEffectEvent, useState } from "react";

import type { useExplainerAccess } from "./explainer-availability.ts";
import type { ExplainerFrameSelection } from "./explainer-content-frame.tsx";
import type { ExplainerCommentAudience } from "./use-explainer-comments.ts";
import {
  useExplainerFollowUps,
  useFollowUpComputers,
  useFollowUpDevice,
  useFollowUpReplyDevices,
  type FollowUpComputer,
} from "./use-explainer-follow-ups.ts";
import { useFollowUpResponderProbe } from "./use-follow-up-responder-probe.ts";

export interface CommentFollowUpDraft {
  followUpId: string;
  version: number;
  anchor: SelectionAnchor;
  commentQuotes: FollowUpCommentQuote[];
  initialQuestion: string;
}

export function commentThreadToQuote(
  thread: ExplainerCommentThread,
  audience: Pick<ExplainerCommentAudience, "workspaceId" | "entryId">,
): FollowUpCommentQuote {
  const authorName = thread.messages[0]?.authorName.trim() || "Workspace member";
  return {
    workspaceId: audience.workspaceId,
    entryId: audience.entryId,
    threadId: thread.id,
    authorName,
    anchorQuote: thread.anchor.quote,
    messages: thread.messages.map((message) => ({
      authorName: message.authorName.trim() || "Workspace member",
      text: message.text.trim(),
    })),
  };
}

export function useExplainerDiscussion(
  access: ReturnType<typeof useExplainerAccess>,
  id: string,
  displayed: ExplainerVersion | undefined,
  focusedFollowUpId?: string,
  onClearFocusedFollowUp?: () => void,
) {
  const {
    list,
    mutation,
    markRead: markReadMutation,
    postComment: postCommentMutation,
  } = useExplainerFollowUps(access, id);
  const [open, setOpen] = useState(Boolean(focusedFollowUpId));
  const [lastFocused, setLastFocused] = useState(focusedFollowUpId);
  if (focusedFollowUpId !== lastFocused) {
    setLastFocused(focusedFollowUpId);
    if (focusedFollowUpId && !open) setOpen(true);
  }
  const [frame, setFrame] = useState<{ version: number; page: SelectionPage }>();
  const [selection, setSelection] = useState<ExplainerFrameSelection>();
  const [draft, setDraft] = useState<{ selection: ExplainerFrameSelection; followUpId: string }>();
  const [commentDraft, setCommentDraft] = useState<CommentFollowUpDraft>();
  const [computerId, setComputerId] = useState("");
  const [retargeting, setRetargeting] = useState<FollowUp>();
  const directory = useFollowUpComputers(Boolean(draft || commentDraft || open));
  const activeDraft = draft?.selection.version === displayed?.version ? draft : undefined;
  const activeCommentDraft =
    commentDraft?.version === displayed?.version ? commentDraft : undefined;
  const originEnvironmentId = displayed?.origin?.environmentId;
  const originComputer = originEnvironmentId
    ? directory.computers.find((computer) => computer.id === originEnvironmentId)
    : undefined;
  const target =
    directory.computers.find((computer) => computer.id === computerId) ??
    (!retargeting
      ? (originComputer ?? (directory.computers.length === 1 ? directory.computers[0] : undefined))
      : undefined);
  const items = list.isError ? [] : (list.data?.items ?? []);
  const replyComputers = open
    ? Array.from(
        new Map(
          items
            .filter((item) => item.status === "needs-you" || item.status === "answered")
            .map((item) => {
              const computer =
                directory.computers.find(({ id: envId }) => envId === item.environmentId) ?? target;
              return computer ? ([computer.id, computer] as const) : undefined;
            })
            .filter((entry): entry is readonly [string, FollowUpComputer] => entry !== undefined),
        ).values(),
      )
    : [];
  const device = useFollowUpDevice(
    access,
    directory,
    activeDraft || activeCommentDraft || retargeting ? target : undefined,
  );
  const replyDevices = useFollowUpReplyDevices(access, directory, replyComputers);
  const trust: "checking" | "trusted" | "untrusted" = device.isFetching
    ? "checking"
    : device.data
      ? "trusted"
      : "untrusted";
  const originReplyKeys = originComputer ? replyDevices.get(originComputer.id) : undefined;
  const shouldProbeOrigin = Boolean(
    originComputer &&
    (((activeDraft !== undefined || activeCommentDraft !== undefined) &&
      target?.id === originComputer.id &&
      trust === "trusted") ||
      (replyComputers.some(({ id: envId }) => envId === originComputer.id) && originReplyKeys)),
  );
  const probe = useFollowUpResponderProbe(
    access,
    directory,
    originComputer,
    displayed?.origin,
    shouldProbeOrigin,
  );
  const hasOriginConversation = Boolean(
    displayed?.origin?.terminal && displayed?.origin?.conversation,
  );
  const isOriginTarget = Boolean(
    target && originEnvironmentId === target.id && hasOriginConversation,
  );
  const expectedResponder: FollowUpResponder | undefined = !target
    ? undefined
    : isOriginTarget
      ? (probe.data?.responder ??
        (target.online && probe.isFetched ? "new-agent" : "original-conversation"))
      : "new-agent";
  const originalBusy =
    isOriginTarget && probe.data?.responder === "original-conversation" && probe.data.busy;
  const activeSelection =
    activeDraft?.selection ?? (selection?.version === displayed?.version ? selection : undefined);
  const model = frame?.version === displayed?.version ? frame?.page : undefined;
  const anchor =
    activeSelection && model ? captureAnchor(model, activeSelection.location) : undefined;
  const marks =
    model && displayed
      ? new Map(
          items.flatMap((item): [string, SelectionLocation][] => {
            const location = locateSelectionAnchor(
              item.anchor,
              model,
              item.version === displayed.version,
            );
            return location ? [[item.followUpId, location]] : [];
          }),
        )
      : undefined;

  const focusedItem = focusedFollowUpId
    ? items.find((item) => item.followUpId === focusedFollowUpId)
    : undefined;
  const shouldMarkRead =
    focusedItem !== undefined && focusedItem.status === "answered" && focusedItem.readAt == null;
  const markRead = useEffectEvent((followUpId: string) => {
    markReadMutation.mutate(followUpId);
  });
  useEffect(() => {
    if (shouldMarkRead && focusedFollowUpId) markRead(focusedFollowUpId);
  }, [focusedFollowUpId, shouldMarkRead]);

  function dismiss() {
    setSelection(undefined);
    setDraft(undefined);
    setCommentDraft(undefined);
    mutation.reset();
  }
  function close() {
    setOpen(false);
    if (focusedFollowUpId) onClearFocusedFollowUp?.();
  }
  function onMove(rect: SelectionRect) {
    setSelection((value) => value && { ...value, rect });
    setDraft((value) => value && { ...value, selection: { ...value.selection, rect } });
  }
  function startAsk() {
    if (!activeSelection) return;
    mutation.reset();
    setRetargeting(undefined);
    setCommentDraft(undefined);
    setComputerId("");
    setDraft({ selection: activeSelection, followUpId: crypto.randomUUID() });
  }
  function startAskAboutComments(
    threads: readonly ExplainerCommentThread[],
    audience: Pick<ExplainerCommentAudience, "workspaceId" | "entryId">,
  ) {
    const first = threads[0];
    if (!displayed || !first) return;
    const commentQuotes = threads.map((thread) => commentThreadToQuote(thread, audience));
    mutation.reset();
    setSelection(undefined);
    setDraft(undefined);
    setRetargeting(undefined);
    setComputerId("");
    setOpen(true);
    setCommentDraft({
      followUpId: crypto.randomUUID(),
      version: displayed.version,
      anchor: first.anchor,
      commentQuotes,
      initialQuestion: buildCommentFollowUpPrompt(commentQuotes),
    });
  }
  function toggleCommentInDraft(
    thread: ExplainerCommentThread,
    audience: Pick<ExplainerCommentAudience, "workspaceId" | "entryId">,
  ) {
    setCommentDraft((current) => {
      if (!current) return current;
      const exists = current.commentQuotes.some((item) => item.threadId === thread.id);
      if (exists && current.commentQuotes.length <= 1) return current;
      const nextQuotes = exists
        ? current.commentQuotes.filter((item) => item.threadId !== thread.id)
        : [...current.commentQuotes, commentThreadToQuote(thread, audience)];
      return {
        ...current,
        commentQuotes: nextQuotes,
        initialQuestion: buildCommentFollowUpPrompt(nextQuotes),
      };
    });
  }
  function send(question: string, onSuccess?: () => void) {
    if (!target || !device.data || !displayed) return;
    if (activeCommentDraft) {
      mutation.mutate(
        {
          kind: "enqueue",
          anchor: activeCommentDraft.anchor,
          question,
          body: displayed,
          keys: device.data,
          followUpId: activeCommentDraft.followUpId,
          computer: target,
          directory,
          commentQuotes: activeCommentDraft.commentQuotes,
          expectedResponder,
        },
        {
          onSuccess: () => {
            dismiss();
            onSuccess?.();
          },
        },
      );
      return;
    }
    if (!activeDraft || !anchor) return;
    mutation.mutate(
      {
        kind: "enqueue",
        anchor,
        question,
        body: displayed,
        keys: device.data,
        followUpId: activeDraft.followUpId,
        computer: target,
        directory,
        expectedResponder,
      },
      {
        onSuccess: () => {
          dismiss();
          onSuccess?.();
        },
      },
    );
  }
  function postToComment(item: FollowUp, threadId: string) {
    postCommentMutation?.mutate({ followUpId: item.followUpId, threadId });
  }
  function startRetarget(item: FollowUp) {
    dismiss();
    setComputerId(item.status === "failed" ? item.environmentId : "");
    setRetargeting(item);
  }
  function retarget() {
    if (!retargeting || !target || !device.data) return;
    if (retargeting.status !== "failed" && target.id === retargeting.environmentId) return;
    mutation.mutate(
      {
        kind: "retarget",
        item: retargeting,
        computer: target,
        directory,
        displayed,
        keys: device.data,
        expectedResponder,
      },
      { onSuccess: () => setRetargeting(undefined) },
    );
  }
  function replyComputerFor(item: FollowUp): FollowUpComputer | undefined {
    return directory.computers.find(({ id: envId }) => envId === item.environmentId) ?? target;
  }
  function replyKeysFor(computer: FollowUpComputer | undefined): CryptoKeyPair | undefined {
    if (!computer) return undefined;
    const keys = replyDevices.get(computer.id);
    if (keys) return keys;
    return computer.id === target?.id ? (device.data ?? undefined) : undefined;
  }
  function canReplyTo(item: FollowUp): boolean {
    return Boolean(replyKeysFor(replyComputerFor(item)));
  }
  function replyTo(item: FollowUp, text: string, onSuccess?: () => void) {
    const trimmed = text.trim();
    const replyComputer = replyComputerFor(item);
    const replyKeys = replyKeysFor(replyComputer);
    if (!trimmed || !replyComputer || !replyKeys) return;
    const replyExpectedResponder: FollowUpResponder =
      replyComputer.id === originEnvironmentId &&
      hasOriginConversation &&
      probe.data?.responder === "original-conversation"
        ? "original-conversation"
        : "new-agent";
    mutation.mutate(
      {
        kind: "reply",
        item,
        reply: trimmed,
        computer: replyComputer,
        directory,
        displayed,
        keys: replyKeys,
        expectedResponder: replyExpectedResponder,
      },
      ...(onSuccess ? [{ onSuccess }] : []),
    );
  }
  return {
    open,
    openRail: () => setOpen(true),
    focusedFollowUpId,
    toggle: () => {
      if (open) close();
      else setOpen(true);
    },
    close,
    items,
    marks,
    locations: marks ? [...marks.values()] : undefined,
    rect: anchor ? activeSelection?.rect : undefined,
    anchor,
    model,
    activeDraft,
    activeCommentDraft,
    startAsk,
    startAskAboutComments,
    toggleCommentInDraft,
    send,
    postToComment,
    postCommentPending: postCommentMutation?.isPending ?? false,
    postCommentError: postCommentMutation?.isError ?? false,
    canReplyTo,
    replyTo,
    dismiss,
    frame: { onPage: setFrame, onSelection: setSelection, onMove },
    directory: directory.computers,
    target,
    choose: setComputerId,
    trust,
    expectedResponder,
    originalBusy,
    isOriginTarget,
    originAgent: displayed?.origin?.conversation?.agent,
    originEnvironmentId,
    pending: list.isPending,
    failed: list.isError,
    mutation,
    startRetarget,
    retargeting,
    retarget,
    cancelRetarget: () => setRetargeting(undefined),
  };
}
