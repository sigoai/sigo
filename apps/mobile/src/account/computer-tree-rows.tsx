// The rows of the iPad sidebar (rules T5 and T12): a Space is one line of 52pt that opens in place, and an agent is two
// lines of 66pt. Separators start at the text, and the card clips the last one.
import type { ComputerSpace } from "@sigo/layout/client";
import { useStore } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, useReducedMotion } from "react-native-reanimated";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import { Icon, motionDurations, motionEasings, StateMark } from "../ui/index.ts";
import { AgentRow, MARK_WORDS } from "./agent-row.tsx";
import { foldedMark, type TreeAgent, type TreeSpace } from "./computer-tree.ts";
import { setSpaceOpen, spaceFolds } from "./space-folds.ts";

export type OpenSpace = (space: {
  coreId: string;
  spaceId: string;
  spaceName: string;
  branch?: string | undefined;
}) => void;
export type OpenTerminal = (
  reference: TerminalReference,
  title: string,
  place?: TerminalPlace,
) => void;

/** A worktree is indented under its Space, as on the desktop (decision 0179). */
const INDENT = 24;

/** The arrow opens the row here; without anything inside, an icon says what the row is. */
function Lead({
  name,
  icon,
  open,
  onToggle,
}: {
  readonly name: string;
  readonly icon: "folder-open-outline" | "git-branch-outline";
  /** Undefined when there is nothing inside. */
  readonly open: boolean | undefined;
  readonly onToggle: () => void;
}) {
  const colors = useThemeColors();
  const still = useReducedMotion();
  if (open === undefined)
    return (
      <View style={styles.lead}>
        <Icon accessible={false} name={icon} size={19} color={colors.fgSubtle} />
      </View>
    );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${open ? "Fold" : "Show agents in"} ${name}`}
      accessibilityState={{ expanded: open }}
      onPress={onToggle}
      className="active:opacity-60"
      style={styles.lead}
    >
      <Animated.View
        style={{
          transform: [{ rotate: open ? "90deg" : "0deg" }],
          transitionProperty: "transform",
          transitionDuration: still ? 0 : motionDurations.indicator,
          transitionTimingFunction: motionEasings.toggle,
        }}
      >
        <Icon accessible={false} name="chevron-forward" size={16} color={colors.fgSubtle} />
      </Animated.View>
    </Pressable>
  );
}

function FoldRow({
  foldKey,
  name,
  icon,
  agents,
  initiallyOpen,
  indent = 0,
  off,
  last,
  behind,
  testID,
  onOpen,
  onOpenTerminal,
}: {
  readonly foldKey: string;
  readonly name: string;
  readonly icon: "folder-open-outline" | "git-branch-outline";
  readonly agents: readonly TreeAgent[];
  readonly initiallyOpen: boolean;
  readonly indent?: number;
  readonly off: boolean;
  readonly last: boolean;
  readonly behind?: number | undefined;
  readonly testID: string;
  /** Goes to the Space; without it a tap on the name opens the row here. */
  readonly onOpen?: (() => void) | undefined;
  readonly onOpenTerminal: OpenTerminal;
}) {
  const colors = useThemeColors();
  const still = useReducedMotion();
  const chosen = useStore(spaceFolds, (folds) => folds.get(foldKey));
  const holds = agents.length > 0;
  const open = holds && (chosen ?? initiallyOpen);
  const mark = open ? undefined : foldedMark(agents);
  const toggle = () => setSpaceOpen(foldKey, !open);
  return (
    <>
      <View className="flex-row items-center" style={{ paddingLeft: indent }}>
        <Lead name={name} icon={icon} open={holds ? open : undefined} onToggle={toggle} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={[name, mark && MARK_WORDS[mark]].filter(Boolean).join(", ")}
          testID={testID}
          onPress={onOpen ?? toggle}
          className="active:opacity-60"
          style={[styles.space, !last && !open && separator(colors.lineHair)]}
        >
          <Text
            className={`flex-1 text-title ${open || mark === "needs" ? "font-semibold" : ""} ${off ? "text-fg-muted" : "text-fg"}`}
            numberOfLines={1}
          >
            {name}
          </Text>
          {behind !== undefined && (
            <Text
              className="text-label text-fg-muted"
              style={styles.time}
              accessibilityLabel={`${behind} behind`}
            >
              ↓{behind}
            </Text>
          )}
          {mark && <StateMark state={mark} />}
        </Pressable>
      </View>
      {open && (
        <Animated.View {...(!still && { entering: FadeIn.duration(motionDurations.fade) })}>
          {agents.map((agent, index) => (
            <AgentRow
              key={agent.key}
              agent={agent}
              lead={styles.lead.width + indent}
              off={off}
              // The last agent keeps its line when another row follows it.
              line={!last || index < agents.length - 1}
              testID={`tree-agent-${agent.reference.coreId}-${agent.reference.terminalId}`}
              onPress={() => onOpenTerminal(agent.reference, agent.name, agent.place)}
            />
          ))}
        </Animated.View>
      )}
    </>
  );
}

export function openedSpace(space: ComputerSpace): Parameters<OpenSpace>[0] {
  return {
    coreId: space.coreId,
    spaceId: space.spaceId,
    spaceName: space.name,
    branch: space.repository?.branch,
  };
}

export function SpaceTreeRow({
  item,
  initiallyOpen,
  off,
  last,
  onOpenSpace,
  onOpenTerminal,
}: {
  readonly item: TreeSpace;
  readonly initiallyOpen: boolean;
  readonly off: boolean;
  readonly last: boolean;
  readonly onOpenSpace: OpenSpace;
  readonly onOpenTerminal: OpenTerminal;
}) {
  const { space, worktree } = item;
  return (
    <FoldRow
      foldKey={item.key}
      name={spaceLabel(space)}
      icon={worktree ? "git-branch-outline" : "folder-open-outline"}
      agents={item.agents}
      initiallyOpen={initiallyOpen}
      indent={worktree ? INDENT : 0}
      off={off}
      last={last}
      behind={space.repository?.behind}
      testID={`space-row-${space.coreId}-${space.spaceId}`}
      onOpen={() => onOpenSpace(openedSpace(space))}
      onOpenTerminal={onOpenTerminal}
    />
  );
}

/** Agents and terminals that no Space shows: they stay in reach, folded at the end of the computer. */
export function OutsideTreeRow({
  environmentId,
  agents,
  initiallyOpen,
  off,
  onOpenTerminal,
}: {
  readonly environmentId: string;
  readonly agents: readonly TreeAgent[];
  readonly initiallyOpen: boolean;
  readonly off: boolean;
  readonly onOpenTerminal: OpenTerminal;
}) {
  return (
    <FoldRow
      foldKey={JSON.stringify([environmentId, "outside"])}
      name="Not in a Space"
      icon="folder-open-outline"
      agents={agents}
      initiallyOpen={initiallyOpen}
      off={off}
      last
      testID={`outside-spaces-${environmentId}`}
      onOpenTerminal={onOpenTerminal}
    />
  );
}

/** Two cores of a computer can hold Spaces of one name; the core tells them apart. */
export function spaceLabel({ name, core }: ComputerSpace): string {
  return core ? `${name} · ${core}` : name;
}

const separator = (color: string) => ({
  borderBottomWidth: StyleSheet.hairlineWidth,
  borderBottomColor: color,
});

const styles = StyleSheet.create({
  lead: { width: 48, height: 52, alignItems: "center", justifyContent: "center" },
  space: {
    flex: 1,
    minWidth: 0,
    height: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingRight: 16,
  },
  time: { fontVariant: ["tabular-nums"] },
});
