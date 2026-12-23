import {
  type Accessor,
  computed,
  effect,
  type InputRef,
  type Signal,
  signal,
  Text,
  View,
} from "nsh";
import { Input } from "nsh/base";
import type { SidebarSpacesSliceVm } from "sigo-native";

import { type SpaceRef, spaceRefKey } from "../shell/space-ref.ts";
import { computerIcon } from "../sidebar/sidebar-row.ts";
import {
  menuLabel,
  AgentMark,
  Icon,
  IconButton,
  popupMenu,
  QuietButton,
  Tooltip,
  type DesktopMenuEntry,
} from "../ui/index.ts";
import type { AgentPreset } from "./agent-presets.ts";
import type { HomeTarget } from "./home-targets.ts";

export interface HomeMessageFieldProps {
  readonly text: Accessor<string>;
  readonly onText: (text: string) => void;
  /** Asks for the keyboard. The field takes it and answers with `false`. */
  readonly toField: Signal<boolean>;
  readonly spaces: Accessor<SidebarSpacesSliceVm | undefined>;
  readonly target: Accessor<HomeTarget | null>;
  readonly onTarget: (space: SpaceRef) => void;
  readonly agents: Accessor<readonly AgentPreset[]>;
  readonly agent: Accessor<AgentPreset | undefined>;
  readonly onAgent: (agent: AgentPreset) => void;
  readonly starting: Accessor<boolean>;
  readonly onStart: () => void;
  readonly choosePaths: () => Promise<readonly string[]>;
  readonly onFocusChange: (focused: boolean) => void;
  readonly skipNativePopup?: boolean;
}

const SUGGESTIONS = ["Fix the failing check", "Explain this repo to me"] as const;

