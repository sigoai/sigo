import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import type { FilePeekSliceVm } from "sigo-native";

import { Button, ToastViewport } from "../ui/index.ts";
import { FilePaneContent } from "./FilePaneContent.tsx";
import { FilePeekOverlay } from "./FilePeekOverlay.tsx";
import { makeFixtureFilePeekSlice } from "./files-fixture-data.ts";

/**
 * One file in a peek or a pane, with the slice fields a test stores under `sigo_fixture_file`.
 * `Next version` applies those under `sigo_fixture_next` (SIGO-1222).
 */
interface Boot extends Partial<FilePeekSliceVm> {
  readonly surface?: "peek" | "pane";
}

async function readStored(key: string): Promise<Boot> {
  const raw = await Storage.getItem(key);
  return raw ? (JSON.parse(raw) as Boot) : {};
}

const { surface = "peek", ...first } = await readStored("sigo_fixture_file");
const next = await readStored("sigo_fixture_next");
const file = signal<FilePeekSliceVm>({
  ...makeFixtureFilePeekSlice(surface === "pane" ? "pane" : "offline"),
  freshness: "live",
  ...first,
});

mount(() => (
  <Window id="fixture" title="File content" defaultSize={{ width: 1440, height: 900 }}>
    <View class="relative flex-1 flex-col bg-surface-ground">
      <Button testID="next-version" onPress={() => file.set({ ...file(), ...next })}>
        Next version
      </Button>
      {surface === "pane" ? (
        <FilePaneContent
          paneId="p1"
          environmentId={() => file().environmentId}
          coreId={() => file().coreId}
          filePath={() => file().path}
          fixtureFile={file}
        />
      ) : (
        <FilePeekOverlay
          peek={file}
          windowWidth={() => 1440}
          insertTarget={() => "claude"}
          onSetViewMode={(viewMode) => file.set({ ...file(), viewMode })}
        />
      )}
      <ToastViewport />
    </View>
  </Window>
));
