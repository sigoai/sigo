// Gallery chat fixtures: fixed messages, threads, bot decision views, and minimal card registry.
import type { BotDecisionCardView } from "@sigo/bots/contract";
import { useState, type ReactNode } from "react";
import { Text, View } from "react-native";

import {
  ChatCardRegistryProvider,
  ChatComposer,
  ChatThreadComposer,
  ChatThreadComposerAttach,
  GlassIconButton,
  MessageRow,
  TerminalKeyBar,
  type ChatAction,
  type ChatCardRegistry,
  type ChatMessageView,
} from "../../../ui/index.ts";
import { CHAT_REQUEST_OPTIONS, FIXED_NOW, noop, REQUEST_TEXT } from "../fixtures.ts";

export const ACTIONS: readonly ChatAction[] = ["copy", "reply", "react", "remove"];

/** Card renderers are registered by the shell; Gallery registers a minimal request card reading fixture copy. */
export const REGISTRY: ChatCardRegistry = {
  renderers: {
    request: () => (
      <View className="rounded-card bg-surface-card p-3">
        <Text className="text-body text-fg">{REQUEST_TEXT}</Text>
      </View>
    ),
  },
  fallback: (kind) => <Text className="text-caption text-fg-muted">{`Unknown card: ${kind}`}</Text>,
};

export function WithRegistry({ children }: { children: ReactNode }) {
  return <ChatCardRegistryProvider registry={REGISTRY}>{children}</ChatCardRegistryProvider>;
}

export function Row({ message, mine }: { message: ChatMessageView; mine: boolean }) {
  return (
    <WithRegistry>
      <MessageRow message={message} mine={mine} actions={ACTIONS} onAction={noop} onReact={noop} />
    </WithRegistry>
  );
}

export function ComposerDemo({
  busy,
  initial,
  locked,
  sending,
  ready = true,
  statusLabel,
}: {
  busy: boolean;
  initial: string;
  locked?: boolean;
  sending?: boolean;
  ready?: boolean;
  statusLabel?: string;
}) {
  const [value, setValue] = useState(initial);
  return (
    <ChatComposer
      value={value}
      onChangeText={setValue}
      placeholder="Reply to claude"
      onSend={() => setValue("")}
      onStop={noop}
      busy={busy}
      ready={ready}
      sendLabel="Send"
      stopLabel="Stop"
      placement="inline"
      testID="gallery-composer"
      {...(locked === true && { locked })}
      {...(sending === true && { sending })}
      {...(statusLabel !== undefined && { statusLabel })}
    />
  );
}

export function ThreadComposerDemo({
  initial,
  stoppable = false,
  sending = false,
  ready = true,
}: {
  initial: string;
  stoppable?: boolean;
  sending?: boolean;
  ready?: boolean;
}) {
  const [value, setValue] = useState(initial);
  return (
    <ChatThreadComposer
      value={value}
      onChangeText={setValue}
      placeholder="Message claude"
      onSend={() => setValue("")}
      onStop={stoppable && value === "" ? noop : undefined}
      stopLabel="Stop"
      ready={ready}
      sending={sending}
      sendingLabel="Uploading image"
      leading={
        <ChatThreadComposerAttach
          testID="gallery-thread-composer-attach"
          label="Attach image or paste screenshot"
          onPress={noop}
        />
      }
      testID="gallery-thread-composer"
    />
  );
}

export function ComposerAttachmentDemo() {
  const [value, setValue] = useState("");
  return (
    <ChatComposer
      value={value}
      onChangeText={setValue}
      placeholder="Reply to claude"
      onSend={noop}
      onStop={noop}
      busy={false}
      ready
      allowEmptySend
      attachment={{
        fileName: "screenshot.png",
        detail: "1.2 MB",
        note: "Attachment exceeds size limit",
        invalid: true,
        onRemove: noop,
      }}
      onPickUpload={{ label: "Add attachment", onPress: noop }}
      sendLabel="Send"
      stopLabel="Stop"
      placement="inline"
      testID="gallery-composer-attachment"
    />
  );
}

