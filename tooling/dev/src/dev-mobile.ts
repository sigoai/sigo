import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  DEV_MOBILE_LOCK_SCRIPT,
  isPhysicalIosTarget,
  launchDevMobileApp,
  nodeProcessRunner,
  withDevMobileDeviceOwnership,
} from "./dev-mobile-agent-device.ts";
import {
  readOfficialMobileEnv,
  resolveMobileServiceEnv,
  shouldRebuildNative,
  type DevMobileArguments,
} from "./dev-mobile-config.ts";
import { collectNativeFingerprint } from "./dev-mobile-fingerprint.ts";
import {
  ensureMetroRunning,
  mobileStateDir,
  readInstallRecord,
  writeInstallRecord,
  type MetroSession,
} from "./dev-mobile-metro.ts";
import {
  buildAndInstallNative,
  buildWorkspaceDependencies,
  configureAndroidPortForward,
  discoverTargets,
  launchPhysicalIosApp,
  probeInstalledApp,
  resolveAdbBinary,
  resolveIosToolEnv,
} from "./dev-mobile-native.ts";
import {
  formatTargetSummary,
  selectMobileTarget,
  type MobileTarget,
} from "./dev-mobile-targets.ts";
import { repositoryRoot } from "./workspace-sources.ts";

// Imperative orchestrator for `pnpm dev:mobile`: resolves the toolchain and target, acquires the
// shared device lock and agent-device session/claim, manages Metro and native builds, and launches
// Sigo on the selected physical phone, iOS simulator, or Android device.

const MOBILE_DIR = join(repositoryRoot, "apps/mobile");

export interface DevMobileResult {
  readonly target: MobileTarget;
  readonly metro: MetroSession;
  readonly serviceOrigin?: string;
  readonly rebuilt: boolean;
  readonly rebuildReason: string;
  readonly agentDeviceSession?: string;
  readonly releaseCommand?: string;
}

export async function runDevMobile(args: DevMobileArguments): Promise<DevMobileResult> {
  const iosEnv = resolveIosToolEnv();
  const adbPath = resolveAdbBinary();
  const targets = discoverTargets(iosEnv, adbPath);
  const target = selectMobileTarget(targets, {
    filter: args.filter,
    ...(args.device !== undefined && { device: args.device }),
  });

  const official = readOfficialMobileEnv(readFileSync(join(MOBILE_DIR, "eas.json"), "utf8"));
  const serviceEnv = resolveMobileServiceEnv({
    service: args.service,
    env: process.env,
    official,
  });

  const physicalIos = target.platform === "ios" && target.kind === "physical";
  const runner = nodeProcessRunner;
  const ownership = await withDevMobileDeviceOwnership({
    target,
    checkoutRoot: repositoryRoot,
    stateDir: mobileStateDir(),
    lockScriptPath: join(repositoryRoot, DEV_MOBILE_LOCK_SCRIPT),
    runner,
    command: ["pnpm dev:mobile", ...process.argv.slice(2)].join(" "),
    env: iosEnv,
    log: (message) => console.error(message),
    run: async ({ identity, signal }) => {
      await buildWorkspaceDependencies(signal);

      const fingerprint = collectNativeFingerprint(MOBILE_DIR);
      const installedBefore = probeInstalledApp(target, iosEnv, adbPath);
      const lastRecord = readInstallRecord(repositoryRoot, target.id);
      const rebuildDecision = shouldRebuildNative({
        forceRebuild: args.rebuild,
        installedApp: installedBefore,
        expectedFingerprint: fingerprint,
        ...(lastRecord !== undefined && { lastRecord }),
        isPhysicalIos: physicalIos,
      });

      const hostMode = physicalIos ? "lan" : "localhost";
      console.log(`Target:  ${formatTargetSummary(target)}`);
      console.log(
        `Service: ${serviceEnv.serviceOrigin ?? "(unset - self-hosted selection screen)"}`,
      );
      console.log(
        `Native:  ${rebuildDecision.rebuild ? "rebuild" : "reuse"} (${rebuildDecision.reason})`,
      );

      const metro = await ensureMetroRunning({
        mobileDir: MOBILE_DIR,
        hostMode,
        serviceEnv,
        ...(args.port !== undefined && { requestedPort: args.port }),
        clear: args.clear,
        detach: args.detach,
        startIfMissing: args.metro,
        baseEnv: iosEnv,
      });

      if (rebuildDecision.rebuild) {
        await buildAndInstallNative({
          target,
          port: metro.port,
          iosEnv,
          signal,
          ...(adbPath !== undefined && { adbPath }),
        });
      }

      if (target.platform === "ios" && target.kind === "physical") {
        await launchPhysicalIosApp({
          target,
          metroHost: metro.host,
          port: metro.port,
          iosEnv,
          signal,
        });
      } else {
        if (target.platform === "android" && adbPath) {
          await configureAndroidPortForward({
            target,
            adbPath,
            port: metro.port,
            signal,
          });
        }
        const metroHost =
          metro.hostMode === "lan" || target.kind === "physical" ? metro.host : undefined;
        launchDevMobileApp({
          runner,
          cwd: repositoryRoot,
          env: iosEnv,
          target,
          session: identity.session,
          ...(metroHost !== undefined ? { metroHost } : {}),
          metroPort: metro.port,
        });
      }

      const installedAfter = rebuildDecision.rebuild
        ? probeInstalledApp(target, iosEnv, adbPath)
        : installedBefore;
      writeInstallRecord(repositoryRoot, target.id, {
        fingerprint,
        ...(installedAfter.bundleVersion !== undefined && {
          bundleVersion: installedAfter.bundleVersion,
        }),
        ...(serviceEnv.serviceOrigin !== undefined && {
          serviceOrigin: serviceEnv.serviceOrigin,
        }),
        installedAt: new Date().toISOString(),
      });

      return { metro, rebuildDecision };
    },
  });
  const { metro, rebuildDecision } = ownership.result;
  const { identity, lease, releaseCommand } = ownership;

  console.log("");
  console.log("Sigo Mobile is running:");
  console.log(`  Device:   ${formatTargetSummary(target)}`);
  console.log(`  Checkout: ${repositoryRoot}`);
  console.log(
    `  Metro:    http://${metro.host}:${metro.port} (${metro.reused ? "reused" : args.detach ? "detached" : "attached"})`,
  );
  if (metro.logPath) console.log(`  Log:      ${metro.logPath}`);
  console.log(`  Service:  ${serviceEnv.serviceOrigin ?? "(unset)"}`);
  if (lease.claimed) {
    console.log(
      `  Session:  ${identity.session} (${lease.reused ? "reused" : "claimed"}; left open for manual handoff)`,
    );
    console.log(`  Close:    ${releaseCommand}`);
    console.log(
      "            Shared device lock is released automatically on exit; run Close before verify-mobile or another agent takes this device.",
    );
  } else if (isPhysicalIosTarget(target)) {
    console.log(
      "  Ownership: physical iPhone keeps the devicectl launch path; no agent-device session was opened.",
    );
  }

  return {
    target,
    metro,
    ...(serviceEnv.serviceOrigin !== undefined && { serviceOrigin: serviceEnv.serviceOrigin }),
    rebuilt: rebuildDecision.rebuild,
    rebuildReason: rebuildDecision.reason,
    ...(lease.claimed && releaseCommand !== undefined
      ? { agentDeviceSession: identity.session, releaseCommand }
      : {}),
  };
}
