import { type Accessor, Text } from "nsh";

/** What an empty group holds. Its `+` fills it, so no row repeats that (decision 0186). */
export function SidebarSays(props: { readonly when: Accessor<boolean>; readonly text: string }) {
  return () =>
    props.when() ? (
      <Text class="px-[9px] pt-0.5 pb-1 text-(--text-body-sm) text-fg-subtle select-none">
        {props.text}
      </Text>
    ) : null;
}
