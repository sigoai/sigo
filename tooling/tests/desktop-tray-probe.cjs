// Preloaded into the Electron main process via `-r` by the desktop fixture (before the desktop entrypoint):
// - Records the most recently set tray menu so tests can read the status line and click menu items via `globalThis.sigoTrayMenu`, leaving the native tray intact.
// - Counts main-process forks of the Host daemon utility process (`globalThis.sigoUtilityForks`) to verify desktop does not compete for the lock when CLI Host daemon is running first.
const { safeStorage, Tray, utilityProcess } = require("electron");

// Headless Linux has no keyring. Enable Electron's basic backend for the isolated test profile.
if (process.platform === "linux") safeStorage.setUsePlainTextEncryption(true);

const setContextMenu = Tray.prototype.setContextMenu;
Tray.prototype.setContextMenu = function (menu) {
  globalThis.sigoTrayMenu = menu;
  return setContextMenu.call(this, menu);
};

globalThis.sigoUtilityForks = 0;
const fork = utilityProcess.fork;
utilityProcess.fork = function (...args) {
  if (args[2]?.serviceName === "Sigo Host daemon") globalThis.sigoUtilityForks++;
  return fork.apply(this, args);
};
