const { app, BrowserWindow, Menu, session, shell } = require("electron");
const path = require("node:path");
const { fileURLToPath } = require("node:url");

const APP_NAME = "Evergrace Clinic";
const APP_ID = "com.webstudio880.evergrace";
const APP_URL = "https://ever-grace.webstudio880.workers.dev/";
const APP_ORIGIN = new URL(APP_URL).origin;
const SESSION_PARTITION = "persist:evergrace";
const OFFLINE_FILE = path.join(__dirname, "offline.html");
const ICON_FILE = path.join(__dirname, "assets", "icon.ico");

app.setName(APP_NAME);
app.setAppUserModelId(APP_ID);
app.setPath("userData", path.join(app.getPath("appData"), APP_NAME));

let mainWindow = null;

function parseUrl(rawUrl) {
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

function isInternalUrl(rawUrl) {
  const parsedUrl = parseUrl(rawUrl);
  return parsedUrl !== null && parsedUrl.origin === APP_ORIGIN;
}

function isInternalBlobUrl(rawUrl) {
  if (!rawUrl.startsWith("blob:")) {
    return false;
  }

  const source = parseUrl(rawUrl.slice(5));
  return source !== null && source.origin === APP_ORIGIN;
}

function isOfflineUrl(rawUrl) {
  const parsedUrl = parseUrl(rawUrl);
  if (parsedUrl === null || parsedUrl.protocol !== "file:") {
    return false;
  }

  try {
    return path.resolve(fileURLToPath(parsedUrl)).toLowerCase() === path.resolve(OFFLINE_FILE).toLowerCase();
  } catch {
    return false;
  }
}

function isBlankUrl(rawUrl) {
  return rawUrl === "about:blank";
}

function isExternalUrl(rawUrl) {
  const parsedUrl = parseUrl(rawUrl);
  if (parsedUrl === null) {
    return false;
  }

  if (["mailto:", "tel:", "whatsapp:"].includes(parsedUrl.protocol)) {
    return true;
  }

  return parsedUrl.protocol === "https:" && parsedUrl.origin !== APP_ORIGIN;
}

function openExternal(rawUrl) {
  void shell.openExternal(rawUrl).catch((error) => {
    console.error("Unable to open external link:", error);
  });
}

function childWindowOptions() {
  return {
    show: true,
    width: 1100,
    height: 800,
    minWidth: 700,
    minHeight: 500,
    autoHideMenuBar: true,
    title: APP_NAME,
    icon: ICON_FILE,
    backgroundColor: "#F7F2EC",
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      plugins: true,
      partition: SESSION_PARTITION,
    },
  };
}

function handleNavigation(event, rawUrl, win) {
  if (isInternalUrl(rawUrl) || isInternalBlobUrl(rawUrl)) {
    if (win === mainWindow) {
      win.showingOffline = false;
    }
    return;
  }

  if (isOfflineUrl(rawUrl)) {
    return;
  }

  event.preventDefault();

  if (isExternalUrl(rawUrl)) {
    openExternal(rawUrl);
  }
}

function secureWindow(win, isMainWindow) {
  win.removeMenu();
  win.setMenuBarVisibility(false);
  win.on("page-title-updated", (event) => {
    event.preventDefault();
    win.setTitle(APP_NAME);
  });

  const { webContents } = win;

  webContents.on("will-navigate", (event, rawUrl) => {
    handleNavigation(event, rawUrl, win);
  });

  webContents.on("will-redirect", (event, rawUrl) => {
    handleNavigation(event, rawUrl, win);
  });

  webContents.on("will-attach-webview", (event) => {
    event.preventDefault();
  });

  webContents.setWindowOpenHandler(({ url }) => {
    if (isBlankUrl(url) || isInternalUrl(url) || isInternalBlobUrl(url)) {
      return { action: "allow", overrideBrowserWindowOptions: childWindowOptions() };
    }

    if (isExternalUrl(url)) {
      openExternal(url);
    }

    return { action: "deny" };
  });

  webContents.on("did-create-window", (childWindow) => {
    secureWindow(childWindow, false);
  });

  if (isMainWindow) {
    webContents.on("did-fail-load", (_event, errorCode, _errorDescription, validatedUrl, isMainFrame) => {
      if (!isMainFrame || errorCode === -3 || isOfflineUrl(validatedUrl)) {
        return;
      }

      showOffline();
    });
  }
}

function showOffline() {
  if (mainWindow === null || mainWindow.isDestroyed() || mainWindow.showingOffline) {
    return;
  }

  mainWindow.showingOffline = true;
  void mainWindow.loadFile(OFFLINE_FILE).catch((error) => {
    mainWindow.showingOffline = false;
    console.error("Unable to load offline screen:", error);
  });
}

function createMainWindow() {
  const win = new BrowserWindow({
    show: false,
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: APP_NAME,
    icon: ICON_FILE,
    autoHideMenuBar: true,
    backgroundColor: "#F7F2EC",
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      plugins: true,
      partition: SESSION_PARTITION,
    },
  });

  win.showingOffline = false;
  mainWindow = win;
  secureWindow(win, true);

  win.once("ready-to-show", () => {
    if (!win.isDestroyed()) {
      win.maximize();
      win.show();
    }
  });

  win.on("closed", () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  void win.loadURL(APP_URL).catch(() => {
    showOffline();
  });
}

function focusMainWindow() {
  if (mainWindow === null || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }

  mainWindow.show();
  mainWindow.focus();
}

function configureDownloads() {
  const persistentSession = session.fromPartition(SESSION_PARTITION);

  persistentSession.on("will-download", (_event, item) => {
    const filename = item.getFilename() || "download";
    const filters = [];

    if (filename.toLowerCase().endsWith(".pdf")) {
      filters.push({ name: "PDF Document", extensions: ["pdf"] });
    }

    filters.push({ name: "All Files", extensions: ["*"] });

    item.setSaveDialogOptions({
      title: "Save File",
      defaultPath: path.join(app.getPath("downloads"), filename),
      filters,
    });
  });
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    focusMainWindow();
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    configureDownloads();
    createMainWindow();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
      } else {
        focusMainWindow();
      }
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });
}
