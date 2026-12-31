// Starting something new (board IOSCompose, decisions 0234 and 0253): one sentence, one bottom row, and an integrated
// agent picker for model and effort (both Default until chosen). Sending opens a terminal with the agent and leads to its chat.
import { createUploadTray } from "@sigo/bots/client";
import { LayoutEditRefused } from "@sigo/layout/client";
import { modelAccessOverviewQueryOptions } from "@sigo/model-access/headless";
import { useStore } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useState, type Dispatch, type SetStateAction } from "react";
import { Text, useWindowDimensions, View } from "react-native";

import { layoutEditErrorMessage } from "../account/layout-edit.ts";
import type { Computer } from "../account/use-computers.ts";
import { chatClientFor } from "../chat-client.ts";
import {
  formatRecordingElapsed,
  mergeDictatedDraft,
  useVoiceDictation,
} from "../dictation/voice-dictation.ts";
import { Wave } from "../dictation/wave.tsx";
import { relayConnectionFor } from "../environment/relay.ts";
import { computerSpacesStore } from "../inbox/computer-spaces-store.ts";
import { accountSpaces } from "../inbox/space-list.ts";
import { useMessagePictures } from "../message-pictures.tsx";
import type { PickedPicture } from "../picture-sources.ts";
import { composeChoiceStore } from "../storage/preferences-storage.ts";
import { TERMINAL_PICTURE_LIMITS } from "../terminal-chat-pictures.ts";
import { terminalDrafts } from "../terminal-drafts.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import { AgentMark, Button, sayNotSent, Sheet, type SheetController } from "../ui/index.ts";
import { AgentMenu, COMPOSE_AGENTS, PlaceMenu } from "./compose-menu.tsx";
import {
  codingPlanOfAgent,
  composeChipLabel,
  composeModelOptions,
  reconcileComposeEffort,
} from "./compose-models.ts";
import { Chip, ChipText, Frame, Picture, Problem, Send, Tool, Words } from "./compose-parts.tsx";
import { composePlaces, defaultPlace, type ComposePlace } from "./compose-places.ts";
import { sendFirstMessage } from "./send-first-message.ts";
import { startTerminal, type ComposeAgent } from "./start-terminal.ts";

export interface ComposeProps {
  readonly service: URL;
  readonly places: readonly ComposePlace[];
  /** The key of the Space that the list shows. */
  readonly shown: string | undefined;
  /** What is written stays when the sheet is closed. */
  readonly text: string;
  readonly onText: Dispatch<SetStateAction<string>>;
  /** The phone itself has no connection. */
  readonly offline: boolean;
  /** What was started, to go to it. */
  readonly onStarted: (reference: TerminalReference, title: string, place: TerminalPlace) => void;
}

export function ComposeSheet({
  controller,
  computers,
  ...props
}: Omit<ComposeProps, "places"> & {
  readonly controller: SheetController<void>;
  readonly computers: readonly Computer[];
}) {
  const reads = useStore(computerSpacesStore, (state) => state);
  const { spaces } = accountSpaces(
    computers.map(({ id }) => id),
    reads,
  );
  return (
    <Sheet controller={controller} testID="compose-sheet">
      <ComposeBody
        {...props}
        places={composePlaces(computers, spaces, reads)}
        onStarted={(...started) => {
          controller.confirm();
          props.onStarted(...started);
        }}
      />
    </Sheet>
  );
}

