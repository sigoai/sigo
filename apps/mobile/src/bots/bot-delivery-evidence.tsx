// What Sigo captured of a result and what the Bot found in it, all as plain text.
import {
  basisText,
  changesText,
  changeText,
  fileText,
  findingText,
  missingChanges,
  type ChangedFile,
  type DeliveryChange,
  type DeliveryEvidence,
} from "@sigo/bots/contract";
import { useQuery, type UseQueryOptions } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";

import { Button } from "../ui/index.ts";

export function BotDeliveryEvidence({
  botName,
  evidence: { changes, checks },
  change,
}: {
  readonly botName: string;
  readonly evidence: DeliveryEvidence;
  readonly change: (path: string) => UseQueryOptions<DeliveryChange>;
}) {
  return (
    <>
      {checks.length > 0 && (
        <View className="gap-1">
          <Text className="text-label text-fg-subtle">{`What ${botName} checked`}</Text>
          {checks.map((check, index) => {
            const lines = [`${findingText(check)}: ${check.item}`, check.note, basisText(check)];
            return (
              // oxlint-disable-next-line react/no-array-index-key -- a checklist can repeat an item, and its order is fixed
              <Text key={index} selectable className="text-body text-fg">
                {lines.filter(Boolean).join("\n")}
              </Text>
            );
          })}
        </View>
      )}
      <View className="gap-1">
        <Text className="text-label text-fg-subtle">{changesText(changes)}</Text>
        {changes.kind === "captured" && (
          <>
            {changes.files.map((file) => (
              <FileRow key={file.path} file={file} change={change(file.path)} />
            ))}
            {missingChanges(changes).map((line) => (
              <Text key={line} className="text-label text-fg-muted">
                {line}
              </Text>
            ))}
          </>
        )}
      </View>
    </>
  );
}

/** One changed file. Its lines are read when it is opened. */
function FileRow({
  file,
  change,
}: {
  readonly file: ChangedFile;
  readonly change: UseQueryOptions<DeliveryChange>;
}) {
  const [open, setOpen] = useState(false);
  const { data, isError, refetch } = useQuery({ ...change, enabled: open });
  return (
    <View className="gap-1">
      <Text
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        testID={`bot-changed-file-${file.path}`}
        className="text-body text-fg"
        onPress={() => setOpen(!open)}
      >
        {fileText(file)}
      </Text>
      {open && isError && (
        <Button size="small" variant="secondary" onPress={() => void refetch()}>
          Could not read this change. Try again
        </Button>
      )}
      {open && !isError && (
        <Text selectable className="font-mono text-label text-fg">
          {data ? changeText(data) : "Reading..."}
        </Text>
      )}
    </View>
  );
}
