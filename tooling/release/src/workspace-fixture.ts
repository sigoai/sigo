// Test data: a built workspace with the deployment configs of this checkout and stand-ins for the compiled apps.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function writeWorkspace(workspace: string, sha: string) {
  for (const target of ["relay", "server", "web"]) {
    const directory = join(workspace, "apps", target);
    mkdirSync(join(directory, "dist"), { recursive: true });
    writeFileSync(
      join(directory, "wrangler.jsonc"),
      readFileSync(new URL(`../../../apps/${target}/wrangler.jsonc`, import.meta.url)),
    );
    if (target === "web") {
      writeFileSync(join(directory, "dist", "index.html"), "<!doctype html>");
      writeFileSync(
        join(directory, "dist", "version.json"),
        JSON.stringify({ service: "sigo-web", sha: sha, mode: "official-service" }),
      );
    } else {
      writeFileSync(join(directory, "dist", "index.js"), "export default {};");
    }
  }
  const migrations = join(workspace, "apps/server/migrations");
  mkdirSync(migrations);
  writeFileSync(join(migrations, "0000_initial.sql"), "CREATE TABLE records (id INT);");
}
