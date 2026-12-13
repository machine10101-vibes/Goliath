'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, dialog, ipcMain, net, protocol, session, shell } = require('electron');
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

/*
 * One-click Ollama: download the official Windows installer from Ollama's GitHub releases and start it.
 * The address is fixed here; the page can only ask for the install, not choose what runs.
 */
const OLLAMA_SETUP = 'https://github.com/ollama/ollama/releases/latest/download/OllamaSetup.exe';
let ollamaInstall = null;

async function downloadOllama(sender) {
  const file = path.join(app.getPath('temp'), 'OllamaSetup.exe');
  const partial = file + '.part';
  const response = await net.fetch(OLLAMA_SETUP, { redirect: 'follow', cache: 'no-store' });
  if (!response.ok || !response.body) throw new Error('The Ollama download failed (HTTP ' + response.status + ').');
  const total = Number(response.headers.get('content-length')) || 0;
  const handle = await fs.promises.open(partial, 'w');
  let done = 0;
  let lastSent = 0;
  try {
    const reader = response.body.getReader();
    for (;;) {
      const { value, done: finished } = await reader.read();
      if (finished) break;
      await handle.write(value);
      done += value.byteLength;
      const now = Date.now();
      if (now - lastSent > 250 && !sender.isDestroyed()) {
        lastSent = now;
        sender.send('ollama:progress', { done, total, percent: total ? Math.floor(done * 100 / total) : -1 });
      }
    }
  } finally {
    await handle.close();
  }
  if (total && done !== total) throw new Error('The Ollama download was cut short. Try again.');
  await fs.promises.rm(file, { force: true });
  await fs.promises.rename(partial, file);
  if (!sender.isDestroyed()) sender.send('ollama:progress', { done, total, percent: 100 });
  return file;
}

function setUpOllamaInstall() {
  ipcMain.handle('ollama:install', async (event) => {
    if (!String(event.senderFrame?.url || '').startsWith(SCHEME + '://')) return { ok: false, error: 'Not allowed.' };
    if (process.platform !== 'win32') {
      await shell.openExternal('https://ollama.com/download');
      return { ok: true, opened: 'page' };
    }
    if (!ollamaInstall) {
      ollamaInstall = (async () => {
        try {
          const file = await downloadOllama(event.sender);
          const problem = await shell.openPath(file);
          return problem ? { ok: false, error: 'Could not start the Ollama installer: ' + problem } : { ok: true, opened: 'installer' };
        } catch (error) {
          return { ok: false, error: error?.message || String(error) };
        } finally {
          ollamaInstall = null;
        }
      })();
    }
    return ollamaInstall;
  });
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
    setUpOllamaInstall();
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
