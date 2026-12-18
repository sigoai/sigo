import type { ExplainerPublicRequest } from "@sigo/explainers/contract";
import {
  sameTerminalReference,
  type OperationApproval,
  type TerminalReference,
} from "@sigo/terminals/contract";
import { useId, useRef, useState, type ReactNode, type RefObject } from "react";

import { Button, cn } from "../../ui/index.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { decideOperationApproval, useComputerInbox } from "../inbox/inbox-api.ts";
import { ExplainerThumbnail, type ExplainerAccess } from "./explainer-discovery.tsx";
import { ExplainerPublicReview } from "./explainer-public-link.tsx";
import { TerminalExplainerReady } from "./explainer-ready-card.tsx";
import { useOwnerExplainers } from "./owner-explainers.tsx";
import { useExplainerCornerPlacement } from "./use-explainer-corner-placement.ts";
import {
  declineExplainerPublicRequest,
  useExplainerPublicLink,
} from "./use-explainer-public-link.ts";

export function TerminalExplainerRequests({
  reference,
  viewport,
}: {
  reference: TerminalReference;
  viewport: RefObject<HTMLElement | null>;
}) {
  const owner = useOwnerExplainers();
  const { inbox } = useComputerInbox(reference.environmentId, false);
  const approval = inbox?.approvals?.find(
    (approval) =>
      approval.explainer &&
      approval.state === "pending" &&
      sameTerminalReference(approval.terminal, reference),
  );
  if (approval?.explainer && owner)
    return (
      <CornerRequest
        key={approval.id}
        item={{ ...approval.explainer, title: approval.target }}
        access={owner.access}
        viewport={viewport}
      >
        <WorkspaceOrDeleteRequest approval={approval} corner />
      </CornerRequest>
    );
  const newest = owner?.replica?.publicRequests
    .filter(({ actor }) =>
      sameTerminalReference(
        { environmentId: actor.environmentId, coreId: actor.coreId, terminalId: actor.address },
        reference,
      ),
    )
    .reduce<ExplainerPublicRequest | undefined>(
      (latest, request) => (!latest || latest.createdAt < request.createdAt ? request : latest),
      undefined,
    );
  if (!owner || !newest)
    return <TerminalExplainerReady reference={reference} viewport={viewport} />;
  return (
    <CornerRequest key={newest.requestId} item={newest} access={owner.access} viewport={viewport}>
      <PublicRequest request={newest} access={owner.access} corner />
    </CornerRequest>
  );
}

export function InboxExplainerPublicRequests() {
  const owner = useOwnerExplainers();
  if (!owner) return null;
  return owner.replica?.publicRequests.map((request) => (
    <PublicRequest key={request.requestId} request={request} access={owner.access} />
  ));
}

function CornerRequest({
  item,
  access,
  viewport,
  children,
}: {
  item: Pick<ExplainerPublicRequest, "id" | "version" | "title" | "thumbnail">;
  access: ExplainerAccess;
  viewport: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const card = useRef<HTMLElement>(null);
  const placement = useExplainerCornerPlacement(viewport, card);
  return (
    <aside
      ref={card}
      data-slot="explainer-request-corner"
      style={{ bottom: placement?.bottom }}
      className={cn(
        "absolute end-shell-gap bottom-shell-gap z-20 w-explainer-ready-w max-w-[calc(100%-var(--shell-gap))] rounded-panel bg-surface-popover p-shell-gap text-fg-on-popover shadow-overlay ring-1 ring-line-overlay",
        !placement && "invisible",
      )}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => event.stopPropagation()}
    >
      <div
        data-explainer-corner-preview
        className={cn("h-explainer-ready-preview-h", placement?.compact && "invisible absolute")}
      >
        <ExplainerThumbnail
          item={{ ...item, thumbnail: item.thumbnail ? 1 : 0 }}
          access={access}
          ready
        />
      </div>
      {children}
    </aside>
  );
}

