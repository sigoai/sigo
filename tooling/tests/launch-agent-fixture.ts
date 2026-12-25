import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

function xmlEscape(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** Writes the LaunchAgent `sigo daemon install` renders, so install keeps it without a release signature. */
export function writeTestLaunchAgent(options: {
  home: string;
  stateDirectory: string;
  label: string;
  serviceOrigin: string;
}): string {
  const launcher = join(options.home, ".sigo-host", "runtime", "current", "sigo");
  const agentsDir = join(options.home, "Library", "LaunchAgents");
  const logFile = join(options.stateDirectory, "logs", `${options.label}.log`);
  mkdirSync(agentsDir, { recursive: true, mode: 0o700 });
  mkdirSync(dirname(logFile), { recursive: true, mode: 0o700 });
  const definition = join(agentsDir, `${options.label}.plist`);
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
<key>Label</key><string>${xmlEscape(options.label)}</string>
<key>AssociatedBundleIdentifiers</key><array><string>sh.sigo.desktop</string></array>
<key>ProgramArguments</key><array><string>${xmlEscape(launcher)}</string><string>daemon</string><string>run</string></array>
<key>ProcessType</key><string>Interactive</string>
<key>RunAtLoad</key><true/>
<key>ExitTimeOut</key><integer>10</integer>
<key>ThrottleInterval</key><integer>10</integer>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>EnvironmentVariables</key><dict>
<key>HOME</key><string>${xmlEscape(options.home)}</string>
<key>SIGO_STATE_DIR</key><string>${xmlEscape(options.stateDirectory)}</string>
<key>SIGO_SERVICE_ORIGIN</key><string>${xmlEscape(options.serviceOrigin)}</string>
<key>SIGO_DAEMON_MANAGED</key><string>1</string>
</dict>
<key>StandardOutPath</key><string>${xmlEscape(logFile)}</string>
<key>StandardErrorPath</key><string>${xmlEscape(logFile)}</string>
</dict>
</plist>
`;
  writeFileSync(definition, plist, { mode: 0o600 });
  return definition;
}
