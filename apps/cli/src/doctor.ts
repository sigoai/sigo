import cli from "../package.json" with { type: "json" };
import { exitCodes } from "./codes.ts";
import type { CliContext } from "./context.ts";
import type { DoctorCheck } from "./contract.ts";
import { accountChecks } from "./doctor-account.ts";
import { nativeChecks } from "./doctor-native-checks.ts";
import {
  lingerCheck,
  registrationCheck,
  runtimeCheck,
  startupCheck,
} from "./doctor-service-checks.ts";

const labels: Record<DoctorCheck["id"], string> = {
  daemon_registration: "Service registration",
  daemon: "Host daemon",
  core: "herdr-core",
  relay: "Relay",
  account: "Account sign-in",
  link: "Computer link",
  permissions: "Socket permissions",
  version: "Protocol and version",
  linger: "Linux linger",
  runtime: "Runtime selection",
  startup: "Service startup",
};

export async function doctor(
  context: CliContext,
  { offline }: { offline: boolean },
): Promise<void> {
  const registration = registrationCheck(context.stateDirectory);
  const [[account, link], [daemon, core, relay, permissions, version], linger, registered] =
    await Promise.all([
      accountChecks(context, offline),
      registration.then((check) =>
        nativeChecks(
          context.stateDirectory,
          check,
          context.runtime.release?.version ?? cli.version,
        ),
      ),
      lingerCheck(),
      registration,
    ]);
  const runtime = await runtimeCheck(context.runtime.release?.version);
  const startup = startupCheck(context.stateDirectory);
  const checks = [
    registered,
    runtime,
    startup,
    daemon,
    core,
    relay,
    account,
    link,
    permissions,
    version,
    ...(linger ? [linger] : []),
  ];
  const text = checks
    .map(
      (check) =>
        `${check.status.toUpperCase()}  ${labels[check.id]}  ${check.message}` +
        (check.status === "pass" ? "" : `\n      ${check.next}`),
    )
    .join("\n");
  await context.output.result({ type: "doctor", checks }, text);
  if (checks.some((check) => check.status === "fail")) context.process.exitCode = exitCodes.failed;
}
