import { captureAnchor, locateSelectionAnchor } from "@sigo/explainers/client";
import type {
  ExplainerVersion,
  FollowUp,
  SelectionLocation,
  SelectionPage,
  SelectionRect,
} from "@sigo/explainers/contract";
import { useState } from "react";

import type { useExplainerAccess } from "./explainer-availability.ts";
import type { ExplainerFrameSelection } from "./explainer-content-frame.tsx";
import {
  useExplainerFollowUps,
  useFollowUpComputers,
  useFollowUpDevice,
} from "./use-explainer-follow-ups.ts";

export function useExplainerDiscussion(
  access: ReturnType<typeof useExplainerAccess>,
  id: string,
  displayed: ExplainerVersion | undefined,
) {
  const { list, mutation } = useExplainerFollowUps(access, id);
  const [open, setOpen] = useState(false);
  const [frame, setFrame] = useState<{ version: number; page: SelectionPage }>();
  const [selection, setSelection] = useState<ExplainerFrameSelection>();
  const [draft, setDraft] = useState<{ selection: ExplainerFrameSelection; followUpId: string }>();
  const [computerId, setComputerId] = useState("");
  const [retargeting, setRetargeting] = useState<FollowUp>();
  const directory = useFollowUpComputers(Boolean(draft || open));
  const activeDraft = draft?.selection.version === displayed?.version ? draft : undefined;
  const target =
    directory.computers.find((computer) => computer.id === computerId) ??
    (directory.computers.length === 1 && !retargeting ? directory.computers[0] : undefined);
  const device = useFollowUpDevice(
    access,
    directory,
    activeDraft || retargeting ? target : undefined,
  );
  const trust: "checking" | "trusted" | "untrusted" = device.isFetching
    ? "checking"
    : device.data
      ? "trusted"
      : "untrusted";
  const activeSelection =
    activeDraft?.selection ?? (selection?.version === displayed?.version ? selection : undefined);
  const model = frame?.version === displayed?.version ? frame?.page : undefined;
  const anchor =
    activeSelection && model ? captureAnchor(model, activeSelection.location) : undefined;
  const items = list.isError ? [] : (list.data?.items ?? []);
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
      },
      { onSuccess: () => setRetargeting(undefined) },
    );
  }
  return {
    open,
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
    dismiss,
    frame: { onPage: setFrame, onSelection: setSelection, onMove },
    directory: directory.computers,
    target,
    choose: setComputerId,
    trust,
    pending: list.isPending,
    failed: list.isError,
    mutation,
    startRetarget,
    retargeting,
    retarget,
    cancelRetarget: () => setRetargeting(undefined),
  };
}
