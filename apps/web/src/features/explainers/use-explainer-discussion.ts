import { captureAnchor, locateSelectionAnchor } from "@sigo/explainers/client";
import type {
  ExplainerVersion,
  FollowUp,
  FollowUpResponder,
  SelectionLocation,
  SelectionPage,
  SelectionRect,
} from "@sigo/explainers/contract";
import { useEffect, useEffectEvent, useState } from "react";

import type { useExplainerAccess } from "./explainer-availability.ts";
import type { ExplainerFrameSelection } from "./explainer-content-frame.tsx";
import {
  useExplainerFollowUps,
  useFollowUpComputers,
  useFollowUpDevice,
} from "./use-explainer-follow-ups.ts";
import { useFollowUpResponderProbe } from "./use-follow-up-responder-probe.ts";

export function useExplainerDiscussion(
  access: ReturnType<typeof useExplainerAccess>,
  id: string,
  displayed: ExplainerVersion | undefined,
  focusedFollowUpId?: string,
) {
  const { list, mutation } = useExplainerFollowUps(access, id);
  const [open, setOpen] = useState(Boolean(focusedFollowUpId));
  const [lastFocused, setLastFocused] = useState(focusedFollowUpId);
  if (focusedFollowUpId && focusedFollowUpId !== lastFocused) {
    setLastFocused(focusedFollowUpId);
    if (!open) setOpen(true);
  }
  const [frame, setFrame] = useState<{ version: number; page: SelectionPage }>();
  const [selection, setSelection] = useState<ExplainerFrameSelection>();
  const [draft, setDraft] = useState<{ selection: ExplainerFrameSelection; followUpId: string }>();
  const [computerId, setComputerId] = useState("");
  const [retargeting, setRetargeting] = useState<FollowUp>();
  const directory = useFollowUpComputers(Boolean(draft || open));
  const activeDraft = draft?.selection.version === displayed?.version ? draft : undefined;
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
  const hasReplyable =
    open && items.some((item) => item.status === "needs-you" || item.status === "answered");
  const device = useFollowUpDevice(
    access,
    directory,
    activeDraft || retargeting || hasReplyable ? target : undefined,
  );
  const trust: "checking" | "trusted" | "untrusted" = device.isFetching
    ? "checking"
    : device.data
      ? "trusted"
      : "untrusted";
  const probe = useFollowUpResponderProbe(
    access,
    directory,
    target,
    displayed?.origin,
    (activeDraft !== undefined || hasReplyable) && trust === "trusted",
  );
  const isOriginTarget = Boolean(
    target &&
    originEnvironmentId === target.id &&
    displayed?.origin?.terminal &&
    displayed?.origin?.conversation,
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
    mutation.mutate({ kind: "mark-read", followUpId });
  });
  useEffect(() => {
    if (shouldMarkRead && focusedFollowUpId) markRead(focusedFollowUpId);
  }, [focusedFollowUpId, shouldMarkRead]);

  function dismiss() {
    setSelection(undefined);
    setDraft(undefined);
    mutation.reset();
  }
  function onMove(rect: SelectionRect) {
    setSelection((value) => value && { ...value, rect });
    setDraft((value) => value && { ...value, selection: { ...value.selection, rect } });
  }
  function startAsk() {
    if (!activeSelection) return;
    mutation.reset();
    setRetargeting(undefined);
    setComputerId("");
    setDraft({ selection: activeSelection, followUpId: crypto.randomUUID() });
  }
  function send(question: string) {
    if (!activeDraft || !anchor || !target || !device.data || !displayed) return;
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
      { onSuccess: dismiss },
    );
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
  function replyTo(item: FollowUp, text: string, onSuccess?: () => void) {
    const trimmed = text.trim();
    const replyComputer = directory.computers.find(({ id }) => id === item.environmentId) ?? target;
    if (!trimmed || !replyComputer || !device.data) return;
    mutation.mutate(
      {
        kind: "reply",
        item,
        reply: trimmed,
        computer: replyComputer,
        directory,
        displayed,
        keys: device.data,
        expectedResponder,
      },
      ...(onSuccess ? [{ onSuccess }] : []),
    );
  }
  return {
    open,
    focusedFollowUpId,
    toggle: () => setOpen(!open),
    close: () => setOpen(false),
    items,
    marks,
    locations: marks ? [...marks.values()] : undefined,
    rect: anchor ? activeSelection?.rect : undefined,
    anchor,
    model,
    activeDraft,
    startAsk,
    send,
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
