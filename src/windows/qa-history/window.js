const path = require("path");
const { BrowserWindow } = require("electron");

function createQaHistoryWindow({
  app,
  screen,
  hideFromScreenCapture = true,
  initialOpacity = 1,
  initialClickThrough = false,
  autoShow = true,
  onClosed,
}) {
  console.log("Creating stealth Q&A History companion window...");
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  const windowWidth = Math.min(680, width - 40);
  const windowHeight = Math.min(640, height - 60);

  // Position on the right side of the screen by default
  const x = Math.max(20, width - windowWidth - 20);
  const y = 50;

  const appIconPath = path.join(__dirname, "../../../assets/chrome.ico");

  const qaWindow = new BrowserWindow({
    width: windowWidth,
    height: windowHeight,
    minWidth: 420,
    minHeight: 320,
    maxWidth: width,
    maxHeight: height,
    x,
    y,
    title: "",
    icon: appIconPath,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    closable: true,
    focusable: false,
    show: false,
    opacity: Number.isFinite(initialOpacity) ? initialOpacity : 1,
    type: "toolbar",
    acceptFirstMouse: true,
    disableAutoHideCursor: true,
    enableLargerThanScreen: false,
    hasShadow: false,
    thickFrame: false,
    titleBarStyle: "hidden",
    backgroundColor: "#00000000",
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, "preload.js"),
      backgroundThrottling: false,
      offscreen: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      enableRemoteModule: false,
      sandbox: true,
    },
  });

  const htmlPath = path.join(__dirname, "renderer.html");
  qaWindow.loadFile(htmlPath);

  // Apply OS stealth properties: keep QA at 'floating' level (below mainWindow's 'pop-up-menu')
  // so it appears above normal apps without blocking mainWindow from coming to the foreground
  if (process.platform === "darwin") {
    qaWindow.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    qaWindow.setAlwaysOnTop(true, 'floating');
    if (app && app.dock) {
      app.dock.hide();
    }
    qaWindow.setHiddenInMissionControl(true);
  } else if (process.platform === "win32") {
    console.log(
      "Applying Windows application & stealth settings to Q&A window",
    );
    qaWindow.setSkipTaskbar(true);
    qaWindow.setAlwaysOnTop(true, 'floating');
    qaWindow.setAppDetails({
      appId: "com.microsoft.windows.utility",
      appIconPath,
      relaunchCommand: "",
      relaunchDisplayName: "",
    });
  }

  // WDA_EXCLUDEFROMCAPTURE: excluded from most window/screen capture (Zoom, Meet, Teams, Discord, OBS window capture); not every capture path
  qaWindow.setContentProtection(true);

  // Display stealthily without stealing focus from interviewer's meeting
  qaWindow.once("ready-to-show", () => {
    if (autoShow) {
      qaWindow.showInactive();
    }
    if (initialClickThrough) {
      try {
        qaWindow.setIgnoreMouseEvents(true, { forward: true });
        if (qaWindow.webContents && !qaWindow.webContents.isDestroyed()) {
          qaWindow.webContents.send("set-click-through-mode", true);
        }
      } catch (err) {}
    }
    console.log(`Q&A History companion window ready (autoShow=${autoShow})`);
  });

  qaWindow.on("blur", () => {
    try {
      if (
        !qaWindow.isDestroyed() &&
        typeof qaWindow.setFocusable === "function"
      ) {
        qaWindow.setFocusable(false);
      }
    } catch (_) {}
  });

  qaWindow.on("closed", () => {
    if (typeof onClosed === "function") {
      onClosed();
    }
  });

  return qaWindow;
}

module.exports = {
  createQaHistoryWindow,
};
