import type { DeviceSignInPhase } from "@sigo/connectors/headless";
import type { ReactNode } from "react";

import { BrowserStep } from "../../features/connectors/dialog/browser-step.tsx";
import { CatalogStep } from "../../features/connectors/dialog/catalog-step.tsx";
import { DeviceCodeStep } from "../../features/connectors/dialog/device-code-step.tsx";
import { ReviewChangeStep, ReviewStep } from "../../features/connectors/dialog/review-step.tsx";
import { reviewChange, reviewTool } from "../../features/connectors/dialog/server-tools.ts";
import type { SignInTarget } from "../../features/connectors/dialog/sign-in-target.ts";
import { InDialog } from "../../features/connectors/dialog/step-frame.tsx";
import { TokenStep } from "../../features/connectors/dialog/token-step.tsx";
import {
  EMPTY_SERVER,
  UrlLimitStep,
  UrlStep,
  type ServerDraft,
  type ServerTrouble,
} from "../../features/connectors/dialog/url-step.tsx";
import type { BrowserSignInPhase } from "../../features/connectors/use-browser-sign-in.ts";
import { cn } from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import {
  CATALOG_LIST,
  FIRST_CATALOG_LIST,
  GITHUB,
  LINEAR,
  rowOf,
  WIKI_CHANGE,
  WIKI_LONG_TOOLS,
  WIKI_TOOLS,
} from "../fixtures-connectors.ts";
import { GalleryState } from "../gallery-frame.tsx";

// DeskAddConnector (decision 0213, SIGO-1362): every step of the dialog, drawn without its veil.

const noop = () => undefined;

const PLACE = { botName: "Iris", computerName: "MacBook Pro", host: true };

/** The panel of the dialog without the veil. */
function Panel({
  wide = false,
  children,
}: {
  readonly wide?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "relative rounded-panel bg-surface-popover p-6 text-fg shadow-modal ring-1 ring-line",
        wide ? "w-160" : "w-120",
      )}
    >
      <InDialog value={false}>{children}</InDialog>
    </div>
  );
}

function Catalog({
  list = CATALOG_LIST,
  initial,
}: Partial<Pick<Parameters<typeof CatalogStep>[0], "list" | "initial">>) {
  return (
    <Panel wide>
      <div className="-mb-3">
        <CatalogStep
          list={list}
          place={PLACE}
          initial={initial}
          onTurnOn={noop}
          onSignIn={noop}
          onAddByUrl={noop}
          onClose={noop}
        />
      </div>
    </Panel>
  );
}

function CatalogGallery() {
  return (
    <div className="flex flex-col gap-6">
      <GalleryState title="Catalog" code="step=catalog">
        <Catalog />
      </GalleryState>
      <GalleryState title="A computer without sign-ins" code="step=first">
        <Catalog list={FIRST_CATALOG_LIST} />
      </GalleryState>
      <GalleryState title="One kind" code="step=kind">
        <Catalog initial={{ kind: "Operations" }} />
      </GalleryState>
      <GalleryState title="Search" code="step=search">
        <Catalog initial={{ typed: "not" }} />
      </GalleryState>
      <GalleryState title="No match" code="step=noMatch">
        <Catalog initial={{ typed: "Figma" }} />
      </GalleryState>
    </div>
  );
}

const linear = rowOf("conn_linear");

const BROWSER_STEPS: readonly {
  readonly step: string;
  readonly title: string;
  readonly phase: BrowserSignInPhase;
  readonly target?: Partial<SignInTarget>;
}[] = [
  { step: "waiting", title: "Waiting", phase: { kind: "waiting", long: false } },
  { step: "waitingLong", title: "Waiting for long", phase: { kind: "waiting", long: true } },
  {
    step: "another",
    title: "Another account",
    phase: { kind: "waiting", long: false },
    target: { inUse: linear },
  },
  { step: "saving", title: "Saving", phase: { kind: "saving" } },
  {
    step: "reconnect",
    title: "Reconnect",
    phase: { kind: "waiting", long: false },
    target: { reconnect: linear },
  },
  {
    step: "cancelled",
    title: "Cancelled",
    phase: { kind: "ended", problem: { kind: "cancelled" } },
  },
  {
    step: "failed",
    title: "Refused by the service",
    phase: { kind: "ended", problem: { kind: "refused", code: "temporarily_unavailable" } },
  },
  {
    step: "offline",
    title: "The computer went away",
    phase: { kind: "ended", problem: { kind: "offline" } },
  },
  {
    step: "unsupported",
    title: "No sign-in page",
    phase: {
      kind: "ended",
      problem: {
        kind: "unsupported",
        text: "Sigo cannot sign in to Linear in the browser. Paste an API token instead.",
      },
    },
  },
];

const CODE = {
  userCode: "WDJB-MJHT",
  verificationUrl: "https://github.com/login/device",
  minutes: 15,
};

const CODE_PHASES: readonly {
  readonly step: string;
  readonly title: string;
  readonly phase: DeviceSignInPhase;
}[] = [
  { step: "code", title: "Code", phase: { kind: "code", code: CODE } },
  { step: "codeExpired", title: "Code ran out", phase: { kind: "expired", code: CODE } },
  {
    step: "repositories",
    title: "No repository yet",
    phase: { kind: "choosing", connection: rowOf("conn_github").connection },
  },
];

const SAMPLE_TOKEN = "x".repeat(20);