export function ComposeBody({
  service,
  places,
  shown,
  text,
  onText,
  offline,
  onStarted,
}: ComposeProps) {
  const queryClient = useQueryClient();
  const last = useStore(composeChoiceStore, (state) => state);
  // Words that are there already (a search, a draft) need somebody to read them.
  const initialAgent: ComposeAgent =
    text.trim() !== "" && last.agent === "shell" ? "claude" : last.agent;
  const [agent, setAgent] = useState<ComposeAgent>(initialAgent);
  const [model, setModel] = useState<string | undefined>(
    initialAgent === last.agent ? (last.model ?? undefined) : undefined,
  );
  const [effort, setEffort] = useState<string | undefined>(
    initialAgent === last.agent ? (last.effort ?? undefined) : undefined,
  );
  const [chosen, setChosen] = useState<string>();
  const place = places.find(({ key }) => key === chosen) ?? defaultPlace(places, shown, last.place);
  const [menu, setMenu] = useState<"agents" | "places">();
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState<string>();
  // From the first accessibility size of iOS on, the two choices need a line of their own.
  const large = useWindowDimensions().fontScale > 1.5;
  const voice = useVoiceDictation({
    onTranscript: (words) => onText(mergeDictatedDraft(text, words)),
  });
  const pictures = usePictures(setFailed);
  const recording = voice.phase === "recording";
  const bare = agent === "shell";
  const { name = "", short = "" } = COMPOSE_AGENTS.find((item) => item.agent === agent) ?? {};
  const away = !offline && place !== undefined && !place.online;
  const other = away ? places.find(({ online }) => online) : undefined;
  const ready = !starting && !offline && place?.online === true && (bare || text.trim() !== "");

  const modelsConnection =
    !offline && place?.online ? relayConnectionFor(service, place.environmentId) : undefined;
  const [modelsQuery] = useQueries({
    queries: [modelsConnection].flatMap((connection) =>
      connection ? [modelAccessOverviewQueryOptions(connection.id, connection.rpc, undefined)] : [],
    ),
  });
  const modelOptions = composeModelOptions(agent, modelsQuery?.data, model);
  const chosenModel =
    model !== undefined ? modelOptions.models.find((item) => item.value === model) : undefined;
  const chosenEffort =
    effort !== undefined ? modelOptions.efforts.find((item) => item.value === effort) : undefined;
  const chipLabel = composeChipLabel({
    bare,
    away,
    short,
    modelName: chosenModel?.name,
  });

  function chooseAgent(next: ComposeAgent) {
    if (next !== agent) {
      setAgent(next);
      setModel(undefined);
      setEffort(undefined);
    }
    if (next === "shell" || away || offline || codingPlanOfAgent(next) === undefined) {
      setMenu(undefined);
    }
  }

  function choosePlace(key: string) {
    const nextPlace = places.find((item) => item.key === key);
    if (nextPlace?.environmentId !== place?.environmentId) {
      setModel(undefined);
      setEffort(undefined);
    }
    setChosen(key);
    setMenu(undefined);
  }

  function chooseModel(nextModel: string | undefined) {
    setModel(nextModel);
    const nextOptions = composeModelOptions(agent, modelsQuery?.data, nextModel);
    setEffort((current) => reconcileComposeEffort(current, nextOptions.efforts));
  }

  async function start() {
    if (!place || !ready) return;
    setStarting(true);
    setFailed(undefined);
    const connection = relayConnectionFor(service, place.environmentId);
    let reference: TerminalReference;
    try {
      reference = await startTerminal(connection, queryClient, place, agent);
    } catch (error: unknown) {
      setStarting(false);
      setFailed(startFailure(error, place.computer));
      return;
    }
    composeChoiceStore.setState({
      agent,
      place: place.spaceId ? place.key : null,
      model: chosenModel?.value ?? null,
      effort: chosenEffort?.value ?? null,
    });
    const words = text.trim();
    if (!bare) {
      // A reply can arrive after the person has edited the field for the next agent.
      onText((current) =>
        current.startsWith(text) ? current.slice(text.length).trimStart() : current,
      );
      const chat = chatClientFor(connection).terminal(reference);
      void sendFirstMessage({
        chat,
        agentName: name,
        drafts: terminalDrafts,
        target: {
          serviceOrigin: service.origin,
          environmentId: place.environmentId,
          reference,
        },
        text: words,
        pictures: pictures.items,
        ...((chosenModel || chosenEffort) && {
          settings: { model: chosenModel, effort: chosenEffort },
        }),
        signal: connection.access?.signal,
        say: (reason) => sayNotSent(chat, name, reason),
      });
    }
    onStarted(reference, bare ? "Terminal" : name, {
      folder: place.name,
      computer: place.computer,
    });
  }

  if (menu === "agents")
    return (
      <Frame>
        <AgentMenu
          chosen={agent}
          settings={
            bare || away || offline
              ? undefined
              : {
                  loading: modelsQuery?.isPending === true,
                  options: modelOptions,
                  model: chosenModel?.value,
                  effort: chosenEffort?.value,
                  onModel: chooseModel,
                  onEffort: setEffort,
                }
          }
          onChoose={chooseAgent}
          onDone={() => setMenu(undefined)}
        />
      </Frame>
    );
  if (menu === "places")
    return (
      <Frame>
        <PlaceMenu places={places} chosen={place?.key} onChoose={choosePlace} />
      </Frame>
    );
  return (
    <Frame>
      {bare ? (
        <View className="px-[4px] pb-[18px]">
          <Text accessibilityRole="header" className="text-title-lg text-fg">
            An empty terminal
          </Text>
          {place && (
            <Text className="mt-[2px] text-body text-fg-muted">
              {`It opens in ${place.name} on ${place.computer}.`}
            </Text>
          )}
        </View>
      ) : (
        <>
          {pictures.row}
          <Words
            text={text}
            heard={recording ? voice.partial : undefined}
            placeholder={`What should ${short} do?`}
            onText={onText}
          />
        </>
      )}
      <Problem
        text={
          offline
            ? "No connection. What you wrote is kept."
            : away
              ? `${place.computer} is offline.`
              : (failed ?? pictures.problem ?? voice.notice ?? undefined)
        }
        danger={failed !== undefined && !offline && !away}
        button={
          other
            ? { label: `Use ${other.computer}`, onPress: () => choosePlace(other.key) }
            : failed !== undefined && !offline && !away
              ? { label: "Try again", onPress: () => void start() }
              : undefined
        }
      />
      {recording ? (
        <View className="flex-row items-center gap-[10px]">
          <Text className="pl-[4px] text-body tabular-nums text-fg-muted">
            {formatRecordingElapsed(voice.elapsedSeconds)}
          </Text>
          <View className="flex-1 overflow-hidden">
            <Wave tone="bg-fg-subtle" />
          </View>
          <Button variant="primary" onPress={() => void voice.release()} testID="compose-done">
            Done
          </Button>
        </View>
      ) : (
        <View className={`flex-row items-center gap-[6px] ${large ? "flex-wrap" : ""}`}>
          <Chip
            label={`${chosenModel?.name ?? name}, choose who does it`}
            onPress={() => setMenu("agents")}
            shrinks
            testID="compose-agent"
          >
            <AgentMark agent={bare ? null : agent} size={20} />
            {chipLabel !== "" && <ChipText>{chipLabel}</ChipText>}
          </Chip>
          <Chip
            label={place ? `${place.name}, choose where` : "Choose where"}
            onPress={() => setMenu("places")}
            shrinks
            testID="compose-place"
          >
            <ChipText>{place?.name ?? "Where"}</ChipText>
          </Chip>
          <View className="ml-auto flex-row items-center gap-[6px]">
            {!bare && (
              <>
                <Tool label="Add picture" icon="image-outline" onPress={pictures.add} />
                {voice.available && (
                  <Tool label="Dictate" icon="mic-outline" onPress={() => void voice.pressIn()} />
                )}
              </>
            )}
            <Send
              label={bare ? "Open terminal" : starting ? "Starting" : "Start"}
              ready={ready}
              busy={starting}
              onPress={() => void start()}
            />
          </View>
        </View>
      )}
      {pictures.sheet}
    </Frame>
  );
}

function startFailure(error: unknown, computer: string): string {
  const said = layoutEditErrorMessage(error, "terminal");
  if (!said.startsWith("Could not make")) return said;
  return error instanceof LayoutEditRefused
    ? `Not started. ${computer} refused it.`
    : `Not sent. ${computer} did not reply.`;
}

/** The pictures that wait for the new terminal: they can be saved on the computer only once it is there. */
function usePictures(onProblem: (problem: string | undefined) => void) {
  const [tray] = useState(() => createUploadTray<PickedPicture>());
  const { items, add, remove, sheet, problem } = useMessagePictures({
    tray,
    form: "jpeg",
    limits: TERMINAL_PICTURE_LIMITS,
  });
  const row = items.length > 0 && (
    <View className="flex-row gap-[14px] px-[4px] pb-[12px] pt-[4px]">
      {items.map(({ id, picked }) => (
        <Picture key={id} uri={picked.uri} onRemove={() => remove(id)} />
      ))}
    </View>
  );
  return {
    items: items.map(({ picked }) => picked),
    problem: problem || undefined,
    add: () => {
      onProblem(undefined);
      add();
    },
    sheet,
    row,
  };
}
