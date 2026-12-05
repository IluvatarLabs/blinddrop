// The whole privileged surface the owner page gets. CommonJS, because a
// sandboxed preload cannot be an ES module.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("desktop", {
  platform: process.platform,
  /** @param {"open" | "create" | "backup"} kind */
  chooseVault: kind => ipcRenderer.invoke("desktop:choose-vault", kind),
  /** @param {"backup" | "restore"} kind */
  chooseSetupFolder: kind => ipcRenderer.invoke("desktop:choose-setup-folder", kind),
  /** @param {File} file */
  pathForFile: file => webUtils.getPathForFile(file),
  /** @param {string} path */
  revealPath: path => ipcRenderer.invoke("desktop:reveal-path", path),
  /** @param {string} path */
  trashPath: path => ipcRenderer.invoke("desktop:trash-path", path),
  /** @param {string} name */
  setScreen: name => ipcRenderer.invoke("desktop:set-screen", name),
  /** @param {string} [tab] */
  openSettings: tab => ipcRenderer.invoke("desktop:open-settings", tab),
  /** @param {string} name */
  sendMainCommand: name => ipcRenderer.invoke("desktop:send-main-command", name),
  /** @param {(name: string, detail?: unknown) => void} callback */
  onCommand: callback => {
    ipcRenderer.on("command", (_event, name, detail) => callback(name, detail));
  },
  /** @param {{ appearance: "system" | "light" | "dark", openAtLogin: boolean, showDockIcon: boolean, lockOnSleep: boolean, lockOnScreenLock: boolean, idleLockMinutes: 0 | 1 | 5 | 15 | 30 | 60, sessionPort: number }} settings */
  applySettings: settings => ipcRenderer.invoke("desktop:apply-settings", settings),
  /** Each managed host's status under its id, `hosts` in display order, and `manual`, the app's own MCP server entry. */
  getIntegrations: () => ipcRenderer.invoke("desktop:get-integrations"),
  /** @param {{ host: string, action: "install" | "update" | "remove" }} input `host` is an id from `getIntegrations().hosts`. */
  manageIntegration: input => ipcRenderer.invoke("desktop:manage-integration", input),
  /**
   * Touch ID or Without asking unlock of one vault; resolves to a status code.
   * @param {string} name
   * @param {boolean} owner The owner asked; otherwise only the outcome of the app's own attempt for an agent.
   */
  quickUnlock: (name, owner) => ipcRenderer.invoke("desktop:quick-unlock", name, owner),
  /**
   * @param {string} name
   * @param {"passphrase" | "touch-id" | "without-asking"} mode
   */
  setUnlockMode: (name, mode) => ipcRenderer.invoke("desktop:set-unlock-mode", name, mode),
  unlockAvailability: () => ipcRenderer.invoke("desktop:unlock-availability"),
});