function SignInGallery() {
  return (
    <div className="flex flex-col gap-6">
      {BROWSER_STEPS.map(({ step, title, phase, target }) => (
        <GalleryState key={step} title={title} code={`step=${step}`}>
          <Panel>
            <BrowserStep
              target={{ entry: LINEAR, ...target }}
              place={PLACE}
              phase={phase}
              onReopen={noop}
              onUseToken={noop}
              onCancel={noop}
            />
          </Panel>
        </GalleryState>
      ))}
      {CODE_PHASES.map(({ step, title, phase }) => (
        <GalleryState key={step} title={title} code={`step=${step}`}>
          <Panel>
            <DeviceCodeStep
              name="GitHub"
              signIn={{ phase, restart: noop, skipChoice: noop }}
              who="Iris"
              computerName="MacBook Pro"
              onUseToken={noop}
              onCancel={noop}
            />
          </Panel>
        </GalleryState>
      ))}
      <GalleryState title="Token" code="step=token">
        <Token />
      </GalleryState>
      <GalleryState title="Token not accepted" code="step=tokenRejected">
        <Token
          initialToken={SAMPLE_TOKEN}
          problem="GitHub did not accept this token. Check that it has not expired, or make a new one."
        />
      </GalleryState>
    </div>
  );
}

function Token({
  problem,
  initialToken,
}: Partial<Pick<Parameters<typeof TokenStep>[0], "problem" | "initialToken">>) {
  return (
    <Panel>
      <TokenStep
        target={{ entry: GITHUB }}
        place={PLACE}
        pending={false}
        problem={problem}
        initialToken={initialToken}
        onConnect={noop}
        onEdit={noop}
        onUseCode={noop}
        onCancel={noop}
      />
    </Panel>
  );
}

const WIKI = "https://wiki.acme.example/mcp";

const URL_STEPS: readonly {
  readonly step: string;
  readonly title: string;
  readonly draft: Partial<ServerDraft>;
  readonly trouble?: ServerTrouble;
  readonly pending?: boolean;
}[] = [
  { step: "url", title: "Address", draft: {} },
  {
    step: "urlToken",
    title: "With a token",
    draft: { address: WIKI, signIn: "token", token: SAMPLE_TOKEN },
  },
  { step: "urlOpen", title: "Without a sign-in", draft: { address: WIKI, signIn: "none" } },
  { step: "urlChecking", title: "Connecting", draft: { address: WIKI }, pending: true },
  {
    step: "urlNotFound",
    title: "Nothing answers",
    draft: { address: "https://wiki.acme.exmple/mcp" },
    trouble: {
      address:
        "Nothing answers at this address. Check the spelling, and that MacBook Pro can reach it.",
    },
  },
  {
    step: "urlNoServer",
    title: "Something else answers",
    draft: { address: "https://wiki.acme.example" },
    trouble: {
      address: "This is a web page, not an MCP server. Its address often ends in /mcp.",
    },
  },
  {
    step: "urlNeedsToken",
    title: "The server needs a token",
    draft: { address: WIKI, signIn: "token" },
    trouble: {
      signIn: "The server does not say how to sign in. Paste a token from the people who run it.",
    },
  },
  {
    step: "urlCommand",
    title: "A command",
    draft: { address: "npx -y @acme/wiki-mcp" },
    trouble: {
      address:
        "This is a command. Sigo connects only to a server with an address that starts with https://.",
    },
  },
];

function ServerGallery() {
  return (
    <div className="flex flex-col gap-6">
      {URL_STEPS.map(({ step, title, draft, trouble = {}, pending = false }) => (
        <GalleryState key={step} title={title} code={`step=${step}`}>
          <Panel>
            <UrlStep
              draft={{ ...EMPTY_SERVER, ...draft }}
              trouble={trouble}
              place={PLACE}
              pending={pending}
              onChange={noop}
              onConnect={noop}
              onCancel={noop}
            />
          </Panel>
        </GalleryState>
      ))}
      <GalleryState title="No room in the plan" code="step=urlLimit">
        <Panel>
          <UrlLimitStep
            planName="Pro"
            limit={10}
            onComparePlans={noop}
            onOpenConnectors={noop}
            onCancel={noop}
          />
        </Panel>
      </GalleryState>
      <GalleryState title="Review" code="step=review">
        <Review tools={WIKI_TOOLS} />
      </GalleryState>
      <GalleryState title="Review with a long text" code="step=reviewLong">
        <Review tools={WIKI_LONG_TOOLS} />
      </GalleryState>
      <GalleryState title="Changed" code="step=reviewChanged">
        <Panel wide>
          <ReviewChangeStep
            serverName="Acme wiki"
            tools={reviewChange(WIKI_CHANGE)}
            place={PLACE}
            pending={false}
            problem={undefined}
            onAllow={noop}
            onRetry={noop}
            onTurnOff={noop}
            onCancel={noop}
          />
        </Panel>
      </GalleryState>
    </div>
  );
}

function Review({ tools }: { readonly tools: readonly (typeof WIKI_TOOLS)[number][] }) {
  return (
    <Panel wide>
      <ReviewStep
        serverName="Acme wiki"
        tools={tools.map(reviewTool)}
        place={PLACE}
        pending={false}
        problem={undefined}
        onAllow={noop}
        onRetry={noop}
        onCancel={noop}
      />
    </Panel>
  );
}

export const connectorDialogEntries = {
  "connector-catalog": { covers: [], render: CatalogGallery },
  "connector-server": { covers: [], render: ServerGallery },
  "connector-sign-in": { covers: [], render: SignInGallery },
} satisfies GalleryGroup;
