import { type Accessor, Text, View } from "nsh";

import { type ChatFileChange, type ChatLine, LINE } from "./chat-state.ts";

// Files and lines that a conversation and a request card both show.

/** Opens a file of the terminal's computer, or what changed in it. */
export type OpenChatFile = (file: {
  readonly path: string;
  readonly diff?: readonly ChatLine[];
  /** Its path in the agent's folder: what changed there is read from the Space. */
  readonly changed?: string;
}) => void;

/** `+18 −4`, right after what it counts. */
export function DiffCounts(props: { readonly added: number; readonly removed: number }) {
  return (
    <View class="shrink-0 flex-row gap-1">
      <Text class="tabular-nums text-fg-diff-added">{`+${props.added}`}</Text>
      <Text class="tabular-nums text-fg-diff-removed">{`−${props.removed}`}</Text>
    </View>
  );
}

const FILE_ROW = "min-h-[30px] flex-row items-center gap-2 px-2.5 text-(--text-body)";

/** A changed file: its name, its folder and what changed. It opens to its changes. */
export function ChangedFile(props: {
  readonly file: Accessor<ChatFileChange>;
  readonly onOpenFile: OpenChatFile;
}) {
  const name = () => props.file().path.split("/").at(-1) ?? "";
  const folder = () => props.file().path.split("/").slice(0, -1).join("/");
  return (
    <View
      role="button"
      accessibilityLabel={`Open changes of ${props.file().path}`}
      class={`${FILE_ROW} rounded-(--radius-row) hover:bg-fill-hover focus-visible:outline-2 focus-visible:outline-line-focus cursor-default`}
      onPress={() => {
        const { file, path, lines } = props.file();
        if (file === "") return;
        props.onOpenFile({
          path: file,
          ...(lines.length > 0 ? { diff: lines } : { changed: path }),
        });
      }}
    >
      <Text class="shrink-0 text-fg">{name()}</Text>
      <Text class="min-w-0 shrink truncate text-fg-subtle">{folder()}</Text>
      <DiffCounts added={props.file().added} removed={props.file().removed} />
    </View>
  );
}

const LOOKS: Readonly<
  Record<number, { readonly row: string; readonly text: string; readonly sign: string }>
> = {
  [LINE.added]: { row: "bg-fill-diff-added", text: "text-fg", sign: "+" },
  [LINE.removed]: { row: "bg-fill-diff-removed", text: "text-fg", sign: "−" },
  [LINE.head]: { row: "", text: "text-fg-muted", sign: "" },
  [LINE.quiet]: { row: "", text: "text-fg-subtle", sign: "" },
};
const PLAIN_LOOK = { row: "", text: "text-fg", sign: "" };
const MONO = "font-mono text-(--text-body-sm) leading-[19px]";

/** Lines in monospace on a faint ground. They wrap, so nothing is cut off at the side. */
export function ChatLines(props: {
  readonly lines: Accessor<readonly ChatLine[]>;
  readonly label: string;
}) {
  const signs = () =>
    props.lines().some(({ kind }) => kind === LINE.added || kind === LINE.removed);
  return (
    <View
      accessibilityLabel={props.label}
      class="overflow-hidden rounded-(--radius-row) corner-squircle bg-fill-faint py-2.5"
    >
      {/* The lines of one text have no identity but their place. */}
      <Each of={props.lines()} key="index">
        {(line) => {
          const look = () => LOOKS[line().kind] ?? PLAIN_LOOK;
          return (
            <View class={`min-h-[19px] flex-row px-3.5 ${look().row}`}>
              {() =>
                line().number > 0 ? (
                  <Text class={`w-[34px] shrink-0 text-fg-muted select-none ${MONO}`}>
                    {String(line().number)}
                  </Text>
                ) : null
              }
              {() =>
                signs() && line().kind !== LINE.head ? (
                  <Text
                    class={`w-[16px] shrink-0 select-none ${line().kind === LINE.added ? "text-fg-diff-added" : "text-fg-diff-removed"} ${MONO}`}
                  >
                    {look().sign}
                  </Text>
                ) : null
              }
              <Text class={`min-w-0 flex-1 ${look().text} ${MONO}`}>{line().text}</Text>
            </View>
          );
        }}
      </Each>
    </View>
  );
}
