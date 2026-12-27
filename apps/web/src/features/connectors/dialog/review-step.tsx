import { formatApprovalCut, reviewFields } from "@sigo/bots/contract";
import type { ReviewedTool, ReviewedTools } from "@sigo/connectors/headless";
import { useRef, useState } from "react";

import { cn } from "../../../ui/index.ts";
import { whoUses, type ConnectorPlace } from "./sign-in-target.ts";
import { SMALL_BUTTON, SMALL_BUTTON_TONE, StepFrame } from "./step-frame.tsx";

/**
 * The tools of a server, whole and in its own words, before a Bot may use them. `Allow` waits until
 * every long text was opened (rule A8).
 */
export function ReviewStep({
  serverName,
  tools: read,
  place,
  pending,
  problem,
  onAllow,
  onRetry,
  onCancel,
}: {
  readonly serverName: string;
  /** Undefined while the server is asked what it has now. */
  readonly tools: readonly ReviewedTool[] | undefined;
  readonly place: ConnectorPlace;
  readonly pending: boolean;
  readonly problem: string | undefined;
  readonly onAllow: () => void;
  /** Asks the server again after it did not answer. */
  readonly onRetry: () => void;
  readonly onCancel: () => void;
}) {
  const tools = read ?? [];
  const reading = useReading(tools);
  const count = `${tools.length} ${tools.length === 1 ? "tool" : "tools"}`;
  const who = whoUses(place);
  return (
    <StepFrame
      title={`Let ${who} use ${serverName}?`}
      lead={read && leadOf(tools.length, place)}
      now={read || problem !== undefined ? undefined : `Asking ${serverName} what it has…`}
      help={
        reading.cut
          ? "Show the full text to allow these tools."
          : read &&
            `If the server changes a tool, ${place.botName ?? "every Bot"} stops using all of them until you have read the change.`
      }
      button={
        problem !== undefined && !read
          ? { label: "Try again", tone: "main", onPress: onRetry }
          : {
              label: read ? `Allow ${count}` : "Allow",
              tone: "main",
              disabled: reading.cut || !read,
              busy: pending,
              onPress: onAllow,
            }
      }
      onCancel={onCancel}
    >
      <Problem text={problem} />
      <ToolGroup label="Tools" tools={tools} reading={reading} />
    </StepFrame>
  );
}

/** The same server after its tools changed: only what differs. */
export function ReviewChangeStep({
  serverName,
  tools,
  place,
  pending,
  problem,
  onAllow,
  onRetry,
  onTurnOff,
  onCancel,
}: {
  readonly serverName: string;
  /** Undefined while the server is asked what it has now. */
  readonly tools: ReviewedTools | undefined;
  readonly place: ConnectorPlace;
  readonly pending: boolean;
  readonly problem: string | undefined;
  readonly onAllow: () => void;
  /** Asks the server again after it did not answer. */
  readonly onRetry: () => void;
  readonly onTurnOff: (() => void) | undefined;
  readonly onCancel: () => void;
}) {
  const { changed = [], added = [], removed = [], same = 0 } = tools ?? {};
  const reading = useReading([...changed, ...added]);
  const who = place.botName ?? "No Bot";
  return (
    <StepFrame
      title={`${serverName} changed its tools`}
      lead={`${place.botName ? `${who} can’t` : `${who} can`} use it until you allow the change. The words are the server’s own.`}
      quiet={onTurnOff && { label: `Turn off for ${who}`, onPress: onTurnOff }}
      now={tools || problem ? undefined : `Asking ${serverName} what it has now…`}
      help={reading.cut ? "Show the full text to allow the change." : tools && restOf(same, place)}
      button={
        problem !== undefined && !tools
          ? { label: "Try again", tone: "main", onPress: onRetry }
          : {
              label: "Allow the change",
              tone: "main",
              disabled: reading.cut || !tools,
              busy: pending,
              onPress: onAllow,
            }
      }
      onCancel={onCancel}
    >
      <Problem text={problem} />
      <ToolGroup label="Changed" titled tools={changed} reading={reading} />
      <ToolGroup label="New" titled tools={added} reading={reading} />
      <ToolGroup label="Removed" titled tools={removed} reading={reading} />
    </StepFrame>
  );
}

function leadOf(count: number, place: ConnectorPlace): string {
  return count === 1
    ? `This is its one tool, in the server’s own words. ${askedEachTime(place, "it")}`
    : `These are its ${count} tools, in the server’s own words. ${askedEachTime(place, "one")}`;
}

