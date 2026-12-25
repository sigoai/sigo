import { Storage } from "nsh";

/** The board state that a test or `capture-fixtures.mjs` asks for, over the defaults. */
export async function readFixtureState<State extends Record<string, string>>(
  defaults: State,
): Promise<State> {
  const raw = await Storage.getItem("sigo_fixture_state");
  return raw ? { ...defaults, ...(JSON.parse(raw) as Partial<State>) } : defaults;
}
