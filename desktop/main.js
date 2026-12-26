"use strict";
// CalCounter for Mac: a menu bar dropdown with the same CalCounter web app the iPhone
// shell loads. No API keys live here; the web app's server routes keep them.
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  ipcMain,
  nativeImage,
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

// ---- The dropdown is phone-width, so the page uses its phone layout.
const PANEL = { width: 430, height: 820, gap: 6, margin: 8 };
const TRAY_ID = "7d1f4b0e-5c0a-4c57-9f0e-ca1c0a11e001";
// `open -g -a CalCounter --args --background` (the calcounter tool) starts without showing.
const BACKGROUND_FLAG = "--background";

const settingsPath = () => path.join(app.getPath("userData"), "menubar.json");
let settings = { keepOpen: false };
function readSettings() {
  try {
    settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsPath(), "utf8")) };
  } catch {
    /* first run */
  }
}
function saveSettings() {
  try {
    fs.writeFileSync(settingsPath(), JSON.stringify(settings));
  } catch {
    /* losing this preference is harmless */
  }
}

// True while the page is recording speech or scanning a barcode.
const CAPTURING = `!!document.querySelector('.voice-orbit.is-recording, .mic-button[aria-busy="true"], .scanner video')`;
// Finish the recording (what was said is still transcribed) and turn the camera off,
// leaving the rest of the food being added as it was.
const END_CAPTURE = `
  document.querySelector('.voice-orbit.is-recording .mic-button')?.click();
  if (document.querySelector('.scanner video'))
    document.querySelector('.scan-mode-toggle [aria-pressed="true"]')?.click();
  true`;

let tray = null;
let quitting = false;
let permissionPrompts = 0;
let win = null;
let bluetoothRequest = null;

function finishBluetooth(deviceId) {
  if (!bluetoothRequest) return;
  clearTimeout(bluetoothRequest.timer);
  const { callback } = bluetoothRequest;
  bluetoothRequest = null;
  callback(deviceId);
}

function panelBounds() {
  // Each display has its own menu bar, but macOS reports the icon's position on only one of
  // them, so on the others line up with the pointer that just clicked it.
  const icon = tray.getBounds();
  const cursor = screen.getCursorScreenPoint();
  const under = screen.getDisplayNearestPoint(cursor);
  const inMenuBar = cursor.y < under.workArea.y;
  const display = inMenuBar ? under : screen.getDisplayMatching(icon);
  const { x, y, width, height } = display.workArea;
  const iconCenter = icon.x + icon.width / 2;
  const center =
    iconCenter > x && iconCenter < x + width ? iconCenter : inMenuBar ? cursor.x : x + width;
  const left = Math.round(center - PANEL.width / 2);
  return {
    x: Math.max(x + PANEL.margin, Math.min(left, x + width - PANEL.width - PANEL.margin)),
    y: y + PANEL.gap,
    width: PANEL.width,
    height: Math.min(PANEL.height, height - PANEL.gap - PANEL.margin),
  };
}

function showPanel() {
  if (!win) createWindow();
  if (!win.isVisible()) win.setBounds(panelBounds());
  app.show();
  win.show();
  app.focus({ steal: true });
  win.focus();
}

function hidePanel() {
  if (!win || !win.isVisible()) return;
  const contents = win.webContents;
  if (isAppUrl(contents.getURL())) void contents.executeJavaScript(END_CAPTURE).catch(() => {});
  win.hide();
  // Give the keyboard back to the app that was in front.
  if (app.isActive()) app.hide();
}

// Clicking into another app closes the dropdown, unless a macOS permission prompt is what took
// over, or something is being recorded or scanned.
async function onClickAway() {
  if (!win || !win.isVisible() || settings.keepOpen || permissionPrompts || bluetoothRequest)
    return;
  const contents = win.webContents;
  const capturing =
    isAppUrl(contents.getURL()) && (await contents.executeJavaScript(CAPTURING).catch(() => false));
  if (!capturing && !app.isActive()) hidePanel();
}

