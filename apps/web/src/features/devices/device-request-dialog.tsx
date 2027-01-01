import type { PendingApproval } from "@sigo/access/contract";
import { useAccessMutation } from "@sigo/access/headless";
import { isDaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button, Dialog, DialogContent, DialogDescription, DialogTitle } from "../../ui/index.ts";
import { environmentKey, type EnvironmentClient } from "../environment/environment-api.ts";
import { useAccountInbox } from "../inbox/account-inbox.ts";
import { ConnectionPicture, ConnectionSteps } from "./connection-steps.tsx";
import { decideApproval } from "./decide-approval.ts";

interface Prompt {
  readonly id: string;
  readonly computer: string;
  readonly cloud: boolean;
  readonly client: EnvironmentClient;
  readonly request: PendingApproval;
}

/** An arriving dialog must never take a click aimed at the page it just covered (0268). */
const SETTLE_MS = 600;

/** The shell owns one prompt across navigation. Dismissing it leaves the trusted list untouched. */
export function DeviceRequestDialog() {
  const { devices, clientFor } = useAccountInbox();
  const [aside, setAside] = useState<ReadonlySet<string>>(() => new Set());
  const [current, setCurrent] = useState<string>();
  const returnFocus = useRef<{ owner: string; target: HTMLElement | null } | undefined>(undefined);
  // The list refreshes inside the mutation, before it reports success.
  const [answering, setAnswering] = useState<Prompt>();
  const prompts = devices.flatMap(({ environmentId, computer, cloud, requests }) =>
    requests.map((request) => ({
      id: JSON.stringify([environmentId, request.deviceId, request.code, request.expiresAt]),
      computer,
      cloud,
      client: clientFor(environmentId),
      request,
    })),
  );
  const prompt =
    answering ??
    prompts.find(({ id }) => id === current) ??
    prompts.find(({ id }) => !aside.has(id));
  if (current !== prompt?.id) setCurrent(prompt?.id);
  if (!prompt) return null;

  const id = prompt.id;
  function captureFocus() {
    // A new prompt opens before Radix finishes closing the previous one.
    const active = document.activeElement;
    const target = returnFocus.current?.target ?? (active instanceof HTMLElement ? active : null);
    returnFocus.current = { owner: id, target };
  }
  function restoreFocus() {
    if (returnFocus.current?.owner !== id) return;
    const { target } = returnFocus.current;
    returnFocus.current = undefined;
    target?.focus();
  }
  function close() {
    setAside((before) => new Set(before).add(id));
    setAnswering(undefined);
    setCurrent(undefined);
  }
  return (
    <DeviceRequest
      key={prompt.id}
      prompt={prompt}
      captureFocus={captureFocus}
      restoreFocus={restoreFocus}
      onAnswer={() => setAnswering(prompt)}
      onError={() => setAnswering(undefined)}
      onClose={close}
    />
  );
}

function problemOf(error: unknown): string {
  if (isDaemonRpcError(error)) {
    if (error.status === StatusCode.NOT_FOUND)
      return "Not approved. The request has expired, or the device now shows another code.";
    if (error.status === StatusCode.UNAUTHENTICATED)
      return "Not approved. This computer no longer trusts this browser.";
  }
  return "Could not confirm the decision. Check Devices in Settings before trying again.";
}

function DeviceRequest({
  prompt,
  captureFocus,
  restoreFocus,
  onAnswer,
  onError,
  onClose,
}: {
  prompt: Prompt;
  captureFocus: () => void;
  restoreFocus: () => void;
  onAnswer: () => void;
  onError: () => void;
  onClose: () => void;
}) {
  const { client, computer, cloud, request } = prompt;
  const decide = useAccessMutation(
    { kind: "environment", key: environmentKey(client.target) },
    (decision: "approve" | "deny") => decideApproval(client.connectedRpc, request, decision),
  );
  const [ready, setReady] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, []);
  const connected = decide.isSuccess && decide.variables === "approve";
  const connecting = decide.isPending && decide.variables === "approve";
  const name = request.name || "A device";

  function answer(decision: "approve" | "deny") {
    onAnswer();
    decide.mutate(decision, {
      onError,
      onSuccess: () => {
        if (decision === "deny") onClose();
      },
    });
  }

  return (
    <Dialog open closeOnRouteChange={false} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false}
        overlayClassName="bg-fill-scrim/40"
        className="flex max-h-[calc(100dvh-2rem)] flex-col items-center gap-0 overflow-y-auto bg-surface-popover px-4 pt-10 pb-6 text-center max-sm:inset-x-4 max-sm:top-1/2 max-sm:bottom-auto max-sm:w-auto max-sm:-translate-y-1/2 max-sm:rounded-panel sm:px-8"
        onPointerDownOutside={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          captureFocus();
          title.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <ConnectionPicture cloud={cloud} connected={connected} />
        <DialogTitle
          ref={title}
          tabIndex={-1}
          className="mt-6 mb-0 text-headline font-semibold tracking-[-0.01em] text-balance wrap-anywhere outline-none"
        >
          {name} {connected ? "is connected" : "wants to connect"} to {computer}
        </DialogTitle>
        <DialogDescription className="mt-1.5 mb-0 text-body-xl leading-5.5 text-fg-muted">
          {connected
            ? "What needs you now reaches you there too."
            : "Approve only if its screen shows this code."}
        </DialogDescription>
        {!connected && (
          <span
            role="img"
            aria-label={`Code ${request.code.split("").join(" ")}`}
            className="mt-5 -mr-[0.05em] font-mono text-verification-code font-semibold tracking-wider max-sm:text-display"
          >
            {request.code}
          </span>
        )}
        {decide.isError && (
          <p role="alert" className="mt-3 mb-0 text-body text-danger">
            {problemOf(decide.error)}
          </p>
        )}
        <div className="mt-7 flex w-full gap-2.5">
          {connected ? (
            <Button
              type="button"
              variant="primary"
              size="large"
              className="flex-1 text-body-lg font-semibold"
              onClick={onClose}
            >
              Done
            </Button>
          ) : (
            <>
              <Button
                type="button"
                size="large"
                className="flex-1 text-body-lg font-semibold disabled:opacity-100"
                disabled={!ready || decide.isPending}
                loading={decide.isPending && decide.variables === "deny"}
                onClick={() => answer("deny")}
              >
                {decide.isPending && decide.variables === "deny" ? "Denying…" : "Deny"}
              </Button>
              <Button
                type="button"
                variant="primary"
                size="large"
                className="flex-1 text-body-lg font-semibold disabled:opacity-100"
                disabled={!ready || decide.isPending}
                loading={connecting}
                onClick={() => answer("approve")}
              >
                {connecting ? "Connecting…" : "Approve"}
              </Button>
            </>
          )}
        </div>
        <ConnectionSteps step={connected ? 3 : connecting ? 2 : 1} />
        {!connected && (
          <Button
            type="button"
            variant="ghost"
            iconOnly
            aria-label="Close"
            className="absolute top-3.5 right-3.5 size-7 text-fg-muted"
            onClick={onClose}
          >
            <X aria-hidden="true" />
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}
