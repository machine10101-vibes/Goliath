'use strict';
const path = require('node:path');
const { app, BrowserWindow, dialog, net, protocol, session, shell } = require('electron');
const { createSiteHandler, localRequestHeaders, localResponseHeaders } = require('./site');

const SCHEME = 'goliath';
const HOME = SCHEME + '://app/index.html';
const UPDATE_CHECK_MS = 4 * 60 * 60 * 1000;
const ALLOWED_PERMISSIONS = new Set([
  'media',
  'audioCapture',
  'clipboard-read',
  'clipboard-sanitized-write',
  'notifications',
  'fullscreen',
  'speaker-selection'
]);

protocol.registerSchemesAsPrivileged([
  {
    scheme: SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true }
  }
]);

/* The page reads this to know it is inside the Windows app (see dashboard.js). */
app.userAgentFallback = app.userAgentFallback + ' GoliathDesktop/' + app.getVersion();

let win = null;

function isExternal(url) {
  return /^(https?|mailto):/i.test(url);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 380,
    minHeight: 560,
    backgroundColor: '#05080f',
    title: 'Goliath',
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      /*
       * Goliath talks straight to Ollama, LM Studio, phones on the network and the cloud
       * providers. In a browser each of those needs CORS set up; the app lets the page
       * reach them without it, and lets it call plain-http servers on the local network.
       */
      webSecurity: false,
      allowRunningInsecureContent: true
    }
  });
  win.removeMenu();
  win.once('ready-to-show', () => win.show());

  const contents = win.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    if (isExternal(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (url.startsWith(SCHEME + '://')) return;
    event.preventDefault();
    if (isExternal(url)) shell.openExternal(url);
  });
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const key = input.key.toLowerCase();
    if (key === 'f5' || (input.control && key === 'r')) {
      event.preventDefault();
      contents.reloadIgnoringCache();
    } else if (key === 'f12' || (input.control && input.shift && key === 'i')) {
      event.preventDefault();
      contents.toggleDevTools();
    } else if (key === 'f11') {
      event.preventDefault();
      win.setFullScreen(!win.isFullScreen());
    }
  });
  win.on('closed', () => {
    win = null;
  });
  win.loadURL(HOME);
}

function setUpUpdates() {
  if (!app.isPackaged) return;
  let autoUpdater;
  try {
    ({ autoUpdater } = require('electron-updater'));
  } catch {
    return;
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  let asked = false;
  autoUpdater.on('update-downloaded', async (info) => {
    if (asked) return;
    asked = true;
    const options = {
      type: 'info',
      buttons: ['Restart now', 'Later'],
      defaultId: 0,
      cancelId: 1,
      title: 'Goliath update',
      message: 'Goliath ' + info.version + ' is ready.',
      detail: 'Restart to finish the update. If you choose Later, it installs the next time you close Goliath.'
    };
    const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
    if (response === 0) autoUpdater.quitAndInstall(true, true);
  });
  autoUpdater.on('error', () => {
    /* No connection or no release yet: the next check tries again. */
  });
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  check();
  setInterval(check, UPDATE_CHECK_MS);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.whenReady().then(() => {
    protocol.handle(
      SCHEME,
      createSiteHandler({
        fetch: (url, options) => net.fetch(url, options),
        cacheDir: path.join(app.getPath('userData'), 'www'),
        seedDir: path.join(__dirname, 'seed')
      })
    );
    const ses = session.defaultSession;
    ses.setPermissionRequestHandler((_contents, permission, callback) => {
      callback(ALLOWED_PERMISSIONS.has(permission));
    });
    ses.setPermissionCheckHandler((_contents, permission) => ALLOWED_PERMISSIONS.has(permission));
    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      callback(localRequestHeaders(details));
    });
    ses.webRequest.onHeadersReceived((details, callback) => {
      callback(localResponseHeaders(details));
    });
    createWindow();
    setUpUpdates();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
