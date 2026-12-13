import {
  DEV_MOBILE_USAGE,
  DevMobileUsageError,
  parseDevMobileArguments,
} from "./dev-mobile-config.ts";
import { runDevMobile } from "./dev-mobile.ts";

// `pnpm dev:mobile`: build/reuse Sigo Mobile and launch it on a physical phone, iOS simulator,
// or Android device with the default official service origin from apps/mobile/eas.json.

let args;
try {
  args = parseDevMobileArguments(process.argv.slice(2));
} catch (error) {
  if (error instanceof DevMobileUsageError) {
    console.error(error.message);
    console.error(`\n${DEV_MOBILE_USAGE}`);
    process.exit(2);
  }
  throw error;
}

if (args.help) {
  console.log(DEV_MOBILE_USAGE);
  process.exit(0);
}

try {
  const result = await runDevMobile(args);
  if (!args.detach && !result.metro.reused && args.metro) {
    const shutdown = async () => {
      await result.metro.stop();
      process.exit(0);
    };
    process.once("SIGINT", () => void shutdown());
    process.once("SIGTERM", () => void shutdown());
    // Keep foreground Metro alive until interrupted.
    await new Promise(() => {});
  }
} catch (error) {
  if (error instanceof DevMobileUsageError) {
    console.error(error.message);
    process.exit(2);
  }
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
