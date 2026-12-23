import { mount, signal, View } from "nsh";
import { Window } from "nsh/desktop";
import type { FilePeekSliceVm } from "sigo-native";

import { Button } from "../ui/index.ts";
import { FilePaneContent } from "./FilePaneContent.tsx";
import { makeFixtureFilePeekSlice } from "./files-fixture-data.ts";

/** A long file pane whose file changes on disk when `Change file` is pressed (SIGO-1207). */
const numbered = (count: number, note: string) =>
  Array.from({ length: count }, (_, idx) => `line ${idx + 1} ${note}`).join("\n");

const file = signal<FilePeekSliceVm>({
  ...makeFixtureFilePeekSlice("pane"),
  content: numbered(200, "before"),
});

mount(() => (
  <Window id="fixture" title="Live file" defaultSize={{ width: 800, height: 600 }}>
    <View class="flex-1 flex-col bg-surface-ground">
      <Button
        testID="change-file"
        accessibilityLabel="Change file"
        onPress={() => file.set({ ...file(), content: numbered(210, "after") })}
      >
        Change file
      </Button>
      <FilePaneContent
        paneId="live"
        environmentId={() => "env-local"}
        coreId={() => "core-local"}
        filePath={() => file().path}
        fixtureFile={file}
      />
    </View>
  </Window>
));
