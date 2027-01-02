import type { AccountEnvironments } from "@sigo/relay/contract";
import { ChevronRight, Cloud, Laptop } from "lucide-react";
import type { ReactNode } from "react";

import { Button, buttonVariants, cn } from "../../ui/index.ts";
import { EmptyArt } from "../../ui/patterns/empty-page.tsx";
import { useAccountInbox } from "../inbox/account-inbox.ts";
import { computerState } from "./offline-for.ts";

type Computer = AccountEnvironments["environments"][number];

function FirstUsePage({
  title,
  detail,
  children,
}: {
  title: string;
  detail: string;
  children: ReactNode;
}) {
  return (
    <main className="workbench-cover ring-hairline m-(--card-gap) max-w-none overflow-y-auto rounded-card bg-surface-pane! px-8 pt-8 pb-18 ring-line">
      <section
        aria-labelledby="first-title"
        className="m-auto flex w-full max-w-100 flex-col items-center text-center text-body leading-5 text-fg"
      >
        <EmptyArt shape="computer" className="max-w-full" />
        <h1
          id="first-title"
          className="m-0 mt-4 text-title-lg font-semibold tracking-[-0.01em] text-balance wrap-anywhere"
        >
          {title}
        </h1>
        <p className="m-0 mt-1 text-balance wrap-anywhere text-fg-muted">{detail}</p>
        {children}
      </section>
    </main>
  );
}

export function FirstUse({
  name,
  computers,
  onChoose,
}: {
  name: string;
  computers: readonly Computer[];
  onChoose: (computer: Computer) => void;
}) {
  const { now } = useAccountInbox();
  if (computers.length === 0)
    return (
      <FirstUsePage
        title="Put your agents to work"
        detail={`Install Sigo on your Mac and sign in there as ${name}. It opens here by itself.`}
      >
        <a
          href="https://sigo.sh/download/mac"
          className={cn(
            buttonVariants({ variant: "primary" }),
            "mt-4.5 h-8 px-4 text-body font-semibold text-fg-on-primary! no-underline!",
          )}
        >
          Get Sigo for Mac
        </a>
        <p className="m-0 mt-7 text-label leading-5 text-fg-subtle">
          On a server with Sigo, run{" "}
          <code className="font-mono text-fg-muted">sigo computer link --device-code</code>
        </p>
      </FirstUsePage>
    );
  return (
    <FirstUsePage
      title="Choose a computer to open"
      detail="It asks you there before this browser gets in."
    >
      <ul aria-label="Computers" className="m-0 mt-5 w-full list-none p-0 text-left">
        {computers.map((computer) => {
          const Icon = computer.origin?.kind === "cloud" ? Cloud : Laptop;
          return (
            <li key={computer.id} className="not-first:border-t not-first:border-line">
              <button
                type="button"
                disabled={!computer.online}
                onClick={() => onChoose(computer)}
                className="flex min-h-11 w-full items-center gap-3 rounded-row px-3 text-left text-body enabled:hover:bg-fill-hover disabled:text-fg-subtle"
              >
                <Icon aria-hidden="true" className="size-4 flex-none text-fg-subtle" />
                <span className="min-w-0 flex-1 wrap-anywhere">{computer.name}</span>
                {computer.online ? (
                  <ChevronRight aria-hidden="true" className="size-3.5 flex-none text-fg-subtle" />
                ) : (
                  <span className="flex-none text-label text-fg-subtle">
                    {computerState(computer, now)}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </FirstUsePage>
  );
}

export function FirstUseApproval({
  name,
  code,
  onBack,
  onRetry,
  retrying,
  declined,
  expired,
  interrupted,
}: {
  name: string;
  code: string | undefined;
  onBack: () => void;
  onRetry: () => void;
  retrying: boolean;
  declined: boolean;
  expired: boolean;
  interrupted: boolean;
}) {
  const title = declined
    ? `${name} did not let this browser in`
    : expired
      ? `Nobody answered on ${name}`
      : interrupted
        ? `Could not reach ${name}`
        : code
          ? `Press Approve on ${name}`
          : `Opening ${name}`;
  const detail = declined
    ? "Someone pressed Deny there."
    : expired
      ? "The code is no longer valid. Ask again when you are at that computer."
      : interrupted
        ? "Check your connection, then try again."
        : code
          ? "Only if Sigo shows this code there. It then opens here by itself."
          : "Waiting for the computer to answer.";
  const again = declined || expired || interrupted;
  return (
    <FirstUsePage title={title} detail={detail}>
      {again ? (
        <Button
          type="button"
          variant="primary"
          className="mt-4.5 h-8 px-4 text-body font-semibold"
          disabled={retrying}
          onClick={onRetry}
        >
          {interrupted && !declined && !expired ? "Try again" : "Ask again"}
        </Button>
      ) : (
        code && (
          <span
            role="img"
            aria-label={`Code ${code
              .split("-")
              .map((part) => part.split("").join(" "))
              .join(", ")}`}
            className="-me-[0.05em] mt-4.5 font-mono text-verification-code font-semibold tracking-[0.05em] max-sm:text-display-sm"
          >
            {code}
          </span>
        )
      )}
      <Button
        type="button"
        variant="ghost"
        className={`${again ? "mt-1" : "mt-4.5"} h-8 px-3 text-body text-fg-muted`}
        onClick={onBack}
      >
        Choose another computer
      </Button>
      {!again && code && (
        <p className="m-0 mt-7 text-label leading-5 text-fg-subtle">
          No screen there? Run <code className="font-mono text-fg-muted">sigo device list</code>,
          then <code className="font-mono text-fg-muted">sigo device approve</code>.
        </p>
      )}
    </FirstUsePage>
  );
}
