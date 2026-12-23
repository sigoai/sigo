// Message body renderer: accepts only a local RichText AST. No src or remote assets exist in the types, and it never renders
// Image or opens bare URLs directly: links render as pressable Text delegated to the host shell.
import { Text, View } from "react-native";

import type { Entity, RichBlock, RichInline, RichText as RichTextAst } from "./chatTypes.ts";

type Tone = "mine" | "theirs";

/** Length signature for inline nodes: the AST is not reordered, so keys only need stability across renders for the same node. */
function inlinesSignature(inlines: readonly RichInline[]): string {
  return inlines.map((inline) => `${inline.kind}:${inline.text.length}`).join(",");
}

/** Block-level content signature: blocks are not reordered, so signature + occurrence index yields a stable key. */
function inlinesSignatureOfBlock(block: RichBlock): string {
  if (block.kind === "list")
    return block.items
      .map((item) => `${item.marker ?? "•"}:${inlinesSignature(item.inlines)}`)
      .join("|");
  if (block.kind === "table")
    return [block.header, ...block.rows]
      .map((row) => row.map((cell) => inlinesSignature(cell)).join("/"))
      .join("|");
  return inlinesSignature(block.inlines);
}

/** Content-derived stable keys; duplicate signatures are disambiguated with an occurrence index. */
function contentKeys(signatures: readonly string[]): readonly string[] {
  const counts = new Map<string, number>();
  return signatures.map((signature) => {
    const occurrence = counts.get(signature) ?? 0;
    counts.set(signature, occurrence + 1);
    return `${signature}#${occurrence}`;
  });
}

const TEXT: Record<Tone, string> = {
  mine: "leading-[23px] text-fg-on-primary",
  theirs: "leading-[24px] text-fg",
};

function EntityInline({
  inline,
  tone,
  onOpenEntity,
  isEntityOpenable,
}: {
  readonly inline: Extract<RichInline, { kind: "entity" }>;
  readonly tone: Tone;
  readonly onOpenEntity: ((entity: Entity) => void) | undefined;
  readonly isEntityOpenable: ((entity: Entity) => boolean) | undefined;
}) {
  const { entity } = inline;
  if (entity.kind === "mention")
    return (
      <Text
        testID={entity.self === true ? "chat-mention-self" : "chat-mention"}
        // The key-fill chip sets a mention apart from bold prose; it has no contrast on my primary-filled bubble.
        className={`font-semibold ${tone === "theirs" ? "rounded-sm bg-fill-key text-fill-primary" : ""}`}
      >
        {inline.text}
      </Text>
    );
  if (onOpenEntity === undefined || isEntityOpenable?.(entity) === false)
    return <Text testID={`chat-entity-${entity.kind}`}>{inline.text}</Text>;
  return (
    <Text
      testID={`chat-entity-${entity.kind}`}
      accessibilityRole={entity.kind === "link" ? "link" : "button"}
      onPress={() => onOpenEntity(entity)}
      className={`underline ${entity.kind === "link" ? "" : "font-semibold"} ${
        entity.kind !== "link" && tone === "theirs" ? "text-fill-primary" : ""
      }`}
      style={entity.kind === "link" ? { textDecorationLine: "underline" } : undefined}
    >
      {inline.text}
    </Text>
  );
}

function Inlines({
  inlines,
  tone,
  onOpenEntity,
  isEntityOpenable,
}: {
  readonly inlines: readonly RichInline[];
  readonly tone: Tone;
  readonly onOpenEntity: ((entity: Entity) => void) | undefined;
  readonly isEntityOpenable: ((entity: Entity) => boolean) | undefined;
}) {
  const keyed: { readonly inline: RichInline; readonly key: string }[] = [];
  let offset = 0;
  for (const inline of inlines) {
    keyed.push({ inline, key: `${inline.kind}:${offset}` });
    offset += inline.text.length;
  }
  return (
    <>
      {keyed.map(({ inline, key }) => {
        if (inline.kind === "text") return <Text key={key}>{inline.text}</Text>;
        if (inline.kind === "bold")
          return (
            <Text key={key} className="font-semibold">
              {inline.text}
            </Text>
          );
        return (
          <EntityInline
            key={key}
            inline={inline}
            tone={tone}
            onOpenEntity={onOpenEntity}
            isEntityOpenable={isEntityOpenable}
          />
        );
      })}
    </>
  );
}

function Block({
  block,
  tone,
  onOpenEntity,
  isEntityOpenable,
}: {
  readonly block: RichBlock;
  readonly tone: Tone;
  readonly onOpenEntity: ((entity: Entity) => void) | undefined;
  readonly isEntityOpenable: ((entity: Entity) => boolean) | undefined;
}) {
  const inlinesOf = (inlines: readonly RichInline[]) => (
    <Inlines
      inlines={inlines}
      tone={tone}
      onOpenEntity={onOpenEntity}
      isEntityOpenable={isEntityOpenable}
    />
  );
  switch (block.kind) {
    case "paragraph":
      return (
        <Text className={`text-title font-normal ${TEXT[tone]}`}>{inlinesOf(block.inlines)}</Text>
      );
    case "heading":
      return (
        <Text className={`text-title font-semibold ${TEXT[tone]}`}>{inlinesOf(block.inlines)}</Text>
      );
    case "list": {
      const itemKeys = contentKeys(
        block.items.map((item) => `${item.marker ?? "•"}:${inlinesSignature(item.inlines)}`),
      );
      return (
        <View className="gap-1">
          {block.items.map((item, index) => (
            <View key={itemKeys[index]} className="flex-row gap-1.5">
              <Text className={`text-title font-normal ${TEXT[tone]}`}>
                {item.marker === null ? "•" : `${item.marker}.`}
              </Text>
              <Text className={`flex-1 text-title font-normal ${TEXT[tone]}`}>
                {inlinesOf(item.inlines)}
              </Text>
            </View>
          ))}
        </View>
      );
    }
    case "table": {
      const rows = [block.header, ...block.rows];
      const rowKeys = contentKeys(
        rows.map((row) => row.map((cell) => inlinesSignature(cell)).join("|")),
      );
      return (
        <View className="gap-1">
          {rows.map((row, rowIndex) => {
            const cellKeys = contentKeys(row.map((cell) => inlinesSignature(cell)));
            return (
              <View key={rowKeys[rowIndex]} className="flex-row gap-3">
                {row.map((cell, cellIndex) => (
                  <Text
                    key={cellKeys[cellIndex]}
                    className={`min-w-0 flex-1 text-title font-normal ${
                      rowIndex === 0 ? "font-semibold " : ""
                    }${TEXT[tone]}`}
                  >
                    {inlinesOf(cell)}
                  </Text>
                ))}
              </View>
            );
          })}
        </View>
      );
    }
  }
}

export function RichText({
  text,
  tone = "theirs",
  onOpenEntity,
  isEntityOpenable,
}: {
  readonly text: RichTextAst;
  readonly tone?: Tone;
  readonly onOpenEntity?: (entity: Entity) => void;
  /** Whether this entity can currently be opened (defaults to true). */
  readonly isEntityOpenable?: (entity: Entity) => boolean;
}) {
  const blockKeys = contentKeys(
    text.map((block) => `${block.kind}:${inlinesSignatureOfBlock(block)}`),
  );
  return (
    <View testID="chat-rich-text" className="gap-2">
      {text.map((block, index) => (
        <Block
          key={blockKeys[index]}
          block={block}
          tone={tone}
          onOpenEntity={onOpenEntity}
          isEntityOpenable={isEntityOpenable}
        />
      ))}
    </View>
  );
}
