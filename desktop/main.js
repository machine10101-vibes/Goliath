'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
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

/*
 * Models Ollama cannot pull by name (for example a Hugging Face repo that also holds split files):
 * download one GGUF file, hand it to the local Ollama as a blob, and create the model from it.
 * The page names a Hugging Face repo and file; the address is built here, and only a loopback Ollama is accepted.
 */
let modelImport = null;

function importTarget(request) {
  const repo = String(request?.repo || '');
  const file = String(request?.file || '');
  const tag = String(request?.tag || '');
  let base;
  try {
    base = new URL(String(request?.base || ''));
  } catch {
    return null;
  }
  const loopback = base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname);
  if (!loopback) return null;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
  if (!/^[\w.-]+(\/[\w.-]+)*\.gguf$/.test(file) || file.split('/').includes('..')) return null;
  if (!/^[a-z0-9._-]+:[a-z0-9._-]+$/i.test(tag)) return null;
  return {
    url: 'https://huggingface.co/' + repo + '/resolve/main/' + file.split('/').map(encodeURIComponent).join('/'),
    name: path.basename(file),
    tag,
    base: base.origin
  };
}

function sendImport(sender, progress) {
  if (!sender.isDestroyed()) sender.send('ollama:import-progress', progress);
}

function throttle(ms) {
  let last = 0;
  return () => {
    const now = Date.now();
    if (now - last < ms) return false;
    last = now;
    return true;
  };
}

/* Downloads to <file>.part and resumes from it when the last try stopped part way. */
async function downloadModelFile(target, file, sender, signal) {
  const partial = file + '.part';
  let have = 0;
  try {
    have = (await fs.promises.stat(partial)).size;
  } catch {
    have = 0;
  }
  const headers = have ? { Range: 'bytes=' + have + '-' } : {};
  const response = await net.fetch(target.url, { redirect: 'follow', cache: 'no-store', headers, signal });
  if (response.status === 416 && have) {
    await fs.promises.rename(partial, file);
    return;
  }
  if (!response.ok || !response.body) throw new Error('The model download failed (HTTP ' + response.status + ').');
  if (response.status !== 206) have = 0;
  const length = Number(response.headers.get('content-length')) || 0;
  const total = length ? have + length : 0;
  const handle = await fs.promises.open(partial, have ? 'a' : 'w');
  let done = have;
  const due = throttle(300);
  try {
    const reader = response.body.getReader();
    for (;;) {
      const { value, done: finished } = await reader.read();
      if (finished) break;
      await handle.write(value);
      done += value.byteLength;
      if (due()) sendImport(sender, { phase: 'download', done, total, percent: total ? Math.floor(done * 100 / total) : -1 });
    }
  } finally {
    await handle.close();
  }
  if (total && done !== total) throw new Error('The model download was cut short. Download again to resume.');
  await fs.promises.rename(partial, file);
}

async function hashFile(file, total, sender, signal) {
  const hash = crypto.createHash('sha256');
  let done = 0;
  const due = throttle(300);
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 4 * 1024 * 1024, signal })) {
    hash.update(chunk);
    done += chunk.length;
    if (due()) sendImport(sender, { phase: 'check', done, total, percent: Math.floor(done * 100 / total) });
  }
  return 'sha256:' + hash.digest('hex');
}

function ollamaRequest(base, method, route, { body, length, signal, onSent } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(route, base);
    const headers = length != null ? { 'Content-Length': length } : {};
    if (typeof body === 'string') {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(body);
    }
    const request = http.request(url, { method, headers, signal }, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (part) => { text += part; });
      response.on('end', () => resolve({ status: response.statusCode, text }));
      response.on('error', reject);
    });
    request.on('error', reject);
    if (body && typeof body !== 'string') {
      let sent = 0;
      body.on('data', (chunk) => {
        sent += chunk.length;
        onSent?.(sent);
      });
      body.on('error', (error) => request.destroy(error));
      body.pipe(request);
    } else {
      request.end(body);
    }
  });
}

async function importModel(target, sender, signal) {
  const dir = path.join(app.getPath('userData'), 'models');
  await fs.promises.mkdir(dir, { recursive: true });
  const file = path.join(dir, target.name);
  if (!fs.existsSync(file)) await downloadModelFile(target, file, sender, signal);
  const total = (await fs.promises.stat(file)).size;
  sendImport(sender, { phase: 'check', done: 0, total, percent: 0 });
  const digest = await hashFile(file, total, sender, signal);
  const known = await ollamaRequest(target.base, 'HEAD', '/api/blobs/' + digest, { signal });
  if (known.status !== 200) {
    const due = throttle(300);
    sendImport(sender, { phase: 'copy', done: 0, total, percent: 0 });
    const copied = await ollamaRequest(target.base, 'POST', '/api/blobs/' + digest, {
      body: fs.createReadStream(file, { highWaterMark: 4 * 1024 * 1024, signal }),
      length: total,
      signal,
      onSent: (sent) => {
        if (due()) sendImport(sender, { phase: 'copy', done: sent, total, percent: Math.floor(sent * 100 / total) });
      }
    });
    if (copied.status !== 201 && copied.status !== 200) {
      throw new Error('Ollama did not take the model file (HTTP ' + copied.status + '). ' + copied.text.slice(0, 200));
    }
  }
  sendImport(sender, { phase: 'create', done: total, total, percent: 100 });
  const created = await ollamaRequest(target.base, 'POST', '/api/create', {
    body: JSON.stringify({ model: target.tag, files: { [target.name]: digest }, stream: false }),
    signal
  });
  let answer = {};
  try {
    answer = JSON.parse(created.text.trim().split('\n').pop() || '{}');
  } catch {
    answer = {};
  }
  if (created.status !== 200 || answer.error) {
    throw new Error('Ollama could not create ' + target.tag + ': ' + (answer.error || 'HTTP ' + created.status));
  }
  /* Ollama now keeps its own copy, so free the disk space. */
  await fs.promises.rm(file, { force: true });
  return { ok: true };
}

function setUpModelImport() {
  ipcMain.handle('ollama:import', async (event, request) => {
    if (!String(event.senderFrame?.url || '').startsWith(SCHEME + '://')) return { ok: false, error: 'Not allowed.' };
    const target = importTarget(request);
    if (!target) return { ok: false, error: 'That model cannot be imported.' };
    if (modelImport) return { ok: false, error: 'Another model is already being imported.' };
    const controller = new AbortController();
    modelImport = controller;
    try {
      return await importModel(target, event.sender, controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return { ok: false, stopped: true };
      return { ok: false, error: error?.message || String(error) };
    } finally {
      modelImport = null;
    }
  });
  ipcMain.handle('ollama:import-cancel', (event) => {
    if (!String(event.senderFrame?.url || '').startsWith(SCHEME + '://')) return false;
    modelImport?.abort();
    return true;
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
        // An older install's offline cache must never shadow the new bundled dashboard.
        cacheDir: path.join(app.getPath('userData'), 'www', app.getVersion()),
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
    setUpModelImport();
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
