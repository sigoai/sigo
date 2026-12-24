import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import type { FilePeekSliceVm } from "sigo-native";
import { z } from "zod";

import { Button, ToastViewport } from "../ui/index.ts";
import { FilePaneContent } from "./FilePaneContent.tsx";
import { FilePeekOverlay } from "./FilePeekOverlay.tsx";
import { makeFixtureFilePeekSlice } from "./files-fixture-data.ts";

/**
 * One file in a peek or a pane, with the slice fields a test stores under `sigo_fixture_file`.
 * `surface` is `pane` or, without it, a peek. `Next version` applies the fields under
 * `sigo_fixture_next` (SIGO-1222).
 */
async function readStored(key: string) {
  return z.record(z.string(), z.unknown()).parse(JSON.parse((await Storage.getItem(key)) ?? "{}"));
}

const { surface = "peek", ...first } = await readStored("sigo_fixture_file");
const next = await readStored("sigo_fixture_next");
const file = signal<FilePeekSliceVm>(
  Object.assign(
    makeFixtureFilePeekSlice(surface === "pane" ? "pane" : "offline"),
    { freshness: "live" as const },
    first,
  ),
);

mount(() => (
  <Window id="fixture" title="File content" defaultSize={{ width: 1440, height: 900 }}>
    <View class="relative flex-1 flex-col bg-surface-ground">
      <Button testID="next-version" onPress={() => file.set(Object.assign({}, file(), next))}>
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
          stage={() => ({ x: 0, y: 60, width: 1440, height: 840 })}
          insertTarget={() => "claude"}
          onSetViewMode={(viewMode) => file.set({ ...file(), viewMode })}
        />
      )}
      <ToastViewport />
    </View>
  </Window>
));
