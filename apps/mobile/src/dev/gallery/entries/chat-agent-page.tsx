// Gallery: what stands over an agent's terminal, and the files it changed (IOSTerminal, IOSChanges).
import type { ComponentProps } from "react";
import { View } from "react-native";

import {
  AfterAnswer,
  AgentMark,
  ChangeBones,
  ChangeCounts,
  ChangeHead,
  ChangeLines,
  ChangeText,
  TerminalBones,
  TerminalChoices,
  TerminalNote,
  useChatAnswer,
  type ChangeLine,
} from "../../../ui/index.ts";
import { QUESTIONS } from "../chat-states.ts";
import { noop } from "../fixtures.ts";
import type { GalleryEntry, GalleryState } from "../gallery-types.ts";

const never = () => new Promise<never>(() => undefined);

const NEXT: ComponentProps<typeof AfterAnswer>["next"] = {
  name: "Audit terminal shortcuts",
  question: "Two shortcuts differ from the keymap. Which one is right?",
  left: 2,
  mark: <AgentMark agent="claude" size={30} />,
  onOpen: noop,
};

const NOTES: Readonly<Record<string, Omit<ComponentProps<typeof TerminalNote>, "testID">>> = {
  otherDevice: {
    title: "MacBook Pro is typing here",
    text: "The terminal has the size of its window.",
    action: { label: "Fit to phone", onPress: noop },
  },
  reconnecting: {
    title: "Connecting to MacBook Pro…",
    text: "You see how it was 1 minute ago.",
    busy: true,
  },
  noConnection: {
    title: "No internet connection",
    text: "Claude Code goes on without this phone. You see how it was 2 minutes ago.",
  },
  offline: {
    title: "MacBook Pro is offline",
    text: "Claude Code goes on when it is back. You see how it was 14 hours ago.",
    action: { label: "Back to Terminals", onPress: noop },
  },
};

const LINES: readonly ChangeLine[] = [
  { key: "a", kind: "same", number: 41, text: "export const shortcuts = {" },
  { key: "b", kind: "remove", number: null, text: '  splitLeft: "cmd+shift+d",' },
  { key: "c", kind: "add", number: 42, text: '  splitLeft: "cmd+alt+left",' },
  { key: "gap", kind: "gap", number: null, text: "" },
  {
    key: "d",
    kind: "add",
    number: 118,
    text: '  reopenClosedTab: { key: "cmd+shift+t", when: "a tab was closed in this window" },',
  },
];

function Choices({ request }: { readonly request: (typeof QUESTIONS)[keyof typeof QUESTIONS] }) {
  return <TerminalChoices answering={useChatAnswer(request, never)} />;
}

const HEAD = {
  name: "keymap.ts",
  folder: "apps/desktop/src",
  added: 38,
  removed: 12,
  onToggle: noop,
};

const terminal = (state: string, render: GalleryState["render"]): GalleryState => ({
  label: `IOSTerminal state=${state}`,
  render: () => <View className="px-[16px]">{render()}</View>,
});

export const agentPageEntries: readonly GalleryEntry[] = [
  {
    component: "TerminalNote",
    states: Object.entries(NOTES).map(([state, note]) =>
      terminal(state, () => <TerminalNote testID="gallery-note" {...note} />),
    ),
  },
  {
    component: "TerminalChoices",
    states: [
      {
        label: "IOSTerminal state=question",
        render: () => <Choices request={QUESTIONS.options} />,
      },
      {
        label: "IOSTerminal state=longOptions",
        render: () => <Choices request={QUESTIONS.longOptions} />,
      },
    ],
  },
  {
    component: "AfterAnswer",
    states: [
      terminal("next", () => <AfterAnswer next={NEXT} onHome={noop} />),
      terminal("home", () => <AfterAnswer next={undefined} onHome={noop} />),
    ],
  },
  {
    component: "TerminalBones",
    states: [{ label: "IOSTerminal state=opening", render: () => <TerminalBones /> }],
  },
  {
    component: "ChangeHead",
    states: [
      { label: "IOSChanges state=ready", render: () => <ChangeHead {...HEAD} open={false} /> },
      {
        label: "IOSChanges file=picture",
        render: () => <ChangeHead {...HEAD} name="menu.png" kind="Picture" open={false} />,
      },
    ],
  },
  {
    component: "ChangeLines",
    states: [
      {
        label: "IOSChanges state=ready",
        render: () => (
          <View>
            <ChangeHead {...HEAD} open />
            <ChangeLines lines={LINES} digits={3} last />
          </View>
        ),
      },
    ],
  },
  {
    component: "ChangeText",
    states: [
      {
        label: "IOSChanges file=tooLong",
        render: () => (
          <View>
            <ChangeHead {...HEAD} open />
            <ChangeText text="This file is too long to show here." />
          </View>
        ),
      },
      {
        label: "IOSChanges file=loading",
        render: () => (
          <View>
            <ChangeHead {...HEAD} open />
            <ChangeText />
          </View>
        ),
      },
    ],
  },
  {
    component: "ChangeCounts",
    states: [
      {
        label: "IOSChanges state=ready",
        render: () => <ChangeCounts added={38} removed={12} large />,
      },
    ],
  },
  {
    component: "ChangeBones",
    states: [{ label: "IOSChanges state=loading", render: () => <ChangeBones /> }],
  },
];
