import { revealHiddenCharacters } from "@sigo/connectors/contract";
import { type BotConnectionRow, type CatalogList } from "@sigo/connectors/headless";

import { cn, Dialog, DialogContent } from "../../../ui/index.ts";
import { BrowserStep } from "./browser-step.tsx";
import { CatalogStep } from "./catalog-step.tsx";
import { ReviewChangeStep, ReviewStep } from "./review-step.tsx";
import { reviewChange, reviewTool } from "./server-tools.ts";
import { TokenStep } from "./token-step.tsx";
import { UrlStep } from "./url-step.tsx";
import type { ConnectorDialogFlow, ConnectorStep } from "./use-connector-dialog.ts";

/** Steps with a list are wide. */
const WIDE: ReadonlySet<ConnectorStep["name"]> = new Set(["catalog", "review", "changed"]);

const BLURRED =
  "bg-fill-scrim/40 backdrop-blur-sm [@media(prefers-reduced-transparency:reduce)]:backdrop-blur-none";

const NO_CATALOG: CatalogList = { unused: [], services: [], kinds: [] };

/**
 * `Add a connector`, and signing in again or reviewing a server from a row (DeskAddConnector board,
 * decision 0209). It closes by itself when it is done.
 */
export function ConnectorDialog({
  flow,
  hidden = false,
  catalog = NO_CATALOG,
  onTurnOn,
  onTurnOff,
}: {
  readonly flow: ConnectorDialogFlow;
  /** Its page is not in front. What was begun goes on. */
  readonly hidden?: boolean | undefined;
  /** What `openCatalog` shows. Settings has none: nothing is added there. */
  readonly catalog?: CatalogList | undefined;
  readonly onTurnOn?: ((row: BotConnectionRow) => void) | undefined;
  /** The way out of a change that the owner does not want, for the Bot of the dialog. */
  readonly onTurnOff?: ((connectionId: string) => void) | undefined;
}) {
  const { step, place } = flow;
  return (
    <Dialog
      open={step !== undefined && !hidden}
      // The page that shows the rows owns it. A change of the address there ends no sign-in.
      closeOnRouteChange={false}
      onOpenChange={(open) => {
        if (!open) flow.close();
      }}
    >
      {step && (
        <DialogContent
          data-slot="connector-dialog"
          data-step={step.name}
          size={WIDE.has(step.name) ? "wide" : "default"}
          showCloseButton={false}
          // Each step says what it is about in its first lines.
          aria-describedby={undefined}
          // A press beside the dialog must not end a sign-in or lose what was typed.
          onInteractOutside={(event) => {
            if (step.name !== "catalog") event.preventDefault();
          }}
          // The Desktop window puts what is behind it out of focus.
          {...(place.host && { overlayClassName: BLURRED })}
          className={cn(
            "max-h-[calc(100dvh-2rem)] grid-rows-[minmax(0,1fr)] gap-0 bg-surface-popover p-6",
            step.name === "catalog" && "pb-3",
          )}
        >
          <Step
            flow={flow}
            step={step}
            catalog={catalog}
            onTurnOn={onTurnOn}
            onTurnOff={onTurnOff}
          />
        </DialogContent>
      )}
    </Dialog>
  );
}

function Step({
  flow,
  step,
  catalog,
  onTurnOn,
  onTurnOff,
}: {
  readonly flow: ConnectorDialogFlow;
  readonly step: ConnectorStep;
  readonly catalog: CatalogList;
  readonly onTurnOn: ((row: BotConnectionRow) => void) | undefined;
  readonly onTurnOff: ((connectionId: string) => void) | undefined;
}) {
  const { api, place, close } = flow;
  switch (step.name) {
    case "catalog":
      return (
        <CatalogStep
          list={catalog}
          place={place}
          onTurnOn={(row) => {
            close();
            onTurnOn?.(row);
          }}
          onSignIn={flow.signIn}
          onAddByUrl={flow.addByUrl}
          onClose={close}
        />
      );
    case "browser":
      return (
        <BrowserStep
          target={step.target}
          place={place}
          phase={flow.browser.phase}
          onReopen={flow.browser.reopen}
          onUseToken={
            step.target.entry.signIn.includes("token")
              ? () => flow.chooseToken(step.target)
              : undefined
          }
          onCancel={close}
        />
      );
    case "token":
      return (
        <TokenStep
          target={step.target}
          place={place}
          pending={api.connectToken.isPending}
          problem={step.problem}
          onConnect={(token) => flow.connectToken(step.target, token)}
          onEdit={flow.clearProblem}
          onCancel={close}
        />
      );
    case "url":
      return (
        <UrlStep
          draft={step.draft}
          trouble={step.trouble}
          place={place}
          pending={api.inspectMcp.isPending || api.saveMcp.isPending}
          reconnect={step.reconnect?.name}
          onChange={flow.editServer}
          onConnect={flow.connectServer}
          onCancel={close}
        />
      );
    case "review":
      return (
        <ReviewStep
          // The text of other tools has to be opened again.
          key={step.server.manifestHash}
          serverName={revealHiddenCharacters(step.server.serverName)}
          tools={step.server.tools.map(reviewTool)}
          place={place}
          pending={api.saveMcp.isPending || api.inspectMcp.isPending}
          problem={step.problem}
          onAllow={flow.allowServer}
          onCancel={close}
        />
      );
    case "changed":
      return (
        <ReviewChangeStep
          key={step.manifest?.liveManifestHash}
          serverName={step.row.name}
          tools={step.manifest && reviewChange(step.manifest)}
          place={place}
          pending={api.approveDrift.isPending}
          problem={step.problem}
          onAllow={flow.allowChange}
          onRetry={() => flow.review(step.row)}
          onTurnOff={
            onTurnOff &&
            (() => {
              close();
              onTurnOff(step.row.connection.id);
            })
          }
          onCancel={close}
        />
      );
  }
}
