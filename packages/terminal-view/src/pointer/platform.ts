/** On macOS (including iPad with an external keyboard), Cmd is the modifier to open links, and Ctrl + left-click equals right-click. */
export function isMacPlatform(): boolean {
  return /^(Mac|iPhone|iPad)/.test(navigator.platform);
}
