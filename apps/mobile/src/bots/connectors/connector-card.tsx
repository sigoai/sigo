// A connector that a Bot waits for (board BotDecisionCard, kind reconnect, connect and turnOn). The computer settles the
// card once the connection works, so the only answer from here is `Not now`.
import { connectorCardText, type ConnectorDecisionPayload } from "@sigo/bots/contract";
import { CONNECTOR_CATALOG } from "@sigo/connectors/contract";
import { Pressable, Text, View } from "react-native";

import { Button, ConnectorMark } from "../../ui/index.ts";
import {
  CardEffect,
  CardProblem,
  CardSurface,
  CardText,
  CardTitle,
} from "../../ui/patterns/review-card/cardParts.tsx";
import { HOW_TO_ADD, type ConnectorsPlace } from "./sheet-parts.tsx";

/** How far this phone is with what the card asks for. */
export type ConnectorCardState =
  | {
      readonly kind: "open";
      readonly busy?: boolean;
      readonly problem?: string | undefined;
      /** The page of the service was no way in, and a token is one. */
      readonly withToken?: boolean;
    }
  /** The page of the service is open. */
  | { readonly kind: "signingIn"; readonly starting: boolean }
  /** It worked, and the computer has not settled the card yet. */
  | { readonly kind: "done" };

export interface ConnectorCardProps {
  readonly payload: ConnectorDecisionPayload;
  readonly place: ConnectorsPlace;
  readonly timeLabel: string;
  readonly state: ConnectorCardState;
  /** Nothing can be sent now: the computer is away, or an answer is on its way. */
  readonly disabled?: boolean | undefined;
  readonly testID?: string | undefined;
  readonly onStart: () => void;
  readonly onUseToken: () => void;
  readonly onReopen: () => void;
  readonly onCancel: () => void;
  readonly onNotNow: () => void;
}

/** Undefined for a service without a sign-in on the computer: the phone adds none (rule T16). */
function actionOf({ ask, connectionId }: ConnectorDecisionPayload): string | undefined {
  if (ask === "turn_on") return "Turn on";
  return connectionId === undefined ? undefined : "Reconnect";
}

export function ConnectorCard({
  payload,
  place: { botName, computerName },
  timeLabel,
  state,
  disabled = false,
  testID = "connector-card",
  onStart,
  onUseToken,
  onReopen,
  onCancel,
  onNotNow,
}: ConnectorCardProps) {
  const { service } = payload;
  const action = actionOf(payload);
  const signingIn = state.kind === "signingIn";
  const problem = state.kind === "open" ? state.problem : undefined;
  return (
    <CardSurface label={payload.title} testID={testID}>
      <View className="flex-row items-center gap-2">
        <ConnectorMark mark={markOf(payload.connectorId)} size={16} />
        <Text numberOfLines={1} className="min-w-0 flex-1 text-body text-fg-muted">
          {service}
        </Text>
        <Text className="text-label text-fg-muted">{timeLabel}</Text>
      </View>
      <CardTitle>{payload.title}</CardTitle>
      <CardText>{connectorCardText(payload, botName, computerName)}</CardText>
      {signingIn && <Waits>{`Waiting for ${service}… Finish the sign-in in your browser.`}</Waits>}
      {state.kind === "done" && <Waits>{`Done. ${botName} goes on by itself.`}</Waits>}
      {problem !== undefined && <CardProblem>{problem}</CardProblem>}
      {action === undefined && <CardEffect>{HOW_TO_ADD}</CardEffect>}
      <View className="-mb-2.5 mt-4 gap-1">
        {signingIn ? (
          <Button
            full
            variant="secondary"
            disabled={disabled || state.starting}
            testID={`${testID}-reopen`}
            onPress={onReopen}
          >
            {`Open ${service} again`}
          </Button>
        ) : (
          action !== undefined &&
          state.kind === "open" && (
            <Button
              full
              variant="primary"
              disabled={disabled}
              loading={state.busy}
              testID={`${testID}-${state.withToken ? "use-token" : "start"}`}
              onPress={state.withToken ? onUseToken : onStart}
            >
              {state.withToken ? "Paste a token" : problem === undefined ? action : "Try again"}
            </Button>
          )
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: disabled && !signingIn }}
          disabled={disabled && !signingIn}
          testID={`${testID}-${signingIn ? "cancel" : "not-now"}`}
          onPress={signingIn ? onCancel : onNotNow}
          className="min-h-[44px] justify-center self-start active:opacity-70"
        >
          <Text
            className={`text-callout font-medium ${disabled && !signingIn ? "text-fg-disabled" : "text-fg-muted"}`}
          >
            {signingIn ? "Cancel" : "Not now"}
          </Text>
        </Pressable>
      </View>
    </CardSurface>
  );
}

function Waits({ children }: { readonly children: string }) {
  return (
    <Text accessibilityLiveRegion="polite" className="mt-3 text-body text-fg-muted">
      {children}
    </Text>
  );
}

function markOf(connectorId: string): string | undefined {
  return CONNECTOR_CATALOG.find(({ id }) => id === connectorId)?.mark;
}