function createTray() {
  // Without a saved position macOS adds new icons at the far left, behind the notch.
  const positionKey = `NSStatusItem Preferred Position ${TRAY_ID}`;
  if (!settings.placed) {
    systemPreferences.setUserDefault(positionKey, "float", 420);
    settings.placed = true;
    saveSettings();
  }
  const image = nativeImage.createFromPath(path.join(__dirname, "tray", "iconTemplate.png"));
  image.setTemplateImage(true);
  tray = new Tray(image, TRAY_ID);
  tray.setToolTip("CalCounter");
  tray.setIgnoreDoubleClickEvents(true);
  tray.on("click", () => {
    if (win?.isVisible()) hidePanel();
    else showPanel();
  });
  tray.on("right-click", () => tray.popUpContextMenu(trayMenu()));
}

function trayMenu() {
  return Menu.buildFromTemplate([
    { label: "Open CalCounter", click: () => showPanel() },
    { label: "Add Food", click: () => runCommand("add") },
    { label: "Log Caffeine", click: () => runCommand("caffeine") },
    { type: "separator" },
    {
      label: "Keep Open When I Click Away",
      type: "checkbox",
      checked: settings.keepOpen,
      click: (item) => {
        settings.keepOpen = item.checked;
        saveSettings();
      },
    },
    {
      label: "Start at Login",
      type: "checkbox",
      checked: app.getLoginItemSettings().openAtLogin,
      enabled: app.isPackaged,
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }),
    },
    { type: "separator" },
    { label: "Quit CalCounter", click: () => app.quit() },
  ]);
}

function createWindow() {
  if (win && !win.isDestroyed()) return;
  win = new BrowserWindow({
    ...panelBounds(),
    title: "CalCounter",
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hiddenInMissionControl: true,
    alwaysOnTop: true,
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
  // Drop down over whatever is in front, including full-screen apps and other desktops.
  win.setVisibleOnAllWorkspaces(true, {
    visibleOnFullScreen: true,
    skipTransformProcessType: true,
  });
  const contents = win.webContents;
  // ⌘W hides the dropdown; it stays loaded so it reopens instantly with nothing lost.
  win.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    hidePanel();
  });
  win.on("closed", () => {
    finishBluetooth("");
    win = null;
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
    permissionPrompts += 1;
    Promise.all(kinds.map((kind) => systemPreferences.askForMediaAccess(kind)))
      .then((answers) => callback(answers.every(Boolean)))
      .catch(() => callback(false))
      .finally(() => {
        permissionPrompts -= 1;
        if (win?.isVisible() && !app.isActive()) app.focus({ steal: true });
      });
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
      "CalCounter didn't finish loading. It may need an update of the website (the food bridge), or be offline. Open CalCounter from the menu bar to check.",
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
  showPanel();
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
        command("Log Caffeine", "CmdOrCtrl+K", "caffeine"),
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
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    if (app.isReady() && !argv.includes(BACKGROUND_FLAG)) showPanel();
  });
  app.on("before-quit", () => {
    quitting = true;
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
    app.dock?.hide();
    readSettings();
    configureSession();
    buildMenu();
    createTray();
    const stopBridge = startBridge({ userData: app.getPath("userData"), run: runBridge });
    app.on("will-quit", stopBridge);
    const quiet =
      process.argv.includes(BACKGROUND_FLAG) || app.getLoginItemSettings().wasOpenedAtLogin;
    void applySavedSession().finally(() => {
      createWindow();
      if (!quiet) win.once("ready-to-show", () => showPanel());
      // Opening CalCounter again from Applications or Spotlight drops it down.
      app.on("activate", () => showPanel());
      app.on("did-resign-active", () => void onClickAway());
    });
  });
  // Stay in the menu bar with no window open.
  app.on("window-all-closed", () => {});
}