export function TerminalComposerDemo() {
  const [value, setValue] = useState("Continue");
  const [way, setWay] = useState<"messageBox" | "directTyping">("messageBox");
  return (
    <ChatComposer
      value={value}
      onChangeText={setValue}
      placeholder="Message"
      onSend={noop}
      onStop={noop}
      busy={false}
      ready
      allowEmptySend
      returnSends
      leadingAction={
        <GlassIconButton name="clipboard-outline" accessibilityLabel="Paste" onPress={noop} />
      }
      inputHidden={way === "directTyping"}
      sendOptions={[
        {
          label: "Insert without Enter",
          detail: "Then type in terminal",
          onPress: () => {
            setValue("");
            setWay("directTyping");
          },
        },
      ]}
      history={{
        label: "History",
        listLabel: "Recent sends to this pane",
        load: () => ["Wait, I'll test Android tonight", "Run pnpm check:affected", "/compact"],
        onChoose: setValue,
      }}
      footer={
        <TerminalKeyBar
          onKeys={noop}
          inputSwitch={{
            way,
            onPress: () =>
              setWay((current) => (current === "messageBox" ? "directTyping" : "messageBox")),
          }}
        />
      }
      sendLabel="Send"
      stopLabel="Stop"
      placement="inline"
      testID="gallery-composer-terminal"
    />
  );
}

export const REQUEST_MODES = [
  { mode: "keys", options: undefined },
  { mode: "options", options: CHAT_REQUEST_OPTIONS },
] as const;

export const GALLERY_BOT_GUARDRAIL = {
  id: "gallery-guardrail",
  botId: "bot-iris",
  taskId: "task-43",
  taskNumber: 43,
  kind: "guardrail",
  status: "pending",
  version: 1,
  createdAt: FIXED_NOW - 60_000,
  updatedAt: FIXED_NOW - 60_000,
  payload: {
    title: "Add index to orders table",
    ruleId: "prod_db",
    ruleLabel: "Production writes need your approval",
    actionCommand: 'psql "$PROD_DATABASE_URL" -f migrations/0312_orders_idx.sql',
    detail: "On cloud-1 · lock under 2 s expected · passed on staging",
  },
} satisfies BotDecisionCardView;

export const GALLERY_BOT_GUARDRAIL_OUTSIDE = {
  ...GALLERY_BOT_GUARDRAIL,
  id: "gallery-guardrail-outside",
  payload: {
    title: "Approve MEMORY.md update",
    ruleId: "tainted_write",
    ruleLabel: "Untrusted content taint guard",
    actionCommand: "Use pnpm, never npm",
  },
} satisfies BotDecisionCardView;

export const GALLERY_BOT_GUARDRAIL_LONG = {
  ...GALLERY_BOT_GUARDRAIL,
  id: "gallery-guardrail-long",
  payload: {
    title: "Approve bot_create_task",
    ruleId: "approval_required",
    ruleLabel: "Needs your approval",
    actionCommand: "Cut here.",
    fullTextRequired: true,
    fields: [
      {
        label: "Command",
        value: `psql "$PROD_DATABASE_URL" <<'SQL'\n${Array.from(
          { length: 30 },
          (_, index) => `UPDATE orders SET region = 'eu-${index + 1}' WHERE shard = ${index + 1};`,
        ).join("\n")}\nSQL`,
      },
      { label: "Task title", value: "Fill in the region of old orders" },
    ],
  },
} satisfies BotDecisionCardView;

export const GALLERY_BOT_DELIVERY = {
  id: "gallery-delivery",
  botId: "bot-iris",
  taskId: "task-41",
  taskNumber: 41,
  kind: "delivery",
  status: "pending",
  version: 1,
  createdAt: FIXED_NOW - 360_000,
  updatedAt: FIXED_NOW - 60_000,
  payload: {
    title: "Safari payment button unresponsive",
    proofId: "proof-41",
    summary: ["Fixed pointer handler on iOS Safari checkout button."],
    criteria: [{ id: "c1", text: "Checkout button responds on iOS Safari", status: "verified" }],
    checks: ["CI passed"],
    previewState: "ready",
    previewTitle: "Live preview · pay page",
    files: [{ path: "src/pay/pay-button.tsx", add: 38, del: 12 }],
    additions: 38,
    deletions: 12,
    totalFiles: 1,
  },
} satisfies BotDecisionCardView;