function PublicRequest({
  request,
  access,
  corner = false,
}: {
  request: ExplainerPublicRequest;
  access: ExplainerAccess;
  corner?: boolean;
}) {
  const titleId = useId();
  const publicLink = useExplainerPublicLink(access, request.id, request);
  const button = useRef<HTMLButtonElement>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [error, setError] = useState<string>();
  const agent = agentName(request.actor.agent ?? "The agent");

  async function decline() {
    setDeclining(true);
    setError(undefined);
    try {
      await declineExplainerPublicRequest(access, request);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not decline the Request.");
    } finally {
      setDeclining(false);
    }
  }

  return (
    <section
      data-explainer-corner-details
      aria-labelledby={titleId}
      className={cn(corner ? "px-2 pt-3 pb-1.5" : "rounded-row bg-surface-card p-3")}
    >
      {corner && (
        <p className="m-0 flex items-center gap-1.5 text-body-sm font-medium text-status-attention">
          <span aria-hidden="true" className="size-1.5 rounded-capsule bg-status-attention" />
          Needs you
        </p>
      )}
      <h2 id={titleId} className="mt-1.5 mb-1 text-body font-semibold">
        {corner ? `${agent} wants to make v${request.version} public` : request.title}
      </h2>
      <p className="m-0 text-body-sm text-fg-muted">
        {corner
          ? "You see exactly what readers get before anything goes out."
          : `${agent} wants to make v${request.version} public`}
      </p>
      <div className="mt-3.5 flex gap-2">
        <Button
          className="flex-1"
          type="button"
          variant="secondary"
          disabled={declining}
          onClick={() => void decline()}
        >
          Decline
        </Button>
        <Button
          className="flex-1"
          ref={button}
          type="button"
          variant="accent"
          disabled={declining}
          onClick={() => {
            publicLink.review.reset();
            setReviewOpen(true);
            publicLink.review.mutate(false);
          }}
        >
          Review…
        </Button>
      </div>
      {error && (
        <p role="alert" className="m-0 mt-2 text-body-sm text-danger">
          {error}
        </p>
      )}
      <ExplainerPublicReview
        publicLink={publicLink}
        open={reviewOpen}
        onClose={() => setReviewOpen(false)}
        returnFocus={() => button.current?.focus()}
      />
    </section>
  );
}

export function WorkspaceOrDeleteRequest({
  approval,
  corner = false,
}: {
  approval: OperationApproval;
  corner?: boolean;
}) {
  const client = useEnvironmentContext();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [settled, setSettled] = useState(false);
  const titleId = useId();
  const target = approval.explainer;
  if (!target || settled || approval.state !== "pending") return null;
  const { workspaceName, memberCount, version } = target;
  const share = workspaceName !== undefined;
  const agent = agentName(approval.agent);
  const title = share
    ? `${agent} wants to share this with ${workspaceName}`
    : `${agent} wants to delete this Explainer`;
  const message = share
    ? `${memberCount === undefined ? "Its members" : memberCount === 1 ? "Its 1 person" : `Its ${memberCount} people`} could read v${version} and comment. Your follow-ups stay private.`
    : "You can restore it for 30 days.";
  async function decide(decision: "approve" | "decline") {
    setBusy(true);
    setFailed(false);
    try {
      const result = await decideOperationApproval(client, approval, decision);
      if (result.state !== "pending") setSettled(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      data-explainer-corner-details
      aria-labelledby={titleId}
      className={corner ? "px-2 pt-3 pb-1.5" : "rounded-row bg-surface-card p-3"}
    >
      {corner && (
        <p className="m-0 flex items-center gap-1.5 text-body-sm font-medium text-status-attention">
          <span aria-hidden="true" className="size-1.5 rounded-capsule bg-status-attention" />
          Needs you
        </p>
      )}
      <h2 id={titleId} className="mt-1.5 mb-1 text-body font-semibold">
        {corner ? title : approval.target}
      </h2>
      <p className="m-0 text-body-sm text-fg-muted">{corner ? message : title}</p>
      <div className="mt-3.5 flex gap-2">
        <Button
          className="flex-1"
          type="button"
          variant="secondary"
          disabled={busy}
          onClick={() => void decide("decline")}
        >
          Decline
        </Button>
        <Button
          className="flex-1"
          type="button"
          variant={share ? "accent" : "destructive"}
          disabled={busy}
          onClick={() => void decide("approve")}
        >
          {share ? "Share" : "Delete"}
        </Button>
      </div>
      {failed && (
        <p role="alert" className="m-0 mt-2 text-body-sm text-danger">
          Could not confirm the decision. Check the Request before trying again.
        </p>
      )}
    </section>
  );
}

function agentName(agent: string): string {
  if (agent === "claude-code") return "Claude";
  if (agent === "codex") return "Codex";
  return agent;
}
