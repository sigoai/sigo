import type { Signal } from "nsh";
import type { ScratchSnapshot } from "sigo-native";

import { Button, getLastPopupMenuSnapshot } from "../../ui/index.ts";

export function ScratchMenuControls(props: { readonly scratch: Signal<ScratchSnapshot> }) {
  return (
    <>
      <Button
        testID="btn-toggle-scratch-busy"
        size="sm"
        variant="secondary"
        label="Scratch busy"
        onPress={() =>
          props.scratch.set({
            ...props.scratch(),
            foregroundBusy: !props.scratch().foregroundBusy,
          })
        }
      />
      <Button
        testID="btn-toggle-scratch-open"
        size="sm"
        variant="secondary"
        label="Scratch open"
        onPress={() => {
          const open = !props.scratch().open;
          props.scratch.set({
            ...props.scratch(),
            open,
            phase: open ? "ready" : "hidden",
            focusTarget: open ? "scratch-input" : "main-pane",
          });
        }}
      />
      <Button
        testID="btn-toggle-scratch-offline"
        size="sm"
        variant="secondary"
        label="Scratch offline"
        onPress={() => {
          const offline = props.scratch().disabledReason !== "offline";
          props.scratch.set({
            ...props.scratch(),
            canOpen: !offline,
            disabledReason: offline ? "offline" : "",
          });
        }}
      />
    </>
  );
}

export function summarizeLastMenu(): string {
  const snap = getLastPopupMenuSnapshot();
  return snap.items
    .filter((item) => item.kind === "item")
    .map(
      (item) =>
        `${item.id ?? ""}:${item.label ?? ""}${item.disabled ? "[disabled]" : ""}${item.statusDot ? "[dot]" : ""}${item.hint ? `[${item.hint}]` : ""}`,
    )
    .join("|");
}
