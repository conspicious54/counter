"use strict";
// CalCounter for Mac: a desktop window for the same CalCounter web app the iPhone
// shell loads. No API keys live here; the web app's server routes keep them.
const {
  app,
  BrowserWindow,
  Menu,
  ipcMain,
  nativeTheme,
  screen,
  session,
  shell,
  systemPreferences,
} = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { startBridge } = require("./bridge");

const DEFAULT_URL = "https://dumbcount.netlify.app/";
const SCALE_NAME = "Etekcity Nutrition Scale";
const BLUETOOTH_TIMEOUT_MS = 30000;

// COUNTER_URL lets development point the shell at a local server. Only HTTPS,
// or plain HTTP on this machine, is accepted.
function resolveAppUrl() {
  const raw = process.env.COUNTER_URL;
  if (!raw) return new URL(DEFAULT_URL);
  try {
    const url = new URL(raw);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol === "https:" || (url.protocol === "http:" && local)) return url;
  } catch {
    /* fall through */
  }
  console.warn(`Ignoring COUNTER_URL ${raw}: use https, or http on localhost.`);
  return new URL(DEFAULT_URL);
}
const APP_URL = resolveAppUrl();
const APP_ORIGIN = APP_URL.origin;

function isAppUrl(value) {
  try {
    return new URL(value).origin === APP_ORIGIN;
  } catch {
    return false;
  }
}
function openExternal(value) {
  try {
    const url = new URL(value);
    if (["https:", "http:", "mailto:"].includes(url.protocol)) void shell.openExternal(url.href);
  } catch {
    /* ignore malformed links */
  }
}

// ---- Window size and position are remembered between launches.
const statePath = () => path.join(app.getPath("userData"), "window-state.json");
function readWindowState() {
  const fallback = { width: 1280, height: 860 };
  try {
    const saved = JSON.parse(fs.readFileSync(statePath(), "utf8"));
    if (![saved.x, saved.y, saved.width, saved.height].every(Number.isFinite)) return fallback;
    const visible = screen.getAllDisplays().some(({ workArea: a }) => {
      return (
        saved.x < a.x + a.width - 80 &&
        saved.x + saved.width > a.x + 80 &&
        saved.y < a.y + a.height - 40 &&
        saved.y >= a.y - 40
      );
    });
    return visible ? saved : fallback;
  } catch {
    return fallback;
  }
}
function writeWindowState(win) {
  try {
    const bounds = win.getNormalBounds();
    fs.writeFileSync(statePath(), JSON.stringify(bounds));
  } catch {
    /* losing the window position is harmless */
  }
}

// Small layout adjustments that only make sense inside a native window:
// the header becomes the window's drag area and clears the traffic lights.
const SHELL_CSS = `
  .topbar { -webkit-app-region: drag; user-select: none; }
  .topbar a, .topbar button, .topbar input, .topbar select { -webkit-app-region: no-drag; }
  /* Keep the logo clear of the window buttons, which sit in line with it. */
  @media (min-width: 1100px) {
    .topbar { padding-left: max(0px, calc(40px - max(0px, (100vw - 1280px) / 2))); }
  }
`;

let win = null;
let bluetoothRequest = null;

function finishBluetooth(deviceId) {
  if (!bluetoothRequest) return;
  clearTimeout(bluetoothRequest.timer);
  const { callback } = bluetoothRequest;
  bluetoothRequest = null;
  callback(deviceId);
}

function createWindow() {
  if (win && !win.isDestroyed()) return;
  const state = readWindowState();
  win = new BrowserWindow({
    ...state,
    minWidth: 960,
    minHeight: 640,
    title: "CalCounter",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 22, y: 35 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#161d18" : "#f8f9f6",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });
  const contents = win.webContents;
  win.once("ready-to-show", () => win.show());
  win.on("close", () => writeWindowState(win));
  win.on("closed", () => {
    finishBluetooth("");
    win = null;
  });

  contents.on("dom-ready", () => {
    if (isAppUrl(contents.getURL())) void contents.insertCSS(SHELL_CSS).catch(() => {});
  });

  // Links to food databases and other sites open in the default browser.
  contents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    openExternal(url);
  });

  // With no connection and nothing cached yet, show a retry page instead of a blank window.
  contents.on("did-fail-load", (_event, code, _description, url, isMainFrame) => {
    if (!isMainFrame || code === -3 || !isAppUrl(url)) return;
    void win.loadFile(path.join(__dirname, "offline.html"));
  });

  // Web Bluetooth: Chromium already filters the list to the food scale the page
  // asked for, so connect to it as soon as it is found.
  contents.on("select-bluetooth-device", (event, devices, callback) => {
    event.preventDefault();
    if (!isAppUrl(contents.getURL())) return callback("");
    if (!bluetoothRequest) {
      bluetoothRequest = {
        callback,
        timer: setTimeout(() => finishBluetooth(""), BLUETOOTH_TIMEOUT_MS),
      };
    }
    const scale = devices.find((d) => d.deviceName === SCALE_NAME) || devices[0];
    if (scale) finishBluetooth(scale.deviceId);
  });

  void win.loadURL(APP_URL.href);
}

