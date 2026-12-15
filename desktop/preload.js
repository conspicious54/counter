"use strict";
// Exposes only what the page needs to know it is inside the Mac app.
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("counterDesktop", {
  platform: process.platform,
  retry: () => ipcRenderer.send("counter-retry"),
});
