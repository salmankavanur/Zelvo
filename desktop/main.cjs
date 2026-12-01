// Zelvo desktop (Windows/macOS/Linux) — wraps the shared web client in Electron.
const { app, BrowserWindow, Menu, Tray, nativeImage, session, shell } = require('electron');
const path = require('node:path');

const APP_NAME = 'Zelvo';
let win = null;
let tray = null;
let quitting = false;

if (!app.requestSingleInstanceLock()) app.quit();
app.setAppUserModelId('com.zelvo.desktop');

function createWindow() {
  win = new BrowserWindow({
    icon: path.join(__dirname, 'icon.png'),
    width: 420,
    height: 780,
    minWidth: 360,
    minHeight: 600,
    title: APP_NAME,
    autoHideMenuBar: true,
    backgroundColor: '#0b1220',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  win.loadFile(path.join(__dirname, 'web', 'index.html'));

  // Open external links in the browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) e.preventDefault();
  });

  // Closing the window keeps the app running in the tray so incoming calls still ring.
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'tray.png')));
  tray.setToolTip(APP_NAME);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Open ${APP_NAME}`, click: () => { win.show(); win.focus(); } },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', () => { win.show(); win.focus(); });
}

app.whenReady().then(() => {
  // Allow microphone/camera and notifications for the app's own pages only.
  const allowed = new Set(['media', 'notifications', 'speaker-selection']);
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => {
    cb(allowed.has(permission) && wc.getURL().startsWith('file://'));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission) => allowed.has(permission));

  createWindow();
  createTray();
});

app.on('second-instance', () => { if (win) { win.show(); win.focus(); } });
app.on('before-quit', () => { quitting = true; });
app.on('activate', () => { if (win) win.show(); });
