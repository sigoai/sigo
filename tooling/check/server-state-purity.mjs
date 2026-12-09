import { existsSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, relative } from "node:path";

import enhancedResolve from "enhanced-resolve";
import { init, parse } from "es-module-lexer";

const clientDependency =
  /^(?:react(?:-dom|-native)?|zustand|@tanstack\/(?:react-query|query-core)|@sigo\/state)(?:\/|$)/;
const bundledSource =
  /\/node_modules\/(?:react(?:-dom|-native)?|zustand|@tanstack\/(?:react-query|query-core)|@sigo\/state)\//;
const runtimeSignature =
  /__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE|__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED/;
const javascript = /\.[cm]?js$/;
const platformModule = /^(?:cloudflare:|workerd:|electron(?:\/|$))/;

function nodeResolver(condition) {
  return enhancedResolve.create.sync({
    conditionNames: ["node", condition, "default"],
    extensions: [".js", ".cjs", ".mjs", ".json", ".node"],
  });
}

const resolveImport = nodeResolver("import");
const resolveRequire = nodeResolver("require");

export async function findClientStateImports(entries) {
  await init;
  const seen = new Set();
  const failures = [];
  const pending = [...entries];
  while (pending.length) {
    const file = pending.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const name = relative(process.cwd(), file);
    if (!existsSync(file)) {
      failures.push(`${name}: missing artifact`);
      continue;
    }
    const code = readFileSync(file, "utf8");
    if (runtimeSignature.test(code)) failures.push(`${name}: bundled React runtime signature`);
    const map = `${file}.map`;
    if (existsSync(map)) {
      const { sources } = JSON.parse(readFileSync(map, "utf8"));
      for (const source of sources) {
        if (bundledSource.test(source)) failures.push(`${name}: bundled ${source}`);
      }
    }
    const [imports] = parse(code, file);
    const targets = imports.flatMap(({ n }) => (n ? [[n, resolveImport]] : []));
    for (const [, specifier] of code.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)) {
      targets.push([specifier, resolveRequire]);
    }
    for (const [specifier, resolve] of targets) {
      if (typeof specifier !== "string" || typeof resolve !== "function") continue;
      if (clientDependency.test(specifier)) {
        failures.push(`${name}: ${specifier}`);
        continue;
      }
      if (isBuiltin(specifier) || platformModule.test(specifier)) continue;
      try {
        const dependency = resolve(dirname(file), specifier);
        if (dependency && javascript.test(dependency)) pending.push(dependency);
      } catch (error) {
        // Vendor code can probe optional dependencies. Workspace artifact imports must all resolve.
        if (
          specifier.startsWith("@sigo/") ||
          (!file.includes("/node_modules/") && specifier.startsWith("."))
        ) {
          failures.push(
            `${name}: unresolved ${specifier} (${error instanceof Error ? error.message : "unknown resolution error"})`,
          );
        }
      }
    }
  }
  return [...new Set(failures)].sort();
}
