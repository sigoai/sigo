import cli from "../package.json" with { type: "json" };
import type { CliContext } from "./context.ts";

/** Report the release this executable carries, so installers can check what they ship. */
export async function versionCommand(context: CliContext): Promise<void> {
  const { release } = context.runtime;
  const version = release?.version ?? cli.version;
  await context.output.result({ type: "version", version, signed: Boolean(release?.key) }, version);
}
