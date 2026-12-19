import { describe, expect, test } from "vitest";

import { implementationSources } from "./conformance-sources.ts";
import { selectSource } from "./conformance.ts";
import { parseFixture } from "./fixtures.ts";

const sources = implementationSources("/repo", { shots: "/repo/.scratch/design-shots" });

/** Which registered source a manifest fixture is captured from, by the kind each source declares. */
function sourceFor(raw: string) {
  const parsed = parseFixture(raw);
  if (!parsed.ok) throw new Error(parsed.problem);
  const source = selectSource(sources, parsed.target);
  return source === undefined ? undefined : sources.indexOf(source);
}

describe("implementation screenshot source registry", () => {
  test("picks the Gallery, e2e and workbench sources by fixture kind", () => {
    const gallery = sourceFor("gallery:chat-tool-row");
    const e2e = sourceFor("e2e:tooling/tests/workspaces.spec.ts#creates a Workspace");
    const web = sourceFor("manual:verify-web");
    const desktop = sourceFor("manual:verify-desktop");
    expect(new Set([gallery, e2e, web]).size).toBe(3);
    expect(desktop).toBe(web);
    expect(sources[gallery!]).toMatchObject({ kind: "gallery" });
    expect(sources[e2e!]).toMatchObject({ kind: "e2e" });
    expect(sources[web!]).toMatchObject({ kind: "manual" });
  });

  test("sends desktop-native fixtures (both *.fixture.tsx and automation specs) to the desktop-native source", () => {
    const fixtureIdx = sourceFor(
      "desktop-native:apps/desktop/src/workbench/DeskStateEmptyWork.fixture.tsx",
    );
    const automationIdx = sourceFor(
      "desktop-native:tooling/tests/desktop-native-core-recovery.spec.ts#first launch",
    );
    expect(fixtureIdx).toBeDefined();
    expect(automationIdx).toBe(fixtureIdx);
    expect(sources[fixtureIdx!]).toMatchObject({ kind: "desktop-native" });
  });

  test("sends mobile Gallery fixtures to the iOS simulator and leaves manual mobile checks without a source", () => {
    const mobile = sourceFor("mobile-gallery:ChatComposer");
    expect(mobile).toBeDefined();
    expect(sources[mobile!]).toMatchObject({ kind: "mobile-gallery" });
    expect(sourceFor("manual:verify-mobile")).toBeUndefined();
  });

  test("every source crops to content, since none captures the board's own frame", () => {
    expect(sources.every((source) => source.crop === true)).toBe(true);
  });
});