/** A path as one word of the message, as a person would type it in a shell. */
function pathWord(path: string): string {
  return /[\s'"\\]/.test(path) ? JSON.stringify(path) : path;
}

function filePath(uri: string): string {
  return decodeURIComponent(uri.replace(/^file:\/\/(localhost)?/, ""));
}

/**
 * Hand something off: the text, where it runs, and who does it (`DeskHome`, decision 0169).
 * Without text it just starts the agent. The suggestions fill the field and never send.
 */
export function HomeMessageField(props: HomeMessageFieldProps) {
  const focused = signal(false);
  const input = signal<InputRef | undefined>(undefined);
  effect(() => {
    const view = input();
    if (!view || !props.toField()) return;
    view.focus();
    props.toField.set(false);
  });
  const hasText = computed(() => props.text().trim() !== "");
  const canStart = computed(
    () => props.agent() !== undefined && props.target() !== null && !props.starting(),
  );
  /** Files are named by their path, which only this computer knows. */
  const takesFiles = computed(() => props.target()?.computer.isSelf ?? false);

  const addPaths = (paths: readonly string[]) => {
    if (paths.length === 0) return;
    const text = props.text();
    const gap = text === "" || /\s$/.test(text) ? "" : " ";
    props.onText(`${text}${gap}${paths.map(pathWord).join(" ")} `);
  };
  const setFocused = (next: boolean) => {
    focused.set(next);
    props.onFocusChange(next);
  };

  const showTargets = () => {
    const aim = props.target();
    const current = aim ? spaceRefKey(aim.space) : "";
    const items: DesktopMenuEntry[] = [];
    for (const computer of props.spaces()?.computers ?? []) {
      const reason = computer.online ? null : "Offline";
      if (items.length > 0) items.push({ type: "separator" });
      items.push({
        id: `computer:${computer.environmentId}`,
        label: menuLabel(computer.name, reason),
        icon: computerIcon(computer),
        disabled: true,
      });
      for (const space of computer.spaces) {
        const key = spaceRefKey(space);
        const spaceReason = reason ?? (space.online ? null : "Offline");
        items.push({
          id: `space:${key}`,
          label: menuLabel(space.displayName, spaceReason),
          checked: key === current,
          disabled: spaceReason !== null,
          onSelect: () => props.onTarget(space),
        });
      }
    }
    void popupMenu(items, {
      menuId: "home-target",
      ...(props.skipNativePopup && { skipNativePopup: true }),
    });
  };

  return (
    <View class="w-full max-w-[680px] shrink-0 flex-col">
      <View
        testID="home-message"
        class={`mt-3 flex-col gap-2 px-2.5 pt-3.5 pb-2.5 rounded-(--radius-panel) corner-squircle bg-surface-popover border-[0.5px] shadow-md ${focused() ? "border-line-well-focus" : "border-line-hair"}`}
        onFileDrop={(event) => {
          if (takesFiles()) addPaths(event.uris.map(filePath));
        }}
      >
        <Input
          ref={(view: InputRef) => input.set(view)}
          testID="home-message-input"
          accessibilityLabel="What to work on"
          placeholder="Hand something off, or paste a link"
          value={props.text()}
          multiline
          submitBehavior="submit"
          onChange={({ value }) => props.onText(value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onSubmit={() => {
            if (hasText() && canStart()) props.onStart();
          }}
          onPaste={(event) => {
            if (takesFiles()) addPaths(event.uris.map(filePath));
          }}
          class="min-h-[48px] max-h-[192px] px-2 text-(--text-body-xl) leading-[24px] text-fg bg-transparent"
        />
        <View class="flex-row items-center gap-1">
          {() =>
            takesFiles() ? (
              <IconButton
                testID="home-add-file"
                icon="plus"
                iconSize="md"
                class="w-[30px] h-[30px] rounded-(--radius-capsule)"
                accessibilityLabel="Add image or file"
                tooltip={<Tooltip>Add image or file</Tooltip>}
                onPress={() => void props.choosePaths().then(addPaths, () => undefined)}
              />
            ) : null
          }
          {() => {
            const target = props.target();
            if (!target) return null;
            const { computer, space } = target;
            return (
              <View
                testID="home-target"
                role="button"
                accessibilityLabel={`Runs in ${space.displayName} on ${computer.name}`}
                class="h-[30px] min-w-0 mr-1.5 px-[11px] flex-row items-center gap-2 rounded-(--radius-capsule) bg-fill-regular hover:bg-fill-strong cursor-default focus-visible:outline-2 focus-visible:outline-line-focus"
                onPress={showTargets}
              >
                <Icon name={computerIcon(computer)} size="sm" tone="muted" />
                <Text class="shrink-0 max-w-[160px] text-(--text-body) font-medium text-fg truncate select-none">
                  {space.displayName}
                </Text>
                <Text class="text-(--text-body) text-fg-subtle truncate select-none">
                  {computer.name}
                </Text>
              </View>
            );
          }}
          <View role="group" accessibilityLabel="Agents" class="shrink-0 flex-row gap-0.5">
            <Each of={props.agents()} key={(agent) => agent.preset}>
              {(agent) => {
                const on = () => props.agent()?.preset === agent().preset;
                return (
                  <View
                    testID={`home-agent-${agent().preset}`}
                    role="button"
                    accessibilityLabel={agent().label}
                    accessibilityState={{ pressed: on() }}
                    tooltip={<Tooltip>{agent().label}</Tooltip>}
                    class={`w-[30px] h-[30px] items-center justify-center rounded-(--radius-row) corner-squircle cursor-default focus-visible:outline-2 focus-visible:outline-line-focus ${on() ? "bg-fill-selected" : "hover:bg-fill-hover"}`}
                    onPress={() => props.onAgent(agent())}
                  >
                    <View style={on() ? {} : { opacity: 0.5, filter: "grayscale(1)" }}>
                      <AgentMark
                        agent={agent().availabilityKey}
                        fallback="agent"
                        class="w-[18px] h-[18px]"
                      />
                    </View>
                  </View>
                );
              }}
            </Each>
          </View>
          <Text class="flex-1 ml-1.5 text-(--text-body) text-fg-subtle truncate select-none">
            {() =>
              props.target() === null
                ? "Create a Space first"
                : (props.agent()?.label ?? "No agent is installed here")
            }
          </Text>
          <IconButton
            testID="home-start"
            icon="arrow-up"
            iconSize="md"
            tone={hasText() ? "on-primary" : "muted"}
            class={`w-[32px] h-[32px] rounded-(--radius-capsule) ${hasText() ? "bg-fill-primary hover:bg-fill-primary hover:opacity-90" : "bg-fill-regular"}`}
            accessibilityLabel="Start"
            tooltip={<Tooltip>{hasText() ? "Start with this message" : "Start"}</Tooltip>}
            disabled={!canStart()}
            onPress={props.onStart}
          />
        </View>
      </View>
      <View class="mt-2.5 flex-row justify-center gap-1">
        {SUGGESTIONS.map((suggestion) => (
          <QuietButton label={suggestion} onPress={() => props.onText(suggestion)} />
        ))}
      </View>
    </View>
  );
}
