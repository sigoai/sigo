// Self-hosted all-in-one bundle: packages the built combined Worker (API and Relay roles in one Worker with D1, R2, and
// Durable Objects, ADR-0040) together with wrangler config, D1 migrations, and the secrets checklist into a
// self-contained directory. Cloudflare's "Deploy to Cloudflare" button requires a self-contained repo or subdirectory,
// while apps/self-host depends on workspace packages, so the button points to the `self-host` branch published by CI.
//
//   pnpm turbo run build --filter @sigo/self-host
//   node apps/self-host/scripts/pack-self-host.ts <output-directory>
//
// Config comes from apps/self-host/wrangler.jsonc and migrations from apps/server/migrations, so nothing is maintained twice.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("..", import.meta.url));
const out = process.argv[2];
if (!out)
  throw new Error("Usage: node apps/self-host/scripts/pack-self-host.ts <output directory>");
const target = resolve(out);
const bundle = join(app, "dist", "index.js");
if (!existsSync(bundle))
  throw new Error("Build the self-host Worker first: apps/self-host/dist/index.js is missing.");

/** apps/self-host/wrangler.jsonc only uses full-line comments and trailing commas as JSONC extensions. */
function readJsonc(path: string): Record<string, unknown> {
  const text = readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n")
    .replace(/,(\s*[}\]])/g, "$1");
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error("wrangler.jsonc must be an object.");
  return parsed as Record<string, unknown>;
}

const source = readJsonc(join(app, "wrangler.jsonc"));
// The bundle is domain-agnostic: official environments, routes, and origins never ship to self-hosters.
for (const key of ["env", "routes", "route", "vars"]) delete source[key];
const databases = source["d1_databases"];
if (!Array.isArray(databases) || databases.length !== 1)
  throw new Error("apps/self-host/wrangler.jsonc must bind exactly one D1 database.");
const [database] = databases as [Record<string, unknown>];
const migrationsDir = database["migrations_dir"];
if (typeof migrationsDir !== "string")
  throw new Error("apps/self-host/wrangler.jsonc must name the D1 migrations_dir.");
const migrations = resolve(app, migrationsDir);
const wrangler = {
  ...source,
  d1_databases: [{ ...database, migrations_dir: "migrations" }],
  // Already bundled into a single ESM file by wrangler; skip re-bundling on deploy (dynamic imports in better-auth fail if bundled twice).
  // Place inside a subdirectory: with no_bundle, wrangler uploads sibling files in the entry directory as extra modules, and migration SQL should not enter the Worker.
  main: "worker/index.js",
  no_bundle: true,
  // The deploy button prompts for vars; when left empty, account routes and relay fail closed so nothing goes live with a wrong origin.
  vars: { SIGO_WEB_ORIGIN: "", SIGO_SERVICE_ORIGIN: "" },
};

const workerName = source["name"];
if (typeof workerName !== "string")
  throw new Error("apps/self-host/wrangler.jsonc must name the Worker.");
const appPackage = JSON.parse(readFileSync(join(app, "package.json"), "utf8")) as {
  devDependencies: Record<string, string>;
};
const wranglerVersion = appPackage.devDependencies["wrangler"];
if (!wranglerVersion) throw new Error("apps/self-host/package.json must pin wrangler.");

const manifest = {
  name: workerName,
  private: true,
  type: "module",
  description:
    "Sigo self-hosted service: combined API and Relay Cloudflare Worker (D1 + R2 + Durable Objects).",
  scripts: {
    predeploy:
      "wrangler d1 execute DB --remote --file=check-upgrade.sql || (echo Check D1 access and the reviewed upgrade procedure in README.md && exit 1)",
    deploy: "wrangler d1 migrations apply DB --remote && wrangler deploy",
  },
  devDependencies: { wrangler: wranglerVersion },
  cloudflare: {
    bindings: {
      SIGO_SERVICE_ORIGIN:
        "Origin of this Worker, e.g. `https://sigo-relay.<subdomain>.workers.dev`. Used as the issuer for account JWTs and grants; computers fetch signing public keys from it. Omit path and trailing slash.",
      SIGO_WEB_ORIGIN:
        "Allowed Sigo Web origin for sign-in (single origin). Use the official Web origin or your own self-hosted `apps/web` origin.",
      BETTER_AUTH_SECRET:
        "Random secret for encrypting sessions and signing keys (at least 32 bytes, e.g. `openssl rand -base64 32`). Rotating it invalidates all sessions.",
      GITHUB_CLIENT_ID:
        "GitHub OAuth App Client ID. Set callback URL to `<SIGO_SERVICE_ORIGIN>/api/auth/callback/github`.",
      GITHUB_CLIENT_SECRET: "GitHub OAuth App Client secret.",
      GOOGLE_CLIENT_ID:
        "Google OAuth Client ID (Web application). Set redirect URI to `<SIGO_SERVICE_ORIGIN>/api/auth/callback/google`. Leave empty if not using Google sign-in.",
      GOOGLE_CLIENT_SECRET: "Google OAuth Client secret. Leave empty if not using Google sign-in.",
      APPLE_CLIENT_ID:
        "Optional. Web Sign in with Apple Services ID (requires your own Apple Developer account). Set Return URL to `<SIGO_SERVICE_ORIGIN>/api/auth/callback/apple`. All five Apple values are required to enable Apple sign-in.",
      APPLE_APP_BUNDLE_IDENTIFIER:
        "Optional. Your own iOS app bundle ID; if you do not have your own app, set the same value as APPLE_CLIENT_ID (untested). Do not use the official app bundle ID: native Apple sign-in in the official app is restricted to the official service.",
      APPLE_TEAM_ID: "Optional. 10-character Apple Developer Team ID.",
      APPLE_KEY_ID: "Optional. Key ID for the key enabled for Sign in with Apple.",
      APPLE_PRIVATE_KEY: "Optional. Full contents of the `.p8` key file (PEM).",
    },
  },
};

const secrets = `# Secrets for Sigo self-hosted service (prompted by the deploy button; use the same names with wrangler secret put).
# Configure at least GitHub or Google, otherwise the sign-in page has no provider.
BETTER_AUTH_SECRET=
GITHUB_CLIENT_ID=
GITHUB_CLIENT_SECRET=
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
# Optional: Web Sign in with Apple (requires your own Apple Developer account; all five values are required).
APPLE_CLIENT_ID=
APPLE_APP_BUNDLE_IDENTIFIER=
APPLE_TEAM_ID=
APPLE_KEY_ID=
APPLE_PRIVATE_KEY=
`;

rmSync(target, { recursive: true, force: true });
mkdirSync(join(target, "migrations"), { recursive: true });
mkdirSync(join(target, "worker"));
copyFileSync(bundle, join(target, "worker", "index.js"));
for (const file of readdirSync(migrations))
  if (file.endsWith(".sql")) copyFileSync(join(migrations, file), join(target, "migrations", file));
writeFileSync(join(target, "wrangler.jsonc"), JSON.stringify(wrangler, null, 2) + "\n");
writeFileSync(join(target, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
writeFileSync(join(target, ".dev.vars.example"), secrets);
copyFileSync(join(app, "bundle", "check-upgrade.sql"), join(target, "check-upgrade.sql"));
copyFileSync(join(app, "bundle", "README.md"), join(target, "README.md"));
console.log(`Packed self-host Worker into ${target}`);
