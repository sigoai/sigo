import {
  createS3R2Transport,
  DEFAULT_R2_BUCKET,
  resolveS3R2ConfigFromEnv,
  type R2Transport,
} from "./r2-s3-transport.ts";
import { pauseChannel, publishRelease, rollbackChannel } from "./r2-updates-publish.ts";

export interface CliDeps {
  readonly transport?: R2Transport;
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
}

const USAGE = `Usage:
  node apps/desktop-electron/scripts/r2-updates.ts publish --dir <path> [--manifest <path>] [--bucket <name>] [--dry-run]
  node apps/desktop-electron/scripts/r2-updates.ts pause [--bucket <name>] [--dry-run]
  node apps/desktop-electron/scripts/r2-updates.ts rollback <version> [--bucket <name>] [--dry-run]

Environment (for live R2 access):
  CLOUDFLARE_ACCOUNT_ID          Cloudflare account ID
  R2_UPDATES_ACCESS_KEY_ID       Bucket-scoped R2 S3 access key ID
  R2_UPDATES_SECRET_ACCESS_KEY   Bucket-scoped R2 S3 secret access key
  R2_UPDATES_SESSION_TOKEN       Optional temporary session token
  R2_UPDATES_BUCKET              Optional bucket name (default: ${DEFAULT_R2_BUCKET})
  R2_UPDATES_ENDPOINT            Optional custom https S3 endpoint`;

interface ParsedCliArgs {
  readonly command: "publish" | "pause" | "rollback" | "help";
  readonly dir?: string;
  readonly manifestPath?: string;
  readonly version?: string;
  readonly bucket?: string;
  readonly dryRun: boolean;
}

function readOptionValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (!value || value.startsWith("-")) {
    throw new Error(`Missing value for ${flag}.`);
  }
  return value;
}

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const first = argv[0];
  if (!first || first === "-h" || first === "--help" || first === "help") {
    return { command: "help", dryRun: false };
  }
  if (first !== "publish" && first !== "pause" && first !== "rollback") {
    throw new Error(`Unknown command: ${first}`);
  }

  let dir: string | undefined;
  let manifestPath: string | undefined;
  let version: string | undefined;
  let bucket: string | undefined;
  let dryRun = false;

  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token) continue;
    if (token === "--help" || token === "-h") {
      return { command: "help", dryRun: false };
    }
    if (token === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (token === "--dir") {
      dir = readOptionValue(argv, i, "--dir");
      i += 1;
      continue;
    }
    if (token === "--manifest") {
      manifestPath = readOptionValue(argv, i, "--manifest");
      i += 1;
      continue;
    }
    if (token === "--bucket") {
      bucket = readOptionValue(argv, i, "--bucket");
      i += 1;
      continue;
    }
    if (token === "--version") {
      version = readOptionValue(argv, i, "--version");
      i += 1;
      continue;
    }
    if (first === "rollback" && !token.startsWith("-") && !version) {
      version = token;
      continue;
    }
    throw new Error(`Unexpected argument: ${token}`);
  }

  return {
    command: first,
    dryRun,
    ...(dir ? { dir } : {}),
    ...(manifestPath ? { manifestPath } : {}),
    ...(version ? { version } : {}),
    ...(bucket ? { bucket } : {}),
  };
}

function createDryRunNoopTransport(): R2Transport {
  return {
    async putObject() {
      throw new Error("Unexpected write during dry-run.");
    },
    async headObject() {
      throw new Error("Unexpected head during local dry-run.");
    },
    async getObject() {
      throw new Error("Unexpected get during local dry-run.");
    },
  };
}

export async function runCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  deps: CliDeps = {},
): Promise<number> {
  const stdout = deps.stdout ?? ((line: string) => console.log(line));
  const stderr = deps.stderr ?? ((line: string) => console.error(line));

  try {
    const parsed = parseCliArgs(argv);
    if (parsed.command === "help") {
      stdout(USAGE);
      return 0;
    }

    const resolveTransport = (): R2Transport => {
      if (deps.transport) return deps.transport;
      return createS3R2Transport(resolveS3R2ConfigFromEnv(env, parsed.bucket));
    };

    if (parsed.command === "publish") {
      if (!parsed.dir) {
        throw new Error("publish requires --dir <path>.");
      }
      const transport = parsed.dryRun ? createDryRunNoopTransport() : resolveTransport();
      const result = await publishRelease({
        transport,
        dir: parsed.dir,
        ...(parsed.manifestPath ? { manifestPath: parsed.manifestPath } : {}),
        dryRun: parsed.dryRun,
      });
      stdout(JSON.stringify({ command: "publish", ...result }, null, 2));
      return 0;
    }

    if (parsed.command === "pause") {
      const result = await pauseChannel({
        transport: resolveTransport(),
        dryRun: parsed.dryRun,
      });
      stdout(
        JSON.stringify(
          {
            command: "pause",
            dryRun: result.dryRun,
            manifestKey: result.manifestKey,
            version: result.manifest.version,
            paused: result.manifest.paused,
          },
          null,
          2,
        ),
      );
      return 0;
    }

    if (!parsed.version) {
      throw new Error("rollback requires <version>.");
    }
    const result = await rollbackChannel({
      transport: resolveTransport(),
      version: parsed.version,
      dryRun: parsed.dryRun,
    });
    stdout(
      JSON.stringify(
        {
          command: "rollback",
          dryRun: result.dryRun,
          version: result.version,
          manifestKey: result.manifestKey,
          paused: result.manifest.paused,
          verifiedCount: result.verifiedKeys.length,
        },
        null,
        2,
      ),
    );
    return 0;
  } catch (error) {
    stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
