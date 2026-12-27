import type { TaskWordsView } from "@sigo/bots/contract";
import { Circle } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { Button } from "./button.tsx";
import { cn } from "./lib/utils.ts";

// What the two cards about Lent terminals have in common (board BotLendCard).

export const FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-line-focus";
export const SMALL = "text-label leading-4";
export function Surface({ className, ...props }: ComponentProps<"section">) {
  return (
    <section
      data-slot="bot-lend-card"
      className={cn(
        "box-border flex w-full max-w-170 flex-col rounded-panel bg-surface-popover px-5.5 pt-4.5 pb-4 text-body leading-5 text-fg shadow-composer",
        className,
      )}
      {...props}
    />
  );
}

export function Title({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <h3
      className={cn(
        "m-0 mb-1 text-title-lg leading-6.5 font-semibold text-pretty wrap-anywhere",
        className,
      )}
    >
      {children}
    </h3>
  );
}

export function About({ children }: { children: ReactNode }) {
  return (
    <p className="m-0 max-w-[62ch] text-body-lg leading-5.25 text-pretty wrap-anywhere whitespace-pre-line text-fg-muted">
      {children}
    </p>
  );
}

export function Effect(props: { children: ReactNode; role?: "status" }) {
  return <p className="m-0 mt-3.5 text-pretty text-fg-muted" {...props} />;
}

export function Offline({ text }: { text: string }) {
  return (
    <div role="status" className="mt-3.5 rounded-card bg-fill-faint px-3.5 py-3">
      <p className="m-0 text-body-lg leading-5.25 font-semibold">Computer offline</p>
      <p className="m-0 mt-0.5 text-pretty text-fg-muted">{text}</p>
    </div>
  );
}

export function Action({ className, ...props }: ComponentProps<typeof Button>) {
  return <Button type="button" className={cn("h-8 text-body", className)} {...props} />;
}

export function Quiet({ className, ...props }: ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={cn(
        "-mr-2.5 ml-auto h-7.5 flex-none cursor-pointer rounded-row border-0 bg-transparent px-2.5 text-body whitespace-nowrap text-fg-subtle hover:bg-fill-regular hover:text-fg disabled:cursor-default disabled:text-fg-disabled",
        FOCUS,
        className,
      )}
      {...props}
    />
  );
}

export const Footer = ({ children }: { children: ReactNode }) => (
  <footer className="flex flex-wrap items-center gap-2 pt-4">{children}</footer>
);

/** The words of a Task, as they are read. `TaskFields` edits the same ones. */
export function TaskWords({ view: { about, checks, title } }: { readonly view: TaskWordsView }) {
  return (
    <>
      <Title className="mt-2.5">{title}</Title>
      {about && <About>{about}</About>}
      {checks.length > 0 && (
        <>
          <h4 className={cn("m-0 mt-4 mb-0.5 font-medium text-fg-muted", SMALL)}>Done when</h4>
          <ul className="m-0 list-none p-0">
            {[...new Set(checks)].map((check) => (
              <li key={check} className="flex items-start gap-2.5 py-1 text-body-lg leading-5.25">
                <Circle aria-hidden="true" className="mt-0.5 size-4 flex-none text-fg-subtle" />
                <span className="min-w-0 flex-1 wrap-anywhere">{check}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