function configureSession() {
  const ses = session.defaultSession;
  ses.setUserAgent(`${ses.getUserAgent()} CalCounterDesktop/${app.getVersion()}`);
  const allowed = new Set(["media", "clipboard-sanitized-write", "fullscreen"]);
  ses.setPermissionCheckHandler((_contents, permission, origin) => {
    return allowed.has(permission) && isAppUrl(origin);
  });
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    const origin = details.requestingUrl || contents.getURL();
    if (!allowed.has(permission) || !isAppUrl(origin)) return callback(false);
    if (permission !== "media" || process.platform !== "darwin") return callback(true);
    // Ask macOS for camera/microphone access the first time the page needs it.
    const kinds = (details.mediaTypes || []).map((t) => (t === "video" ? "camera" : "microphone"));
    Promise.all(kinds.map((kind) => systemPreferences.askForMediaAccess(kind)))
      .then((answers) => callback(answers.every(Boolean)))
      .catch(() => callback(false));
  });
}

// ---- Claude Code's `calcounter` tool: run a food-log command inside the page.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function runBridge(request) {
  if (!win) createWindow();
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    const contents = win && !win.isDestroyed() ? win.webContents : null;
    if (contents && isAppUrl(contents.getURL()) && !contents.isLoading()) {
      const ready = await contents
        .executeJavaScript("typeof window.counterBridge === 'function'")
        .catch(() => false);
      if (ready) {
        // The request was parsed from JSON, so it is plain data; JSON is a valid JS literal.
        return contents.executeJavaScript(`window.counterBridge(${JSON.stringify(request)})`);
      }
    }
    await sleep(250);
  }
  return {
    ok: false,
    error:
      "CalCounter didn't finish loading. It may need an update of the website (the food bridge), or be offline. Check the CalCounter window.",
  };
}

// ---- One-time unlock: `npm run unlock` leaves a signed session for the site in session.json,
// which is moved into the app's cookie store here and then deleted.
async function applySavedSession() {
  const file = path.join(app.getPath("userData"), "session.json");
  let saved;
  try {
    saved = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return;
  }
  const expires = Number(String(saved.token || "").split(".")[0]);
  if (saved.origin !== APP_ORIGIN || !Number.isFinite(expires) || expires * 1000 < Date.now())
    return;
  try {
    await session.defaultSession.cookies.set({
      url: `${APP_ORIGIN}/`,
      name: "counter-session",
      value: saved.token,
      path: "/",
      httpOnly: true,
      secure: APP_URL.protocol === "https:",
      sameSite: "strict",
      expirationDate: expires,
    });
    await session.defaultSession.cookies.flushStore();
    fs.rmSync(file, { force: true });
  } catch (error) {
    console.warn("Could not apply the saved CalCounter session:", error.message);
  }
}

function runCommand(command) {
  if (!win) createWindow();
  if (win.isMinimized()) win.restore();
  win.focus();
  const contents = win.webContents;
  if (!isAppUrl(contents.getURL())) return;
  const script = `window.counterCommand ? window.counterCommand(${JSON.stringify(command)}) : false`;
  void contents.executeJavaScript(script).catch(() => {});
}

function buildMenu() {
  const command = (label, accelerator, name) => ({
    label,
    accelerator,
    click: () => runCommand(name),
  });
  const template = [
    {
      label: app.name,
      submenu: [
        { role: "about" },
        { type: "separator" },
        command("Settings…", "CmdOrCtrl+,", "settings"),
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "File",
      submenu: [
        command("Add Food", "CmdOrCtrl+N", "add"),
        command("Export Backup…", "CmdOrCtrl+Shift+E", "export"),
        { type: "separator" },
        { role: "close" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        command("Today", "CmdOrCtrl+1", "today"),
        command("History", "CmdOrCtrl+2", "history"),
        command("Previous Day", "CmdOrCtrl+Left", "previous-day"),
        command("Next Day", "CmdOrCtrl+Right", "next-day"),
        { type: "separator" },
        { role: "reload" },
        ...(app.isPackaged ? [] : [{ role: "toggleDevTools" }]),
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!win) return createWindow();
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  ipcMain.on("counter-retry", (event) => {
    const frameUrl = event.senderFrame?.url || "";
    if (win && event.sender === win.webContents && frameUrl.startsWith("file:")) {
      void win.loadURL(APP_URL.href);
    }
  });
  app.whenReady().then(() => {
    app.setAboutPanelOptions({
      applicationName: "CalCounter",
      applicationVersion: app.getVersion(),
      copyright: "Speak, scan, or type.",
    });
    configureSession();
    buildMenu();
    const stopBridge = startBridge({ userData: app.getPath("userData"), run: runBridge });
    app.on("will-quit", stopBridge);
    void applySavedSession().finally(createWindow);
    app.on("activate", () => {
      if (!win) createWindow();
    });
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
