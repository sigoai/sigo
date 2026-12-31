import { setStringAsync } from "expo-clipboard";
import Prism, { type Token } from "prismjs";
import "prismjs/components/prism-typescript";
import "prismjs/components/prism-python";
import "prismjs/components/prism-bash";
import "prismjs/components/prism-json";
import "prismjs/components/prism-jsx";
import "prismjs/components/prism-tsx";
import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

const LANGUAGES: Readonly<Record<string, string>> = {
  javascript: "javascript",
  js: "javascript",
  typescript: "typescript",
  ts: "typescript",
  jsx: "jsx",
  tsx: "tsx",
  python: "python",
  py: "python",
  shell: "bash",
  sh: "bash",
  bash: "bash",
  json: "json",
  css: "css",
  html: "markup",
  xml: "markup",
};

const TONES: Readonly<Record<string, string>> = {
  keyword: "text-syntax-keyword",
  boolean: "text-syntax-keyword",
  string: "text-syntax-string",
  "attr-value": "text-syntax-string",
  comment: "text-fg-subtle",
};

function renderTokens(tokens: readonly (string | Token)[]): ReactNode {
  return tokens.map((token, index) =>
    typeof token === "string" ? (
      token
    ) : (
      // oxlint-disable-next-line react/no-array-index-key -- Tokens retain source order.
      <Text key={index} className={TONES[token.type] ?? ""}>
        {typeof token.content === "string"
          ? token.content
          : renderTokens(Array.isArray(token.content) ? token.content : [token.content])}
      </Text>
    ),
  );
}

export function ChatCodeBlock({
  text,
  language,
  ground,
}: {
  readonly text: string;
  readonly language?: string | undefined;
  readonly ground: string;
}) {
  const [copy, setCopy] = useState<{ readonly text: string; readonly label: string }>();
  const grammarName = language ? LANGUAGES[language.toLowerCase()] : undefined;
  const grammar = grammarName ? Prism.languages[grammarName] : undefined;
  // Rendering a very long block as nested Text is more expensive than displaying its source.
  const content =
    grammar && text.length < 16000 ? renderTokens(Prism.tokenize(text, grammar)) : text;
  return (
    <View className={`overflow-hidden rounded-[20px] ${ground}`}>
      <View className="h-[44px] flex-row items-center justify-between gap-[8px] pl-[16px] pr-[6px]">
        <Text numberOfLines={1} className="flex-1 text-label text-fg-muted">
          {language ?? ""}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Copy code"
          className="h-[44px] justify-center px-[10px] active:opacity-70"
          onPress={() =>
            void setStringAsync(text).then(
              (copied) => setCopy({ text, label: copied ? "Copied" : "Copy failed" }),
              () => setCopy({ text, label: "Copy failed" }),
            )
          }
        >
          <Text accessibilityLiveRegion="polite" className="text-body font-medium text-fg-muted">
            {copy?.text === text ? copy.label : "Copy"}
          </Text>
        </Pressable>
      </View>
      <ScrollView
        horizontal
        accessibilityLabel="Code"
        // In a bubble as wide as its words, a scroll view that may grow takes all the height.
        className="grow-0"
        contentContainerClassName="px-[16px] pb-[14px]"
      >
        <Text selectable className="font-mono text-[14px] leading-[21px] text-fg">
          {content}
        </Text>
      </ScrollView>
    </View>
  );
}
