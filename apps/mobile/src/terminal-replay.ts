// Core's synthesized attach paint starts with CAN + DECSTR. Its final mode
// restores Win32 input, followed by an optional application status report.
const attachStart = "\x18\x1b[!p";
const inputModeSet = "\x1b[?9001h";
const inputModeReset = "\x1b[?9001l";
const agentReport = "\x1b]7501;";
const maxReplayBytes = 16 * 1024 * 1024;

export function createTerminalReplay() {
  let buffered: string | undefined = "";
  let scanFrom = 0;
  return {
    receive(bytes: string): string | undefined {
      if (buffered === undefined) return bytes;
      buffered += bytes;
      if (buffered.length > maxReplayBytes)
        throw new Error("Terminal replay exceeds device limits.");
      if (attachStart.startsWith(buffered)) return undefined;
      if (buffered.startsWith(attachStart)) {
        const set = buffered.indexOf(inputModeSet, scanFrom);
        const reset = buffered.indexOf(inputModeReset, scanFrom);
        const mode = set === -1 || (reset !== -1 && reset < set) ? reset : set;
        if (mode === -1) {
          scanFrom = Math.max(0, buffered.length - inputModeSet.length);
          return undefined;
        }
        const tail = buffered.slice(mode + inputModeSet.length);
        if (
          tail !== "" &&
          (agentReport.startsWith(tail) ||
            (tail.startsWith(agentReport) && !tail.includes("\x07") && !tail.includes("\x1b\\")))
        ) {
          return undefined;
        }
      }
      const replay = buffered;
      buffered = undefined;
      return replay;
    },
  };
}
