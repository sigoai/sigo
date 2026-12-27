import {
  buildCodeCheckAnchor,
  CODE_CHECK_DEFAULT_QUESTION,
  type ExplainerVersion,
  type FollowUp,
  type FollowUpResponder,
} from "@sigo/explainers/contract";
import { useState } from "react";

import { Button } from "../../ui/index.ts";
import type { useExplainerAccess } from "./explainer-availability.ts";
import { ComputerPicker } from "./explainer-discussion.tsx";
import { agentDisplayName } from "./explainer-follow-up-threads.tsx";
import {
  useExplainerFollowUps,
  useFollowUpComputers,
  useFollowUpDevice,
} from "./use-explainer-follow-ups.ts";
import { useFollowUpResponderProbe } from "./use-follow-up-responder-probe.ts";

export function findVersionCodeCheckState(
  items: readonly FollowUp[],
  version: number | undefined,
): { latestChecked?: FollowUp | undefined; activeCodeCheck?: FollowUp | undefined } {
  if (version === undefined) return {};
  const checks = items.filter((item) => item.kind === "code-check" && item.version === version);
  const latestChecked = checks
    .filter((item) => item.checkedAt !== undefined)
    .toSorted((left, right) => (right.checkedAt ?? 0) - (left.checkedAt ?? 0))[0];
  const activeCodeCheck = checks.find(
    (item) => item.status === "waiting" || item.status === "active" || item.status === "needs-you",
  );
  return { latestChecked, activeCodeCheck };
}

export function ExplainerCodeCheckAction({
  access,
  version,
  primary,
  offline,
  activeCheck,
  onStarted,
}: {
  access: ReturnType<typeof useExplainerAccess>;
  version: ExplainerVersion;
  primary: boolean;
  offline: boolean;
  activeCheck?: FollowUp | undefined;
  onStarted?: (() => void) | undefined;
}) {
  const [computerId, setComputerId] = useState("");
  const { mutation } = useExplainerFollowUps(access, version.id);
  const directory = useFollowUpComputers(!offline);
  const originEnvironmentId = version.origin?.environmentId;
  const originComputer = originEnvironmentId
    ? directory.computers.find((item) => item.id === originEnvironmentId)
    : undefined;
  const target =
    directory.computers.find((item) => item.id === computerId) ??
    originComputer ??
    (directory.computers.length === 1 ? directory.computers[0] : undefined);
  const device = useFollowUpDevice(access, directory, !offline ? target : undefined);
  const trust: "checking" | "trusted" | "untrusted" = device.isFetching
    ? "checking"
    : device.data
      ? "trusted"
      : "untrusted";
  const hasOriginConversation = Boolean(version.origin?.terminal && version.origin?.conversation);
  const isOriginTarget = Boolean(
    target && originEnvironmentId === target.id && hasOriginConversation,
  );
  const probe = useFollowUpResponderProbe(
    access,
    directory,
    originComputer,
    version.origin,
    !offline && isOriginTarget && trust === "trusted",
  );
  const expectedResponder: FollowUpResponder | undefined = !target
    ? undefined
    : isOriginTarget
      ? (probe.data?.responder ??
        (target.online && probe.isFetched ? "new-agent" : "original-conversation"))
      : "new-agent";
  const originAgent = version.origin?.conversation?.agent;
  const agentName = agentDisplayName(originAgent);
  const inFlight =
    activeCheck !== undefined &&
    (activeCheck.status === "waiting" ||
      activeCheck.status === "active" ||
      activeCheck.status === "needs-you");
  const canStart =
    !offline &&
    !inFlight &&
    target !== undefined &&
    trust === "trusted" &&
    Boolean(device.data) &&
    !mutation.isPending;

  function startCheck() {
    if (!canStart || !target || !device.data) return;
    mutation.mutate(
      {
        kind: "enqueue",
        body: version,
        computer: target,
        directory,
        keys: device.data,
        followUpId: crypto.randomUUID(),
        question: CODE_CHECK_DEFAULT_QUESTION,
        anchor: buildCodeCheckAnchor(version.title),
        followUpKind: "code-check",
        expectedResponder,
      },
      { onSuccess: () => onStarted?.() },
    );
  }

  let note: string | undefined;
  if (offline) {
    note = "Connect to the Service to check against current code.";
  } else if (inFlight) {
    note =
      activeCheck.status === "waiting"
        ? `Waiting for ${target?.name ?? "computer"} to start checking against current code.`
        : "Checking against current code.";
  } else if (directory.computers.length === 0) {
    note = "Link a computer to check against current code.";
  } else if (trust === "checking") {
    note = "Checking whether this computer trusts this device.";
  } else if (target && trust === "untrusted") {
    note = target.online
      ? `This device is not trusted by ${target.name} yet. Approve it there to run a check.`
      : `Connect to ${target.name} to verify whether it trusts this device.`;
  } else if (target && !target.online) {
    note = `${target.name} is offline. The check will wait until it is back, or you can pick another computer.`;
  }
  if (mutation.isError) {
    note =
      mutation.error instanceof Error
        ? mutation.error.message
        : "Couldn't start the code check. Try again.";
  }

  return (
    <div className="mt-3 grid gap-2">
      {!offline && directory.computers.length > 1 && (
        <ComputerPicker
          computers={directory.computers}
          selected={target?.id ?? ""}
          onSelect={setComputerId}
          originEnvironmentId={originEnvironmentId}
          originAgent={originAgent}
          expectedResponder={expectedResponder}
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant={primary ? "primary" : "secondary"}
          size="small"
          type="button"
          disabled={!canStart}
          loading={mutation.isPending}
          onClick={startCheck}
        >
          Check against current code
        </Button>
      </div>
      {note && (
        <p role="status" className="m-0 text-label leading-4.5 text-fg-muted">
          {note}
        </p>
      )}
      <p className="m-0 text-label leading-4.5 text-fg-subtle">
        {agentName} reads the code and publishes a new version if the page no longer holds.
      </p>
    </div>
  );
}
