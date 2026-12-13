// Quotes the saved image path as a shell argument for the target platform (ADR-0027); called before pasting over the data channel.

/** Uses shell-specific quoting rules for Windows paths only when the foreground shell is identified. */
export function terminalImagePathArgument(path: string, foreground?: string): string | undefined {
  if (path.length > 4096 || /\p{Cc}/u.test(path)) return;
  if (path.startsWith("/")) return `'${path.replaceAll("'", "'\\''")}'`;
  if (!(/^[a-z]:\\/i.test(path) || path.startsWith("\\\\")) || path.includes('"')) return;
  const shell = foreground?.toLowerCase().replace(/\.exe$/u, "");
  if (shell === "powershell" || shell === "pwsh") return `'${path.replace(/['‘’‚‛]/gu, "$&$&")}'`;
  // cmd environment variable and delayed expansion depend on session settings; reject insertion if uncertain.
  if (/[%!]/u.test(path)) return;
  if (shell === "cmd" || !/[$`“”„‟]/u.test(path)) return `"${path}"`;
}
