// The tools of a server that was added by URL, before a Bot may use them (board IOSConnectors `review`).
import { formatApprovalCut, reviewFields } from "@sigo/bots/contract";
import type { McpFrozenManifest } from "@sigo/connectors/contract";
import {
  reviewAll,
  reviewChange,
  textsOf,
  useToolReading,
  type ReviewedTool,
  type ToolField,
  type ToolReading,
} from "@sigo/connectors/headless";
import { Text, View } from "react-native";

import { Button } from "../../ui/index.ts";
import {
  Group,
  Help,
  PageActions,
  ROW_LINE,
  RowButton,
  SheetPage,
  type ConnectorsPlace,
} from "./sheet-parts.tsx";

export interface ReviewPageProps {
  readonly place: ConnectorsPlace;
  readonly serverName: string;
  /** Nobody has allowed any tool of this server yet. */
  readonly first: boolean;
  /** Undefined while the server is asked what it has now. */
  readonly manifest: McpFrozenManifest | undefined;
  readonly pending?: boolean | undefined;
  readonly problem?: string | undefined;
  /** `Turn off` was not kept. */
  readonly notTurnedOff?: string | undefined;
  readonly turningOff?: boolean | undefined;
  readonly onAllow: () => void;
  readonly onAskAgain: () => void;
  readonly onTurnOff: () => void;
  readonly onBack: () => void;
  readonly onClose: () => void;
}

const isCut = (texts: readonly ToolField[]) => reviewFields(texts, false).state === "closed";

type Entry = readonly [kind: string | undefined, tool: ReviewedTool];

function entriesOf(manifest: McpFrozenManifest, first: boolean): readonly Entry[] {
  if (first) return reviewAll(manifest).map((tool) => [undefined, tool]);
  const { changed, added, removed } = reviewChange(manifest);
  return [
    ...changed.map((tool): Entry => ["Changed", tool]),
    ...added.map((tool): Entry => ["New", tool]),
    ...removed.map((tool): Entry => ["Removed", tool]),
  ];
}

export function ReviewPage({
  place: { botName },
  serverName,
  first,
  manifest,
  pending = false,
  problem,
  notTurnedOff,
  turningOff = false,
  onAllow,
  onAskAgain,
  onTurnOff,
  onBack,
  onClose,
}: ReviewPageProps) {
  const entries = manifest ? entriesOf(manifest, first) : [];
  const reading = useToolReading(
    entries.map(([, tool]) => tool),
    isCut,
  );
  const allow = first
    ? `Allow ${entries.length} ${entries.length === 1 ? "tool" : "tools"}`
    : "Allow the change";
  return (
    <SheetPage
      title={first ? `Let ${botName} use ${serverName}?` : `${serverName} changed its tools`}
      lead={
        first
          ? "These are its tools, in the server’s own words."
          : `${botName} can’t use it until you allow the change. The words are the server’s own.`
      }
      onBack={onBack}
      onClose={onClose}
    >
      {problem !== undefined && <Help trouble={problem} />}
      {!manifest && problem === undefined && <Help>{`Asking ${serverName} what it has now…`}</Help>}
      {entries.length > 0 && (
        <Group>
          {entries.map(([kind, tool], index) => (
            <Tool
              key={tool.name}
              kind={kind}
              tool={tool}
              reading={reading}
              last={index === entries.length - 1}
            />
          ))}
        </Group>
      )}
      {notTurnedOff !== undefined && <Help trouble={notTurnedOff} />}
      {reading.cut && <Help>Show the full text to allow this.</Help>}
      <PageActions>
        {manifest || problem === undefined ? (
          <Button
            full
            variant="primary"
            testID="connector-allow"
            disabled={!manifest || reading.cut || turningOff}
            loading={pending}
            onPress={onAllow}
          >
            {manifest ? allow : "Allow"}
          </Button>
        ) : (
          <Button full variant="primary" testID="connector-ask-again" onPress={onAskAgain}>
            Try again
          </Button>
        )}
        <Button
          full
          variant="secondary"
          testID="connector-turn-off"
          loading={turningOff}
          onPress={onTurnOff}
        >
          Turn off
        </Button>
      </PageActions>
      <Help centered>{`${botName} asks you each time before it uses these.`}</Help>
    </SheetPage>
  );
}

function Tool({
  kind,
  tool,
  reading,
  last,
}: {
  readonly kind: string | undefined;
  readonly tool: ReviewedTool;
  readonly reading: ToolReading;
  readonly last: boolean;
}) {
  const { fields, state } = reviewFields(textsOf(tool), reading.opened.has(tool.name));
  return (
    <View
      testID={`connector-tool-${tool.name}`}
      className={`gap-1 px-[18px] py-3.5 ${last ? "" : ROW_LINE}`}
    >
      <View className="flex-row items-baseline gap-2.5">
        <Text className="min-w-0 flex-1 text-body text-fg font-mono-medium">{tool.name}</Text>
        {kind !== undefined && <Text className="text-body text-fg-muted">{kind}</Text>}
      </View>
      {fields.map(({ label, text, hidden }) => (
        <Text
          key={label}
          className={`text-body ${label === "Now" || label === "Takes" || label === "" ? "text-fg" : "text-fg-muted"}`}
        >
          {/* `takes` says what it is by itself. */}
          {label === "" || label === "takes" ? text : `${label}: ${text}`}
          {hidden > 0 && (
            <Text className="font-semibold text-fg">{`\n${formatApprovalCut(hidden)}`}</Text>
          )}
        </Text>
      ))}
      {state === "closed" && (
        <View className="mt-1.5 flex-row">
          <RowButton
            label="Show full text"
            accessibilityLabel={`Show full text of ${tool.name}`}
            onPress={() => reading.open(tool.name)}
          />
        </View>
      )}
    </View>
  );
}
