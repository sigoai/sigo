import { Text, View } from "nsh";

const MODIFIERS = new Set(["\u2303", "\u2325", "\u21e7", "\u2318"]);

/** The caps of a shortcut as it is written, such as `\u21e7\u2318D`: one for each modifier and one for the key. */
export function keysOf(shortcut: string): readonly string[] {
  const signs = Array.from(shortcut);
  const first = signs.findIndex((sign) => !MODIFIERS.has(sign));
  if (first < 0) return signs;
  return [...signs.slice(0, first), signs.slice(first).join("")];
}

/** Keys drawn as caps. The words around them say what they do, so a screen reader skips them. */
export function KeyCaps(props: { readonly keys: readonly string[] }) {
  return (
    <View class="shrink-0 flex-row items-center gap-[3px]" accessibilityElementsHidden>
      <Each of={props.keys} key={(_, index) => index}>
        {(key) => (
          <View class="min-w-[20px] h-[20px] px-1 items-center justify-center rounded-(--radius-inner) corner-squircle bg-fill-regular border-[0.5px] border-line">
            <Text class="text-(--text-caption) leading-[14px] text-fg-muted select-none">
              {key()}
            </Text>
          </View>
        )}
      </Each>
    </View>
  );
}