function askedEachTime({ botName }: ConnectorPlace, what: "it" | "one"): string {
  return botName
    ? `${botName} asks you each time before it uses ${what}.`
    : `You are asked each time before ${what} is used.`;
}

function restOf(same: number, place: ConnectorPlace): string {
  const asks = askedEachTime(place, "one");
  if (same === 0) return asks;
  return same === 1
    ? `The other one is as you allowed it. ${asks}`
    : `The other ${same} are as you allowed them. ${asks}`;
}

function Problem({ text }: { readonly text: string | undefined }) {
  if (text === undefined) return null;
  return (
    <p role="alert" className="m-0 mt-4 text-body leading-5 text-pretty text-danger">
      {text}
    </p>
  );
}

interface Reading {
  readonly opened: ReadonlySet<string>;
  readonly open: (name: string) => void;
  /** A text is still cut, so nothing can be allowed. */
  readonly cut: boolean;
}

function useReading(tools: readonly ReviewedTool[]): Reading {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  return {
    opened,
    open: (name) => setOpened((before) => new Set([...before, name])),
    cut: tools.some(
      (tool) => reviewFields(partsOf(tool), opened.has(tool.name)).state === "closed",
    ),
  };
}

const TAKES = "takes";

function partsOf({ fields, takes }: ReviewedTool) {
  return takes === undefined ? fields : [...fields, { label: TAKES, value: `Takes ${takes}` }];
}

function ToolGroup({
  label,
  titled = false,
  tools,
  reading,
}: {
  readonly label: string;
  readonly titled?: boolean;
  readonly tools: readonly ReviewedTool[];
  readonly reading: Reading;
}) {
  if (tools.length === 0) return null;
  return (
    <section aria-label={label} className={titled ? "mt-6" : "mt-3.5"}>
      {titled && <h3 className="m-0 mb-0.5 text-label font-medium text-fg-muted">{label}</h3>}
      {tools.map((tool) => (
        <Tool key={tool.name} tool={tool} reading={reading} />
      ))}
    </section>
  );
}

function Tool({ tool, reading }: { readonly tool: ReviewedTool; readonly reading: Reading }) {
  const root = useRef<HTMLDivElement>(null);
  const { fields, state } = reviewFields(partsOf(tool), reading.opened.has(tool.name));
  const takes = fields.find((field) => field.label === TAKES);
  const texts = fields.filter((field) => field !== takes);
  const compared = texts.filter((field) => field.label !== "");
  return (
    <div
      ref={root}
      tabIndex={-1}
      data-slot="connector-tool"
      className="border-line py-2.5 text-body leading-5 outline-none not-first-of-type:border-t"
    >
      <code className="font-mono text-body leading-5 font-medium break-all text-fg">
        {tool.name}
      </code>
      {texts.map(
        (field) =>
          field.label === "" && (
            <p key="text" className={cn(SERVER_TEXT, "text-fg-muted")}>
              {field.text}
              <Cut hidden={field.hidden} />
            </p>
          ),
      )}
      {compared.length > 0 && (
        <dl className="m-0 mt-0.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
          {compared.map((field) => (
            <div key={field.label} className="contents">
              <dt className="text-fg-subtle">{field.label}</dt>
              <dd
                className={cn(
                  SERVER_TEXT,
                  field.label === "Before" || field.label === "Took" ? "text-fg-muted" : "text-fg",
                )}
              >
                {field.text}
                <Cut hidden={field.hidden} />
              </dd>
            </div>
          ))}
        </dl>
      )}
      {takes && (
        <p className={cn(SERVER_TEXT, "text-label text-fg-subtle")}>
          {takes.text}
          <Cut hidden={takes.hidden} />
        </p>
      )}
      {state === "closed" && (
        <button
          type="button"
          aria-label={`Show full text of ${tool.name}`}
          onClick={() => {
            reading.open(tool.name);
            // The button goes away; the focus stays with the text it opened.
            root.current?.focus();
          }}
          className={cn(SMALL_BUTTON, SMALL_BUTTON_TONE.soft, "mt-2")}
        >
          Show full text
        </button>
      )}
    </div>
  );
}

const SERVER_TEXT = "m-0 text-pretty wrap-anywhere whitespace-pre-wrap";

function Cut({ hidden }: { readonly hidden: number }) {
  return hidden > 0 ? (
    <b className="block font-semibold text-fg">{formatApprovalCut(hidden)}</b>
  ) : null;
}
