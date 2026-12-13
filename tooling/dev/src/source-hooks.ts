import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";

import { readWorkspacePackages, workspaceSource } from "./workspace-sources.ts";

// `node --import ./tooling/dev/src/source-hooks.ts ...`: resolves `@sigo/*` for dev entrypoints and Host daemon subprocesses
// to this worktree's source files (see workspace-sources.ts), running directly via Node type stripping.
const packages = readWorkspacePackages();

registerHooks({
  resolve(specifier, context, nextResolve) {
    const source = workspaceSource(packages, specifier);
    if (source) return { url: pathToFileURL(source).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
