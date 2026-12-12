import { terminalPalette } from "@sigo/design-tokens";
import { act } from "react";
import { createRoot } from "test-renderer";
import { afterEach, describe, expect, it } from "vitest";

import { terminalSchemeStore } from "../../storage/preferences-storage.ts";
import { ThemeContext } from "./themeState.ts";
import { useTerminalPalette } from "./useTerminalPalette.ts";

function Probe({ onValue }: { onValue: (palette: ReturnType<typeof useTerminalPalette>) => void }) {
  onValue(useTerminalPalette());
  return null;
}

afterEach(() => {
  terminalSchemeStore.clear();
});

describe("useTerminalPalette", () => {
  it("follows active app theme when set to theme and applies explicit schemes with 16 ANSI colors", () => {
    let latest: ReturnType<typeof useTerminalPalette> | undefined;
    const renderer = createRoot();

    act(() =>
      renderer.render(
        <ThemeContext value="light">
          <Probe onValue={(palette) => (latest = palette)} />
        </ThemeContext>,
      ),
    );
    expect(latest).toEqual(terminalPalette("theme", "light"));
    expect(latest?.ansi).toHaveLength(16);

    act(() => terminalSchemeStore.setState("contrast"));
    expect(latest).toEqual(terminalPalette("contrast", "light"));
    expect(latest?.background).toBe("#000000");

    act(() => terminalSchemeStore.setState("sigo"));
    expect(latest).toEqual(terminalPalette("sigo", "light"));

    act(() => renderer.unmount());
  });
});
