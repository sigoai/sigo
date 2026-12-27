import {
  computerLabel,
  leftoverWords,
  offlineNotice,
  type LeftoverAnswer,
  type LeftoverChangesView,
} from "@sigo/bots/contract";
import { useState } from "react";
import { Text, View } from "react-native";

import {
  CardActions,
  CardBlock,
  CardButton,
  CardHeader,
  CardMissing,
  CardProblem,
  CardSurface,
  CardText,
  CardWaysOut,
  LineCounts,
  type DecisionCardPlace,
} from "./cardParts.tsx";

/** More files than this are counted, not listed: the card stays shorter than the screen. */
const LISTED = 8;

/** After Accept, when the Worktree holds more than what was accepted. Nothing is deleted without an answer. */
export function LeftoverChangesCard({
  leftover,
  place,
  onAnswer,
}: {
  readonly leftover: LeftoverChangesView;
  readonly place: DecisionCardPlace;
  readonly onAnswer: (answer: LeftoverAnswer) => void;
}) {
  const [asking, setAsking] = useState(false);
  const { canDiscard, directory, files, missing, revision, state } = leftover;
  const words = leftoverWords(leftover);
  const delivery = state.state === "open" ? state.delivery : undefined;
  const ready = delivery !== undefined && delivery.state !== "sending";
  return (
    <CardSurface label={`Changes after r${revision}`} testID="leftover-changes-card">
      {place.kind === "home" && (
        <View className="mb-3">
          <CardHeader place={place} what={computerLabel(place.computer)} waiting="" />
        </View>
      )}
      <Text accessibilityRole="header" className="mb-1 text-title font-semibold text-fg">
        {asking ? words.discardTitle : words.title}
      </Text>
      <CardText>{asking ? words.discardText : words.text}</CardText>
      {!canDiscard && <Text className="mt-2 font-mono text-label text-fg-muted">{directory}</Text>}
      <View className="mt-3 gap-1.5">
        {files.slice(0, LISTED).map(({ path, lines }) => (
          <View key={path} className="flex-row gap-3">
            <Text className="min-w-0 flex-1 text-body text-fg">{path}</Text>
            {lines ? (
              <LineCounts added={lines.added} removed={lines.removed} />
            ) : (
              <Text className="text-body text-fg-muted">Not text</Text>
            )}
          </View>
        ))}
        {files.length > LISTED && (
          <Text className="text-body text-fg-muted">{`and ${files.length - LISTED} more`}</Text>
        )}
      </View>
      {missing.length > 0 && <CardMissing lines={missing} />}
      {state.state === "offline" && <CardBlock {...offlineNotice(state, "decide")} />}
      {delivery?.state === "not_sent" && (
        <CardProblem>{`Not sent. ${delivery.reason}`}</CardProblem>
      )}
      {asking ? (
        <CardActions>
          <CardButton
            tone="destructive"
            disabled={!ready}
            onPress={() => onAnswer({ kind: "discard" })}
          >
            Discard changes
          </CardButton>
          <CardButton tone="ghost" onPress={() => setAsking(false)}>
            Cancel
          </CardButton>
        </CardActions>
      ) : (
        <CardActions>
          <CardButton
            tone="primary"
            disabled={!ready}
            onPress={() => onAnswer({ kind: "follow_up" })}
          >
            Open follow-up Task
          </CardButton>
          {canDiscard && (
            <CardButton tone="secondary" disabled={!ready} onPress={() => setAsking(true)}>
              {"Discard changes\u2026"}
            </CardButton>
          )}
        </CardActions>
      )}
      {!asking && place.kind === "home" && (
        <CardWaysOut place={place} offline={state.state === "offline"} />
      )}
    </CardSurface>
  );
}
