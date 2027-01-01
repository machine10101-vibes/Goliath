const byId = (id) => document.getElementById(id);
const clockFormat = new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium', timeZone: 'UTC' });
const timestamp = (date) => clockFormat.format(date) + ' UTC';
const goliathAppShell = /GoliathApp/.test(navigator.userAgent);
const goliathDesktopShell = /GoliathDesktop\//.test(navigator.userAgent);

function installedAppVersion() {
  const match = /GoliathApp\/(\d+)/.exec(navigator.userAgent || '');
  return match ? Number(match[1]) : 0;
}

const androidMirror = 'https://machine10101-vibes.github.io/Goliath/';

async function publishedRelease() {
  try {
    const response = await fetch(androidMirror + 'version.json', { cache: 'no-store' });
    if (response.ok) {
      const release = await response.json();
      if (Number.isSafeInteger(release?.versionCode) && release.versionCode > 0) return release;
    }
  } catch {
    // An offline dashboard can be newer than the APK currently on the mirror.
  }
  return null;
}

// Earlier WebViews already forward HTTPS APK navigations to Android's
// DownloadManager. Build 15+ owns scheduling entirely in native code.
function legacyDownloader() {
  const code = installedAppVersion();
  return code >= 11 && code < 15 && window.GoliathNative &&
    location.origin === 'https://appassets.androidplatform.net' && window.top === window;
}

let legacyStatus = null;
async function showAppUpdate() {
  const banner = byId('app-update');
  if (!banner || !goliathAppShell || installedAppVersion() >= 15) return;
  const release = await androidRelease;
  if (byId('app').hidden || !release || release.versionCode <= installedAppVersion()) return;
  const label = banner.querySelector('[data-update-label]');
  const link = byId('app-update-link');
  const name = release.versionName ? 'Goliath ' + release.versionName : 'Goliath update';
  const apk = androidMirror + 'goliath.apk?v=' + release.versionCode;
  label.textContent = name + ' is available.';
  link.href = apk;
  banner.hidden = false;
  if (!legacyDownloader()) return;

  const key = 'goliath.apk.requested';
  const target = String(release.versionCode);
  function allowRetry() {
    try {
      if (localStorage.getItem(key) === target) localStorage.removeItem(key);
    } catch { /* The link remains available. */ }
  }
  let timer;
  function display(message, retry = false) {
    clearTimeout(timer);
    label.textContent = message;
    link.hidden = !retry;
    if (retry) link.textContent = 'Retry download';
    apkProgress = message;
    paintApkStatus(release);
  }
  function start() {
    try { localStorage.setItem(key, target); } catch { /* Manual retry stays available. */ }
    display('Starting ' + name + ' download…');
    timer = setTimeout(() => {
      display('Waiting for Android to start the update.', true);
    }, 15000);
  }
  legacyStatus = status => {
    if (!status) return;
    const detail = status.detail || '';
    if (status.phase === 'update' && /^Downloading /i.test(detail)) {
      display(status.percent >= 0 ? name + ' downloading · ' + status.percent + '%' : name + ' downloading…');
    } else if (/^(Confirm the install|Allow installs)/.test(detail)) {
      display(detail);
    } else if (status.phase === 'error' && /update|downloads are unavailable/i.test(status.title + ' ' + detail)) {
      allowRetry();
      display('Update interrupted. Check your connection or storage.', true);
    } else return;
    return true;
  };
  link.addEventListener('click', start);
  byId('download-apk').addEventListener('click', start);
  function requestOnce() {
    if (document.hidden || byId('app').hidden) return;
    document.removeEventListener('visibilitychange', requestOnce);
    try {
      if (localStorage.getItem(key) === target) {
        if (!apkProgress) display('Update already requested. Check Android notifications.', true);
        return;
      }
    } catch { return; }
    if (!apkProgress) link.click();
  }
  if (document.hidden) document.addEventListener('visibilitychange', requestOnce);
  else requestOnce();
}

let androidRelease;
let apkProgress = '';
let nativeUpdate = '';
let lastRelease = null;
const updateSteps = {
  checking: ['Checking for updates…'],
  downloading: ['Downloading…'],
  paused: ['Waiting for a connection'],
  verifying: ['Verifying update…'],
  permission: ['Allow installs from Goliath once.', 'Allow installs'],
  ready: ['Update ready', 'Install'],
  installer: ['Could not open Android installer', 'Try again'],
  retry: ['Download interrupted', 'Retry'],
  storage: ['Free up storage to update', 'Retry'],
  invalid: ['Update could not be verified', 'Retry'],
  offline: ['Offline · Will retry automatically', 'Check again'],
  current: ['Up to date', 'Check for updates']
};

function showUpdateStep(step, percent) {
  if (!goliathAppShell || installedAppVersion() < 18 || !Object.hasOwn(updateSteps, step)) return;
  nativeUpdate = step;
  const [message, action] = updateSteps[step];
  const meter = byId('apk-meter');
  meter.hidden = step !== 'downloading' && step !== 'paused';
  if (percent >= 0) meter.value = percent;
  else meter.removeAttribute('value');
  apkProgress = step === 'downloading' && percent >= 0 ? 'Downloading · ' + percent + '%' : message;
  const link = byId('download-apk');
  link.hidden = !action;
  if (action) link.textContent = action;
  const banner = byId('app-update');
  banner.hidden = !['permission', 'ready', 'installer'].includes(step);
  if (!banner.hidden) {
    banner.querySelector('[data-update-label]').textContent = message;
    byId('app-update-link').textContent = action;
  }
  paintApkStatus(lastRelease);
}

function paintApkStatus(release) {
  if (!goliathAppShell) return;
  lastRelease = release;
  const code = installedAppVersion();
  const version = /GoliathVersion\/([\d.]+)/.exec(navigator.userAgent)?.[1];
  const prior = { 11: '1.4.5', 12: '1.4.6', 13: '1.4.7', 14: '1.4.8', 15: '1.4.9' };
  byId('apk-installed').textContent = version || prior[code] || (code ? 'Build ' + code : 'Unknown');
  byId('apk-latest').textContent = release?.versionName || 'Unavailable';
  const available = release && release.versionCode > code;
  const state = byId('apk-state');
  state.textContent = apkProgress || (!release ? 'Unable to check. Will retry later.' :
    available ? 'New version available' : 'Up to date');
  state.dataset.state = nativeUpdate === 'current' ? 'current' : nativeUpdate === 'offline' ? 'offline' :
    apkProgress || available ? 'active' : release ? 'current' : 'offline';
  byId('apk-status').hidden = false;
}

/* Settings → Apps: the Windows and Android downloads, with the published versions and the one in use. */
async function showAppDownloads() {
  const versionOf = async (name) => {
    try {
      const response = await fetch('https://machine10101-vibes.github.io/Goliath/' + name, { cache: 'no-store' });
      return response.ok ? await response.json() : null;
    } catch {
      return null;
    }
  };
  const mark = (app, text) => {
    const row = document.querySelector('.app-list [data-app="' + app + '"]');
    if (!row) return;
    row.dataset.current = 'true';
    const note = byId('apps-current');
    if (note) note.textContent = text;
  };
  if (goliathDesktopShell) {
    const version = window.goliathDesktop?.version || (/GoliathDesktop\/([\d.]+)/.exec(navigator.userAgent) || [])[1] || '';
    mark('windows', 'You are using Goliath for Windows' + (version ? ' ' + version : '') + '. It checks for a new version when it starts and every few hours, then asks to restart. The interface updates from this site on its own.');
  } else if (goliathAppShell) {
    /* The Android app hands every download to its APK installer, so the Windows row stays out of it. */
    const windowsRow = document.querySelector('.app-list [data-app="windows"]');
    if (windowsRow) windowsRow.hidden = true;
    byId("windows-install-note").hidden = true;
    if (installedAppVersion() >= 15) {
      byId('download-apk').textContent = 'Check for updates';
      mark('android', 'Updates download automatically after sign-in. Android asks before installing.');
      const card = byId('apk-status');
      card.append(byId('download-apk'));
      byId('settings-apps').querySelector('.app-list').hidden = true;
      if (nativeUpdate) showUpdateStep(nativeUpdate, byId('apk-meter').value);
    } else if (legacyDownloader()) {
      mark('android', 'Goliath requests the update automatically. Confirm installation when Android asks.');
    } else {
      mark('android', 'Install the latest APK once to enable automatic downloads for future updates.');
    }
  }
  const [windows, android] = await Promise.all([goliathAppShell ? null : versionOf('windows.json'), androidRelease]);
  paintApkStatus(android);
  if (android) byId('download-apk').href = androidMirror + 'goliath.apk?v=' + android.versionCode;
  const windowsLabel = byId('app-windows-version');
  if (windowsLabel && windows?.version) windowsLabel.textContent = 'Version ' + windows.version + ' · Windows 10 or 11, 64-bit';
  const androidLabel = byId('app-android-version');
  if (goliathAppShell) {
    androidLabel.textContent = installedAppVersion() >= 15 ? 'Automatic downloads on' : legacyDownloader() ? 'Upgrade to enable background checks' : 'Manual upgrade needed';
    byId('settings').addEventListener('sectionchange', async () => {
      if (byId('settings-apps').hidden) return;
      paintApkStatus(await publishedRelease());
    });
  } else if (androidLabel && android?.versionName) androidLabel.textContent = 'Version ' + android.versionName + ' · runs models on the phone';
}

window.addEventListener('dashboard-unlocked', () => {
  androidRelease = publishedRelease();
  showAppUpdate();
  showAppDownloads();
}, { once: true });
const stored = readRecords();
const activity = stored.activity;
let completed = stored.completed;
const session = {
  mode: stored.mode,
  projects: stored.projects,
  currentProjectId: stored.currentProjectId,
  chatThread: emptyThread()
};

function persist() {
  const ok = writeRecords({
    mode: session.mode,
    activity,
    completed,
    projects: session.projects,
    currentProjectId: session.currentProjectId
  });
  byId('storage-warning').hidden = ok;
  window.dispatchEvent(new Event('workspace-change'));
  return ok;
}

const setupChip = byId('command-manage');
const settingsDialog = byId('settings');
const settingsSections = [
  ['model-setup-panel', 'Select model'], ['settings-models', 'Local models'],
  ['settings-desktop', 'Desktop models'], ['settings-cloud', 'Cloud models'],
  ['settings-agents', 'Agents'], ['settings-voice', 'Voice'],
  ['settings-connections', 'Connections'], ['settings-mcp', 'MCP servers'], ['settings-apps', 'Apps']
];
const settingsPicker = byId('settings-select');
for (const [id, label] of settingsSections) {
  if (id === 'settings-models' && !goliathAppShell && !window.GoliathNative) continue;
  const button = document.createElement('button');
  button.dataset.page = id;
  button.textContent = label;
  byId('settings-nav').append(button);
  settingsPicker.append(new Option(label, id));
}
function showPage(id) {
  for (const [key] of settingsSections) {
    const pane = byId(key);
    pane.hidden = key !== id;
    if (key === id && pane.tagName === 'DETAILS') pane.open = true;
  }
  for (const item of byId('settings-nav').children) {
    item.setAttribute('aria-current', String(id === item.dataset.page));
  }
  settingsPicker.value = id;
  settingsDialog.querySelector('.settings-body').scrollTop = 0;
  setupChip.setAttribute('aria-expanded', String(id === 'model-setup-panel'));
  settingsDialog.dispatchEvent(new Event('sectionchange'));
}
function openSettings(page = 'model-setup-panel') {
  showPage(page);
  if (!settingsDialog.open) settingsDialog.showModal();
  renderModelCatalog();
}
settingsPicker.addEventListener('change', () => showPage(settingsPicker.value));
settingsDialog.addEventListener('click', (event) => {
  const link = event.target.closest('[data-page]');
  if (link) showPage(link.dataset.page);
});
settingsDialog.addEventListener('close', () => {
  setupChip.setAttribute('aria-expanded', 'false');
  updateTarget();
});

function openModelSetup() {
  openSettings('model-setup-panel');
}

function openModelSettings() {
  openSettings(goliathAppShell || window.GoliathNative ? 'settings-models' : 'model-setup-panel');
}

const MODEL_CATALOG = [
  { file: 'qwen3.5-4b-q4.gguf', name: 'Qwen 3.5 4B', bytes: 2783447104, url: 'https://huggingface.co/Hob-forge/Qwen3.5-4B-Instruct-GGUF/resolve/main/Qwen3.5-4B-Instruct-Q4_K_M.gguf' },
  { file: 'gemma-3-4b-it-Q4_0.gguf', name: 'Gemma 3 4B', bytes: 2370065536, url: 'https://huggingface.co/unsloth/gemma-3-4b-it-GGUF/resolve/main/gemma-3-4b-it-Q4_0.gguf' },
  { file: 'gemma-4-E4B-it-Q4_0.gguf', name: 'Gemma 4 E4B', bytes: 4836002944, url: 'https://huggingface.co/unsloth/gemma-4-E4B-it-GGUF/resolve/main/gemma-4-E4B-it-Q4_0.gguf' },
  { file: 'gemma-4-E2B-it-Q4_0.gguf', name: 'Gemma 4 E2B', bytes: 3041378400, url: 'https://huggingface.co/unsloth/gemma-4-E2B-it-GGUF/resolve/main/gemma-4-E2B-it-Q4_0.gguf' },
  { file: 'LFM2.5-8B-A1B-Q4_0.gguf', name: 'LFM2.5 8B-A1B', bytes: 4844678368, url: 'https://huggingface.co/LiquidAI/LFM2.5-8B-A1B-GGUF/resolve/main/LFM2.5-8B-A1B-Q4_0.gguf' },
  { file: 'LFM3-1.7B-QAD-Q4_0.gguf', name: 'LFM3 1.7B', bytes: 1049615680, url: 'https://huggingface.co/LiquidAI/LFM3-1.7B-GGUF/resolve/main/LFM3-1.7B-QAD-Q4_0.gguf' },
  { file: 'LFM3-VL-2B-QAD-Q4_0.gguf', name: 'LFM3-VL 2B', bytes: 1049615648, url: 'https://huggingface.co/LiquidAI/LFM3-VL-2B-GGUF/resolve/main/LFM3-VL-2B-QAD-Q4_0.gguf' }
];

function formatModelSize(bytes) {
  const gb = Number(bytes) / 1e9;
  if (!Number.isFinite(gb) || gb <= 0) return '';
  return gb >= 1 ? gb.toFixed(2) + ' GB' : Math.max(1, Math.round(Number(bytes) / 1e6)) + ' MB';
}

function installedModels() {
  const native = window.GoliathNative;
  if (!native || typeof native.listModels !== 'function') return [];
  try {
    const parsed = JSON.parse(native.listModels() || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function modelStatus(message) {
  const note = byId('settings-model-status');
  if (note && message) note.textContent = message;
}

/* A tap on Download waits for the app to answer. Older apps could stay silent when an earlier download was cancelled. */
let downloadAsk = null;

function downloadCatalogModel(model) {
  const native = window.GoliathNative;
  window.goliathDisplay?.push('Download ' + model.name, 'running');
  modelStatus('Starting ' + model.name + ' (' + formatModelSize(model.bytes) + ')…');
  if (native && typeof native.downloadModel === 'function') {
    const ask = { name: model.name, timer: 0 };
    if (downloadAsk) clearTimeout(downloadAsk.timer);
    downloadAsk = ask;
    ask.timer = setTimeout(() => {
      if (downloadAsk !== ask) return;
      downloadAsk = null;
      modelStatus(model.name + ' did not start. An earlier download that was cancelled can block new ones. Update Goliath in Settings → Apps, then tap Download again.');
      window.goliathDisplay?.push('Download ' + model.name, 'error');
    }, 5000);
    try {
      native.downloadModel(model.url, model.file, model.name, String(model.bytes));
    } catch (error) {
      clearTimeout(ask.timer);
      downloadAsk = null;
      modelStatus('Could not start ' + model.name + '. ' + (error && error.message ? error.message : ''));
      window.goliathDisplay?.push('Download ' + model.name, 'error');
    }
    return;
  }
  if (model.file === 'qwen3.5-4b-q4.gguf' && native && typeof native.downloadQwen === 'function') {
    native.downloadQwen();
    return;
  }
  modelStatus(native
    ? 'Update Goliath to download ' + model.name + '.'
    : 'Install the Goliath app to download ' + model.name + ' onto this phone.');
}

function renderModelCatalog() {
  const list = byId('model-catalog');
  if (!list) return;
  /* Downloading a GGUF needs the Goliath app. A browser only finds models that are already running. */
  const native = Boolean(window.GoliathNative);
  list.hidden = !native;
  const phoneHead = byId('phone-catalog-head');
  if (phoneHead) phoneHead.hidden = !native;
  const addLocal = byId('add-local-model');
  if (addLocal) addLocal.hidden = !native;
  const where = byId('settings-model-where');
  if (where) where.hidden = !native;
  const browserNote = byId('settings-model-browser');
  if (browserNote) browserNote.hidden = native;
  if (!native) return;
  const installed = installedModels();
  const byFile = new Map(installed.map((item) => [item.file, item]));
  const rows = MODEL_CATALOG.map((model) => ({ ...model, installed: byFile.get(model.file) || null }));
  for (const item of installed) {
    if (!MODEL_CATALOG.some((model) => model.file === item.file)) {
      const name = String(item.file || '').replace(/\.gguf$/i, '');
      rows.push({ file: item.file, name, bytes: item.bytes, url: '', installed: item, local: true });
    }
  }
  list.replaceChildren();
  for (const model of rows) {
    const item = document.createElement('li');
    const onPhone = Boolean(model.installed);
    const active = Boolean(model.installed && model.installed.active);
    if (active) item.dataset.active = 'true';
    const copy = document.createElement('div');
    copy.className = 'model-copy';
    const title = document.createElement('strong');
    title.textContent = model.name;
    const size = document.createElement('span');
    size.textContent = formatModelSize(onPhone ? model.installed.bytes : model.bytes) + (active ? ' · in use' : onPhone ? ' · on this phone' : '');
    const chips = document.createElement('div');
    chips.className = 'chips';
    /* The on-phone engine runs without tools; GitHub edits use the edit block instead. */
    if (typeof toolChip === 'function') chips.append(toolChip(false, 'The phone engine cannot call tools. Chat works, and GitHub edits use the edit block instead.'));
    copy.append(title, size, chips);
    const actions = document.createElement('div');
    actions.className = 'model-actions';
    const primary = document.createElement('button');
    primary.type = 'button';
    primary.dataset.name = model.name;
    if (active) {
      primary.textContent = 'In use';
      primary.disabled = true;
    } else if (onPhone) {
      primary.textContent = 'Use';
      primary.addEventListener('click', () => {
        window.GoliathNative?.useModel(model.file);
        modelStatus('Loading ' + model.name + '…');
      });
    } else {
      primary.textContent = 'Download';
      primary.addEventListener('click', () => downloadCatalogModel(model));
    }
    actions.append(primary);
    if (onPhone && !active) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.dataset.role = 'remove';
      remove.textContent = 'Remove';
      remove.addEventListener('click', () => {
        if (!window.confirm('Remove ' + model.name + ' from this phone?')) return;
        window.GoliathNative?.removeModel(model.file);
        modelStatus('Removing ' + model.name + '…');
      });
      actions.append(remove);
    }
    item.append(copy, actions);
    list.append(item);
  }
}

function paintModelProgress(status) {
  const note = byId('settings-model-status');
  const meter = byId('settings-model-meter');
  const bar = byId('settings-model-meter-bar');
  if (!status) return;
  const answered = downloadAsk && status.detail && (status.phase === 'download' || status.phase === 'error' || /download/i.test(status.detail));
  if (answered) {
    clearTimeout(downloadAsk.timer);
    if (status.phase === 'error') window.goliathDisplay?.push('Download ' + downloadAsk.name, 'error');
    downloadAsk = null;
  }
  if (note && status.detail && (answered || status.phase === 'download' || status.phase === 'loading' || status.phase === 'ready' || status.phase === 'error')) {
    note.textContent = status.detail;
  }
  if (meter && bar) {
    const percent = status.phase === 'download' && typeof status.percent === 'number' ? status.percent : -1;
    meter.hidden = percent < 0;
    if (!meter.hidden) bar.style.width = Math.max(0, Math.min(100, percent)) + '%';
  }
  if (status.phase === 'download' && status.title) {
    const button = document.querySelector('.model-catalog button[data-name="' + CSS.escape(status.title) + '"]');
    if (button && typeof status.percent === 'number' && status.percent >= 0) button.textContent = status.percent + '%';
  }
}

setupChip.addEventListener('click', openModelSetup);
// Custom server and phone searches share the model list. Show it as soon as the search begins.
for (const id of ['model-form', 'device-form']) {
  byId(id).addEventListener('submit', () => showPage('model-setup-panel'));
}

function record(title, result) {
  window.goliathDisplay?.push(title, result || 'complete');
  if (session.mode === 'chat') return;
  activity.unshift({ title, result, time: new Date() });
  activity.length = Math.min(activity.length, 40);
  persist();
}

const form = byId('command-form');
const promptInput = byId('prompt');
const runButton = byId('run');
const stopButton = byId('stop');
const feedback = byId('feedback');
const stallLimit = 180000;
let localModel = null;
let activeRun = null;
let connecting = false;
let connectTicket = 0;
let connectRequest;

const feedbackMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
function setFeedback(state, message) {
  const changed = feedback.textContent !== message;
  feedback.dataset.state = state;
  feedback.textContent = message;
  if (changed && feedback.animate && !(feedbackMotion && feedbackMotion.matches)) {
    feedback.animate([{ opacity: 0.3, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'ease-out' });
  }
}

function updateTarget() {
  const agent = goliathAgents.active();
  const pinned = goliathAgents.model(agent);
  const model = agent?.model ? pinned : localModel;
  const target = byId('command-target');
  target.textContent = model ? modelLabel(model.id) : agent?.model ? 'Missing key' : 'Select model';
  byId('agent-context').textContent = agent?.name || '';
  const pin = byId('pinned-model');
  pin.hidden = !agent?.model;
  byId('manage-pinned').hidden = pin.hidden;
  pin.textContent = agent?.model ? agent.name + ' uses ' + agent.model.split(':').slice(2).join(':') +
    (pinned ? '. To switch models, edit the agent or choose No agent.' : '. Add the missing cloud key or edit the agent.') : '';
  setupChip.title = pinned ? agent.name + ' uses ' + target.textContent + '. Change it in Agents.' : target.textContent;
  setupChip.toggleAttribute('data-connected', Boolean(model));
  if (model) {
    const host = model.endpoint.base.replace(/^https?:\/\//, '').split('/')[0];
    const link = model.endpoint.cloud ? model.source + ' · cloud'
      : model.endpoint.addressSpace !== 'loopback' ? host
      : (model.source || 'server') + (model.device ? ' on this phone' : ' on this device');
    setupChip.title += ' · ' + link;
    setupChip.setAttribute('aria-label', 'Select model, ' + target.textContent + ', ' + link);
    setupChip.toggleAttribute('data-cloud', Boolean(model.endpoint.cloud));
    window.goliathDisplay?.setModel(target.textContent, link);
  } else {
    setupChip.removeAttribute('aria-label');
    setupChip.removeAttribute('data-cloud');
    window.goliathDisplay?.setModel('', '');
  }
  promptInput.placeholder = agent ? 'Give ' + agent.name + ' a goal…' : 'Ask Goliath anything…';
}

function sizePrompt() {
  promptInput.style.height = 'auto';
  promptInput.style.height = Math.min(promptInput.scrollHeight, 168) + 'px';
}

function fillPrompt(text) {
  promptInput.value = String(text).slice(0, promptInput.maxLength);
  sizePrompt();
  promptInput.focus();
  promptInput.setSelectionRange(promptInput.value.length, promptInput.value.length);
}

function showBusy() {
  const busy = Boolean(activeRun) || connecting;
  const transferFocus = document.activeElement === (busy ? runButton : stopButton);
  for (const id of ['work-new-project', 'mode-project', 'chat-mode', 'chat-clear', 'new-thread', 'project-chip', 'save-chat', 'agent-pick', 'repo-pick']) {
    byId(id).disabled = busy;
  }
  runButton.hidden = busy;
  stopButton.hidden = !busy;
  if (transferFocus) (busy ? stopButton : runButton).focus({ preventScroll: true });
}

let elapsedTimer;
function setRunning(running) {
  showBusy();
  const elapsed = byId('elapsed');
  elapsed.hidden = !running;
  clearInterval(elapsedTimer);
  if (running) {
    const start = performance.now();
    const tick = () => {
      const seconds = Math.floor((performance.now() - start) / 1000);
      elapsed.textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
    };
    tick();
    elapsedTimer = setInterval(tick, 1000);
  }
  byId('core-state').textContent = running ? 'Running' : 'Standby';
  if (window.goliathDisplay) window.goliathDisplay.commandState(running ? (activeRun?.label || 'Command') : '', running);
  document.body.classList.toggle('processing', running);
}

function setExecutionModel(model) {
  localModel = model;
  updateTarget();
  const settingsModel = byId('settings-model');
  if (settingsModel) settingsModel.textContent = model ? modelLabel(model.id) : 'not connected';
  if (model && settingsDialog.open && settingsPicker.value === 'model-setup-panel') settingsDialog.close();
  if (model) window.goliathDisplay?.push('Connected · ' + modelLabel(model.id), 'complete');

  chat.showCapabilities(model);
  if (!model && activeRun?.model && !activeRun.agent?.model) {
    activeRun.controller.abort();
  } else if (!activeRun && !connecting) {
    setFeedback('idle', model ? '' : 'Model disconnected.');
  }
}

/* Goliath's voice: two of its own, Steady and Bright, spoken by the engine chosen in Settings.
   Replies are read aloud as sentences arrive; a cloud or local engine fetches the next clip while one plays. */
const speaker = (() => {
  const synth = window.speechSynthesis;
  const nativeSpeak = /GoliathApp/.test(navigator.userAgent || '')
    && window.GoliathNative
    && typeof window.GoliathNative.speak === 'function';
  const webSpeak = Boolean(synth) && typeof window.SpeechSynthesisUtterance === 'function';
  const clipSpeak = typeof window.Audio === 'function' && typeof window.fetch === 'function';
  const supported = nativeSpeak || webSpeak || clipSpeak;
  /* Close to a natural pitch and pace: big shifts are what make a synthetic voice sound robotic. */
  const profiles = {
    steady: { label: 'Steady', pitch: 0.96, rate: 0.98, sample: 'Hey, I’m Steady. I’ll keep things calm and clear while we work.' },
    bright: { label: 'Bright', pitch: 1.04, rate: 1.03, sample: 'Hi, I’m Bright! Tell me what you need and I’ll get on it.' }
  };
  const toggle = byId('speak-toggle');
  const label = byId('speak-label');
  let on = false;
  let conversation = false;
  let current = 'steady';
  let spoken = 0;
  let queued = 0;
  let hold = false;
  let epoch = 0;
  let quiet = null;
  let gap = false;
  let pumping = false;
  let gapTimer = 0;
  let speechId = 0;
  let settings = goliathVoices.readSettings(safeStorage());
  let fetches = new AbortController();
  let engineDownUntil = 0;
  let playing = null;
  const queue = [];
  const kept = new Set();
  try {
    const speakPref = localStorage.getItem(profileKey('goliath.speak'));
    on = supported && speakPref !== '0';
    const stored = localStorage.getItem(profileKey('goliath.voice'));
    if (stored && profiles[stored]) current = stored;
  } catch {
    on = false;
  }

  function safeStorage() {
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  }

  function shouldSpeak() {
    return supported && (on || conversation);
  }

  function plain(text) {
    return text
      .replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, ' Code block. ')
      .replace(/`([^`\n]*)`/g, '$1')
      .replace(/\[([^\]\n]+)\]\([^)\s]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, 'link')
      .replace(/^[ \t]*(?:[-+*]|#{1,6}|>)[ \t]+/gm, '')
      .replace(/^[ \t]*\d+[.)][ \t]+/gm, '')
      .replace(/[*_#|]+/g, ' ')
      .replace(/\s+([,.!?;:])/g, '$1');
  }

  function cloudKeys() {
    try {
      const store = typeof readCloudStore === 'function' ? readCloudStore() : null;
      return { openai: store?.keys?.openai || '', gemini: store?.keys?.gemini || '' };
    } catch {
      return {};
    }
  }

  /* The engine a clip uses now: the chosen one, unless it failed a moment ago or is missing its key. */
  function clipEngine() {
    const engine = settings.engine;
    if (engine === 'device' || !clipSpeak || !goliathVoices.engines[engine]) return null;
    if (Date.now() < engineDownUntil) return null;
    if (engine === 'elevenlabs' && !settings.elevenKey) return null;
    if (engine === 'openai' && !cloudKeys().openai) return null;
    if (engine === 'gemini' && !cloudKeys().gemini) return null;
    return engine;
  }

  function systemVoice(id) {
    if (!webSpeak) return null;
    return goliathVoices.bestDeviceVoice(synth.getVoices(), id);
  }

  function voiceName(id) {
    const engine = settings.engine;
    if (engine !== 'device') return goliathVoices.voiceFor(engine, id, settings)?.name || profiles[id].label;
    if (nativeSpeak || !webSpeak) return profiles[id].label;
    const voice = systemVoice(id);
    return voice ? voice.name.replace(/^(Microsoft|Google|Apple)\s+/i, '').replace(/\s*-\s*English.*$/i, '') : profiles[id].label;
  }

  function report(message, error = false) {
    const status = byId('tts-status');
    if (!status) return;
    status.textContent = message;
    status.dataset.state = error ? 'error' : 'idle';
  }

  function paintVoice() {
    for (const id of Object.keys(profiles)) {
      const button = byId('voice-' + id);
      if (!button) continue;
      const selected = current === id;
      button.setAttribute('aria-checked', String(selected));
      button.setAttribute('aria-pressed', String(selected));
      button.title = voiceName(id);
    }
    const note = byId('voice-choice-note');
    if (note) note.textContent = 'Steady speaks as ' + voiceName('steady') + '. Bright speaks as ' + voiceName('bright') + '.';
    const engine = byId('tts-engine');
    if (engine && engine.value !== settings.engine) engine.value = settings.engine;
    const spec = goliathVoices.engines[settings.engine];
    const engineNote = byId('tts-engine-note');
    if (engineNote) engineNote.textContent = spec?.note || '';
    const local = byId('tts-local');
    if (local) local.hidden = settings.engine !== 'local';
    const key = byId('tts-eleven-key');
    if (key && document.activeElement !== key) key.value = settings.elevenKey ? '••••••••' + settings.elevenKey.slice(-4) : '';
    const url = byId('tts-local-url');
    if (url && document.activeElement !== url) url.value = settings.localUrl;
    const names = byId('tts-local-voices');
    if (names && document.activeElement !== names) names.value = settings.localVoices;
    const listen = byId('listen-engine');
    if (listen && listen.value !== settings.listen) listen.value = settings.listen;
    const listenNote = byId('listen-engine-note');
    if (listenNote) listenNote.textContent = goliathVoices.ears[settings.listen]?.note || '';
    const listenLocal = byId('listen-local');
    if (listenLocal) listenLocal.hidden = settings.listen !== 'local';
    const listenUrl = byId('listen-url');
    if (listenUrl && document.activeElement !== listenUrl) listenUrl.value = settings.listenUrl;
    const listenModel = byId('listen-model');
    if (listenModel && document.activeElement !== listenModel) listenModel.value = settings.listenModel;
    const eleven = byId('tts-eleven');
    if (eleven) eleven.hidden = settings.engine !== 'elevenlabs' && settings.listen !== 'elevenlabs';
    const listenStatus = byId('listen-status');
    if (listenStatus) {
      const missing = settings.listen === 'openai' && !cloudKeys().openai ? 'Add an OpenAI key under Cloud models first.'
        : settings.listen === 'gemini' && !cloudKeys().gemini ? 'Add a Gemini key under Cloud models first.'
          : settings.listen === 'elevenlabs' && !settings.elevenKey ? 'Paste your ElevenLabs API key above first.'
            : settings.listen !== 'device' && !(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') ? 'This browser cannot record audio, so the built-in recognition listens instead.' : '';
      listenStatus.textContent = missing ? missing + ' Until then the built-in recognition listens.' : '';
      listenStatus.dataset.state = missing ? 'error' : 'idle';
    }
    if (settings.engine === 'openai' && !cloudKeys().openai) report('Add an OpenAI key under Cloud models first. Until then the device voice speaks.', true);
    else if (settings.engine === 'gemini' && !cloudKeys().gemini) report('Add a Gemini key under Cloud models first. Until then the device voice speaks.', true);
    else if (settings.engine === 'elevenlabs' && !settings.elevenKey) report('Paste your ElevenLabs API key. Until then the device voice speaks.', true);
  }

  function paint() {
    if (toggle) {
      toggle.hidden = !supported;
      toggle.setAttribute('aria-pressed', String(on));
    }
    if (label) label.textContent = on ? 'Voice on' : 'Voice off';
    const settingsSpeak = byId('settings-speak');
    const settingsLabel = byId('settings-speak-label');
    if (settingsSpeak) {
      settingsSpeak.hidden = !supported;
      settingsSpeak.setAttribute('aria-pressed', String(on));
    }
    if (settingsLabel) settingsLabel.textContent = on ? 'Speak replies · on' : 'Speak replies · off';
    const options = byId('voice-options');
    if (options) options.hidden = !supported;
    paintVoice();
  }

  function notifyQuiet() {
    window.goliathDisplay?.speaking(false);
    if (quiet) quiet();
  }

  function finishPiece(job) {
    if (job.done) return;
    job.done = true;
    clearTimeout(job.watch);
    if (job.url) URL.revokeObjectURL(job.url);
    if (playing === job) {
      playing = null;
      stopMeter();
    }
    if (queue[0] === job) queue.shift();
    pumping = false;
    if (job.token === epoch) {
      queued = Math.max(0, queued - 1);
      if (!queued && !hold) notifyQuiet();
      else if (!queued) window.goliathDisplay?.speaking(false);
    }
    pump();
  }

  /* Audio clips play through an analyser when the page may use one, so the orb moves with the real voice. */
  let meterContext = null;
  let analyser = null;
  let routedPlayer = null;
  let plainPlayer = null;
  let meterFrame = 0;
  let meterAt = 0;
  const silence = URL.createObjectURL(new Blob([goliathVoices.wav(new Uint8Array(4800))], { type: 'audio/wav' }));

  function player() {
    if (routedPlayer && meterContext?.state === 'running') return routedPlayer;
    if (!plainPlayer) {
      plainPlayer = new Audio();
      plainPlayer.preload = 'auto';
    }
    return plainPlayer;
  }

  function startMeter() {
    if (!analyser || player() !== routedPlayer) return;
    const samples = new Uint8Array(analyser.fftSize);
    const tick = (now) => {
      meterFrame = requestAnimationFrame(tick);
      if (now - meterAt < 70) return;
      meterAt = now;
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (const value of samples) sum += (value - 128) * (value - 128);
      const level = Math.sqrt(sum / samples.length) / 128;
      if (level > 0.02) window.goliathDisplay?.pulse(Math.min(0.5, level * 2.4));
    };
    meterFrame = requestAnimationFrame(tick);
  }

  function stopMeter() {
    cancelAnimationFrame(meterFrame);
    meterFrame = 0;
  }

  function fetchClip(job, engine) {
    if (!job.clip || job.engine !== engine) {
      job.engine = engine;
      job.clip = goliathVoices.clip(engine, job.text, current, settings, cloudKeys(), fetches.signal);
      job.clip.catch(() => {});
    }
    return job.clip;
  }

  /* Starts the next few clips early, so there is no silence between sentences. */
  function prefetch() {
    const engine = clipEngine();
    if (!engine) return;
    for (const job of queue.slice(0, 3)) {
      if (job.token === epoch && !job.done) fetchClip(job, engine);
    }
  }

  function engineFailed(error) {
    engineDownUntil = Date.now() + 60000;
    const message = (error?.message || 'The voice engine failed.') + ' The device voice speaks for the next minute.';
    report(message, true);
    try { record(message, 'error'); } catch { /* The status line still shows it. */ }
  }

  function speakClip(job, engine) {
    fetchClip(job, engine).then((blob) => {
      if (job.token !== epoch || job.done || queue[0] !== job) return;
      job.url = URL.createObjectURL(blob);
      const audio = player();
      playing = job;
      const done = () => {
        if (playing === job) finishPiece(job);
      };
      audio.onplaying = () => {
        window.goliathDisplay?.speaking(true);
        startMeter();
      };
      audio.onloadedmetadata = () => {
        if (!Number.isFinite(audio.duration)) return;
        clearTimeout(job.watch);
        job.watch = setTimeout(done, audio.duration * 1000 + 4000);
      };
      audio.onended = done;
      audio.onerror = () => {
        if (playing !== job || job.done) return;
        playing = null;
        stopMeter();
        clearTimeout(job.watch);
        speakDevice(job);
      };
      job.watch = setTimeout(done, 30000 + job.text.length * 120);
      audio.src = job.url;
      const started = audio.play();
      started?.catch?.((error) => {
        if (playing !== job || job.done) return;
        playing = null;
        clearTimeout(job.watch);
        /* The browser refused to play without a tap: read this piece with the device voice instead. */
        if (error?.name === 'NotAllowedError') report('Tap anywhere once so the browser lets Goliath play its voice.', true);
        speakDevice(job);
      });
    }, (error) => {
      if (job.token !== epoch || job.done || fetches.signal.aborted) return;
      engineFailed(error);
      if (queue[0] === job) speakDevice(job);
    });
  }

  function speakNow(job) {
    if (job.token !== epoch || queue[0] !== job) {
      pumping = false;
      pump();
      return;
    }
    const engine = clipEngine();
    if (engine) {
      speakClip(job, engine);
      return;
    }
    speakDevice(job);
  }

  function speakDevice(job) {
    const profile = profiles[current] || profiles.steady;
    clearTimeout(job.watch);
    job.watch = setTimeout(() => finishPiece(job), 8000 + job.text.length * 45);
    if (nativeSpeak) {
      try {
        window.GoliathNative.speak(job.text, String(profile.pitch), String(profile.rate), 'true', job.id);
      } catch {
        finishPiece(job);
      }
      return;
    }
    if (!webSpeak) {
      finishPiece(job);
      return;
    }
    const utterance = new SpeechSynthesisUtterance(job.text);
    kept.add(utterance);
    utterance.lang = 'en-US';
    utterance.pitch = profile.pitch;
    utterance.rate = profile.rate;
    try {
      const voice = systemVoice(current);
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang || 'en-US';
        /* A natural or neural voice already sounds like a person; leave its pitch alone. */
        if (/natural|neural|premium|enhanced|siri/i.test(voice.name)) utterance.pitch = 1;
      }
    } catch {
      /* Pitch and rate still make Steady and Bright different. */
    }
    const done = () => {
      kept.delete(utterance);
      finishPiece(job);
    };
    utterance.onstart = () => window.goliathDisplay?.speaking(true);
    utterance.onboundary = () => window.goliathDisplay?.pulse(0.35);
    utterance.onend = done;
    utterance.onerror = done;
    try {
      if (synth.paused) synth.resume();
      synth.speak(utterance);
    } catch {
      kept.delete(utterance);
      finishPiece(job);
    }
  }

  function pump() {
    prefetch();
    if (pumping || !queue.length) return;
    const job = queue[0];
    if (job.token !== epoch) {
      queue.shift();
      pump();
      return;
    }
    pumping = true;
    if (gap) {
      gap = false;
      clearTimeout(gapTimer);
      gapTimer = setTimeout(() => speakNow(job), 90);
      return;
    }
    speakNow(job);
  }

  window.goliathSpeechStart = (id) => {
    const job = queue[0];
    if (!job || job.id !== String(id)) return;
    window.goliathDisplay?.speaking(true);
    window.goliathDisplay?.pulse(0.35);
  };

  window.goliathSpeechEnd = (id) => {
    const job = queue[0];
    if (!job || job.id !== String(id)) return;
    finishPiece(job);
  };

  function say(text) {
    if (!supported || !/[\p{L}\p{N}]/u.test(text)) return false;
    const token = epoch;
    const engine = clipEngine();
    const limit = engine ? goliathVoices.engines[engine].limit : 220;
    const parts = goliathVoices.pieces(text, limit).filter((part) => /[\p{L}\p{N}]/u.test(part));
    if (!parts.length) return false;
    for (const part of parts) {
      queued += 1;
      queue.push({ id: 's' + (++speechId), text: part, token, done: false, watch: 0 });
    }
    pump();
    return true;
  }

  function cancel() {
    if (!supported) return;
    epoch += 1;
    queued = 0;
    for (const job of queue) {
      clearTimeout(job.watch);
      if (job.url) URL.revokeObjectURL(job.url);
    }
    queue.length = 0;
    pumping = false;
    gap = true;
    clearTimeout(gapTimer);
    kept.clear();
    fetches.abort();
    fetches = new AbortController();
    if (playing) {
      playing = null;
      stopMeter();
      for (const audio of [routedPlayer, plainPlayer]) {
        if (!audio) continue;
        try { audio.pause(); } catch { /* Already stopped. */ }
      }
    }
    if (nativeSpeak) {
      try { window.GoliathNative.stopSpeaking(); } catch { /* The page can still show the reply. */ }
    } else if (webSpeak) {
      try { synth.cancel(); } catch { /* Already idle. */ }
    }
    window.goliathDisplay?.speaking(false);
  }

  function choose(id) {
    if (!supported || !profiles[id]) return;
    current = id;
    try {
      localStorage.setItem(profileKey('goliath.voice'), id);
    } catch {
      /* The choice still holds for this visit. */
    }
    paintVoice();
    if (hold) return;
    cancel();
    say(profiles[id].sample);
  }

  function saveSettings(change) {
    settings = { ...settings, ...change };
    engineDownUntil = 0;
    try {
      goliathVoices.writeSettings(safeStorage(), settings);
    } catch {
      /* The choice still holds for this visit. */
    }
    report('');
    paintVoice();
  }

  function sample() {
    if (hold) return;
    cancel();
    const name = voiceName(current);
    say(profiles[current].sample.replace(/I’m (Steady|Bright)/, 'I’m ' + name));
  }

  function toggleSpeak() {
    if (!supported) return;
    on = !on;
    if (!on && !conversation) cancel();
    try {
      localStorage.setItem(profileKey('goliath.speak'), on ? '1' : '0');
    } catch {
      /* The choice still holds for this visit. */
    }
    paint();
    if (on) say('Voice on.');
  }

  function feed(text, done) {
    if (!shouldSpeak()) return;
    /* Cut the raw text at a line or sentence end first, so the cleaned-up prefix never changes later. */
    let end = text.length;
    if (!done) {
      end = 0;
      const breaks = /(?:(?<!\d)\.|[!?:])(?=\s)|\n/g;
      let match;
      while ((match = breaks.exec(text))) end = match.index + 1;
    }
    const clean = plain(text.slice(0, end));
    if (clean.length <= spoken) return;
    say(clean.slice(spoken));
    spoken = clean.length;
  }

  toggle?.addEventListener('click', toggleSpeak);
  byId('settings-speak')?.addEventListener('click', toggleSpeak);
  byId('voice-steady')?.addEventListener('click', () => choose('steady'));
  byId('voice-bright')?.addEventListener('click', () => choose('bright'));
  byId('voice')?.addEventListener('click', cancel);
  byId('tts-engine')?.addEventListener('change', (event) => {
    if (!goliathVoices.engines[event.target.value]) return;
    saveSettings({ engine: event.target.value });
    sample();
  });
  byId('tts-eleven-key')?.addEventListener('change', (event) => {
    const value = event.target.value.trim();
    if (value.startsWith('••')) return;
    saveSettings({ elevenKey: value.slice(0, 256) });
    if (value) sample();
  });
  byId('tts-local-url')?.addEventListener('change', (event) => {
    const value = event.target.value.trim();
    try {
      if (value) goliathVoices.localBase(value);
    } catch (error) {
      report(error.message, true);
      return;
    }
    saveSettings({ localUrl: value });
  });
  byId('tts-local-voices')?.addEventListener('change', (event) => saveSettings({ localVoices: event.target.value.trim().slice(0, 200) }));
  byId('tts-test')?.addEventListener('click', sample);
  byId('listen-engine')?.addEventListener('change', (event) => {
    if (goliathVoices.ears[event.target.value]) saveSettings({ listen: event.target.value });
  });
  byId('listen-url')?.addEventListener('change', (event) => {
    const value = event.target.value.trim();
    try {
      if (value) goliathVoices.localBase(value, goliathVoices.ears.local.url);
    } catch (error) {
      const status = byId('listen-status');
      if (status) {
        status.textContent = error.message;
        status.dataset.state = 'error';
      }
      return;
    }
    saveSettings({ listenUrl: value });
  });
  byId('listen-model')?.addEventListener('change', (event) => saveSettings({ listenModel: event.target.value.trim().slice(0, 120) }));
  let warmed = false;
  /* Browsers only let a page start audio after a tap, so the first tap unlocks every way Goliath speaks. */
  function warmWebSpeech() {
    if (clipSpeak) {
      try {
        if (!plainPlayer) {
          plainPlayer = new Audio();
          plainPlayer.preload = 'auto';
        }
        const Context = window.AudioContext || window.webkitAudioContext;
        if (!meterContext && typeof Context === 'function') {
          meterContext = new Context();
          routedPlayer = new Audio();
          routedPlayer.preload = 'auto';
          analyser = meterContext.createAnalyser();
          analyser.fftSize = 512;
          meterContext.createMediaElementSource(routedPlayer).connect(analyser);
          analyser.connect(meterContext.destination);
        }
        if (meterContext?.state === 'suspended') meterContext.resume().catch(() => {});
        if (!warmed && !playing) {
          for (const audio of [plainPlayer, routedPlayer]) {
            if (!audio) continue;
            audio.src = silence;
            audio.play()?.catch?.(() => {});
          }
        }
      } catch {
        /* Clips still play without the meter. */
        routedPlayer = null;
        analyser = null;
      }
    }
    if (!webSpeak || nativeSpeak) {
      warmed = true;
      return;
    }
    try { synth.resume(); } catch { /* Already running. */ }
    if (warmed) return;
    warmed = true;
    const primer = new SpeechSynthesisUtterance(' ');
    primer.volume = 0;
    try { synth.speak(primer); } catch { /* The reply still tries when it arrives. */ }
    setInterval(() => {
      try { if (synth.speaking) synth.resume(); } catch { /* The engine stopped. */ }
    }, 4000);
  }
  document.addEventListener('pointerdown', warmWebSpeech, { passive: true });
  window.addEventListener('pagehide', cancel);
  window.addEventListener('storage', (event) => {
    if (event.key === goliathVoices.storageKey) {
      settings = goliathVoices.readSettings(safeStorage());
      paintVoice();
    }
  });
  if (webSpeak) synth.addEventListener?.('voiceschanged', paintVoice);
  paint();

  return {
    begin() {
      hold = true;
      spoken = 0;
      cancel();
    },
    /* Speaks whatever whole sentences have arrived since the last call; everything left when done. */
    feed,
    complete(text) {
      if (text && shouldSpeak()) feed(text, true);
      hold = false;
      if (!queued) notifyQuiet();
    },
    abandon() {
      cancel();
      hold = false;
      if (!queued) notifyQuiet();
    },
    cue(text) {
      if (hold) return false;
      cancel();
      return say(text);
    },
    busy() {
      return hold || queued > 0;
    },
    setConversation(value) {
      conversation = Boolean(value);
    },
    conversation() {
      return conversation;
    },
    onQuiet(fn) {
      quiet = fn;
    },
    voice() {
      return current;
    }
  };
})();

let settleVoiceTurn = () => {};

/* The model a command runs on: the active agent's pinned cloud model, or the one chosen in the command box. */
function runModel() {
  const agent = goliathAgents.active();
  return agent?.model ? goliathAgents.model(agent) : localModel;
}

function beginRun(command) {
  const model = runModel();
  if (activeRun || !model) return null;
  const agent = goliathAgents.active();
  const run = {
    command,
    model,
    agent,
    githubTarget: goliathAgents.allowsGitHub(agent) ? githubTarget() : null,
    label: (agent ? agent.name + ' · ' : '') + modelLabel(model.id),
    controller: new AbortController(),
    /* The limit is on silence, not on total length: a long reply on a phone can take minutes. */
    touch() {
      clearTimeout(run.timeout);
      run.timeout = setTimeout(() => {
        run.controller.abort(new DOMException('The model request timed out.', 'TimeoutError'));
      }, stallLimit);
    }
  };
  activeRun = run;
  speaker.begin();
  record('Queued · ' + run.label, 'queued');
  setRunning(true);
  setFeedback('running', agent ? agent.name + ' is starting on ' + modelLabel(model.id) + '…' : 'Waiting for ' + modelLabel(model.id) + '…');
  run.touch();
  return run;
}

/* GitHub: the connection lives in github-repositories.js. This wires up Settings and the edit card. */
function githubStatus(message, error = false) {
  const note = byId('github-status');
  if (!note) return;
  note.textContent = message;
  note.toggleAttribute('data-error', error);
}

function githubTarget() {
  const saved = goliathGitHub.read();
  if (!saved || !saved.repo || !saved.branch) return null;
  return { repo: saved.repo, branch: saved.branch };
}

/* A repository list: one group per account, newest push first, then the list's own actions. */
function fillRepoSelect(select, saved, { none = 'No repository', actions = false } = {}) {
  if (!select) return;
  select.replaceChildren();
  if (!saved) {
    select.append(new Option('GitHub', ''));
    if (actions) select.append(new Option('Connect GitHub…', '__manage'));
    select.value = '';
    return;
  }
  select.append(new Option(none, ''));
  for (const account of saved.accounts) {
    const group = document.createElement('optgroup');
    group.label = account.login || 'GitHub';
    for (const repo of saved.repos) {
      if (repo.account !== account.login) continue;
      const [owner, name] = repo.full_name.split('/');
      const option = new Option(owner.toLowerCase() === (account.login || '').toLowerCase() ? name : repo.full_name, repo.full_name);
      option.title = repo.full_name + (repo.private ? ' · private' : '') + (repo.pushed ? ' · pushed ' + repo.pushed : '');
      group.append(option);
    }
    if (group.children.length) select.append(group);
  }
  if (actions) {
    const more = document.createElement('optgroup');
    more.label = 'GitHub';
    more.append(new Option('Refresh repositories', '__refresh'), new Option('Add or manage accounts…', '__manage'));
    select.append(more);
  }
  select.value = saved.repo || '';
}

function paintGitHub() {
  const saved = goliathGitHub.read();
  const account = byId('github-account');
  const ask = byId('github-ask');
  if (account) {
    account.textContent = !saved ? 'Not connected'
      : saved.accounts.length === 1 ? (saved.login || 'GitHub') + ' · Connected'
        : saved.accounts.length + ' accounts connected';
  }
  for (const id of ['github-repo-field', 'github-ask-field', 'github-ask-note', 'github-accounts']) {
    const node = byId(id);
    if (node) node.hidden = !saved;
  }
  const steps = byId('github-steps');
  if (steps) steps.hidden = Boolean(saved);
  const connect = byId('github-connect');
  if (connect) connect.textContent = saved ? 'Add account' : 'Connect';
  const tokenLabel = byId('github-token-label');
  if (tokenLabel) tokenLabel.textContent = saved ? 'Token for another account' : 'Token';
  if (ask) ask.checked = goliathGitHub.ask();

  const list = byId('github-accounts');
  if (list) {
    list.replaceChildren();
    for (const item of saved?.accounts || []) {
      const row = document.createElement('li');
      const name = document.createElement('strong');
      name.textContent = item.login || 'GitHub account';
      const detail = document.createElement('span');
      detail.textContent = item.repos.length + (item.repos.length === 1 ? ' repository' : ' repositories') + (item.scopes ? ' · classic token' : '');
      const actions = document.createElement('div');
      actions.className = 'mcp-actions';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Remove';
      remove.addEventListener('click', () => {
        try { goliathGitHub.removeAccount(item.login); }
        catch { return githubStatus('Could not remove this connection. Check Account and sign in again.', true); }
        githubStatus('Removed ' + (item.login || 'that account') + '. Its token was removed.');
      });
      actions.append(remove);
      row.append(name, detail, actions);
      list.append(row);
    }
  }
  fillRepoSelect(byId('github-repo'), saved, { none: 'None' });

  const pick = byId('repo-pick');
  const chip = byId('repo-chip');
  fillRepoSelect(pick, saved, { actions: true });
  byId('repo-context').textContent = saved?.repo || '';
  if (chip) {
    const repo = saved?.repos.find((item) => item.full_name === saved.repo);
    chip.toggleAttribute('data-active', Boolean(repo));
    chip.title = !saved ? 'Connect GitHub to work on your repositories'
      : repo ? 'Goliath works in ' + repo.full_name + ' (' + repo.branch + ') unless you name another repository'
        : 'Pick the repository Goliath works in';
  }
}

function openGitHubSettings() {
  openSettings('settings-connections');
  const section = byId('github-connection');
  section?.setAttribute('open', '');
  section?.scrollIntoView({ block: 'nearest' });
  byId('github-token')?.focus({ preventScroll: true });
}

async function refreshGitHubRepos() {
  setFeedback('running', 'Refreshing your repositories…');
  try {
    const { saved, failed } = await goliathGitHub.refresh();
    const count = saved?.repos.length || 0;
    setFeedback(failed.length ? 'error' : 'complete', failed.length
      ? 'Could not refresh ' + failed.join(', ') + '. The other lists are up to date.'
      : count + (count === 1 ? ' repository' : ' repositories') + ' from ' + (saved?.logins.join(', ') || 'GitHub') + '.');
  } catch (error) {
    setFeedback('error', error.message || 'Could not refresh the repositories.');
  }
}

async function chooseRepo(fullName) {
  try {
    const repo = await goliathGitHub.select(fullName);
    const message = repo ? 'Goliath works in ' + repo.full_name + ' unless you name another repository.' : 'No repository selected. Name one in your command when you need it.';
    setFeedback('complete', message);
    githubStatus(message);
  } catch (error) {
    setFeedback('error', error.message);
    paintGitHub();
  }
}

/* "use the monster gate repo", "switch to repository Goliath": picks it here, without asking the model. */
function repoCommand(text) {
  const words = String(text || '').trim().replace(/[.!?]+$/, '');
  const asked = /^(?:please\s+)?(?:use|switch to|change to|select|pick|choose|work (?:in|on))\s+(?:the\s+)?(?:(?:repo|repository)\s+(.+?)|(.+?)\s+(?:repo|repository))$/i.exec(words)
    || /^(?:switch|change|set)\s+(?:the\s+)?(?:repo|repository)\s+to\s+(?:the\s+)?(.+?)(?:\s+(?:repo|repository))?$/i.exec(words);
  if (!asked) return null;
  const name = (asked[1] || asked[2] || '').trim();
  if (!goliathGitHub.connected()) return { ok: false, message: 'Connect GitHub first, in Settings under Connections › GitHub.' };
  const found = goliathGitHub.match(name);
  if (!found.repo) {
    return {
      ok: false,
      message: found.options.length
        ? '“' + name + '” could be ' + found.options.map((repo) => repo.full_name).join(', ') + '. Say the full name.'
        : 'None of your connected repositories is called “' + name + '”. Pick one from the repository chip, or refresh the list there.'
    };
  }
  chooseRepo(found.repo.full_name);
  return { ok: true, message: 'Now working in ' + found.repo.full_name + ' (' + found.repo.branch + ').' };
}

/* Shows a commit's workflows on its card until they finish. */
function followPublish(edit, sha) {
  goliathGitHub.watch(edit.repo, sha, ({ state, text }) => {
    edit.detail = text;
    persist();
    chat.renderThread(true);
    if (state === 'success') setFeedback('complete', 'Published ' + edit.repo + '.');
    if (state === 'failure') setFeedback('error', 'Publishing ' + edit.repo + ' failed. Open the workflow run on GitHub to see why.');
  });
}

/* The edit card's buttons: open a pull request, commit straight to the default branch, or merge. */
async function commitGitHub(message, mode = 'pull') {
  const edit = message && message.edit;
  if (!edit || ['committing', 'merging', 'committed', 'merged'].includes(edit.status)) return;
  const saved = goliathGitHub.read();
  if (!saved || !saved.repos.some((repo) => repo.full_name === edit.repo)) {
    edit.detail = 'Connect GitHub with access to ' + edit.repo + ' first.';
    setFeedback('error', edit.detail);
    chat.renderThread(true);
    return;
  }
  const paint = () => {
    persist();
    chat.renderThread(true);
  };
  const signal = AbortSignal.timeout(180000);
  const before = edit.status;
  edit.status = mode === 'merge' ? 'merging' : 'committing';
  edit.detail = '';
  paint();
  try {
    if (mode === 'merge') {
      if (!edit.pr) throw new Error('There is no pull request to merge yet.');
      const plan = await goliathGitHub.planMerge({ repo: edit.repo, number: edit.pr.number }, signal);
      if (plan.done) {
        edit.detail = plan.done.text;
      } else {
        const done = await goliathGitHub.applyMerge(plan, signal);
        edit.detail = 'Merged #' + plan.number + ' into ' + plan.base + '.';
        if (plan.base === plan.info.branch) followPublish(edit, done.sha);
      }
      edit.status = 'merged';
      setFeedback('complete', 'Merged pull request #' + edit.pr.number + ' in ' + edit.repo + '.');
      record('Merged · ' + edit.repo, 'complete');
    } else {
      const files = edit.files.map((file) => file.edits ? { path: file.path, edits: file.edits } : { path: file.path, content: file.content });
      const links = edit.links || (edit.links = []);
      if (mode === 'direct') {
        const plan = await goliathGitHub.planCommit({ repo: edit.repo, branch: edit.branch, message: edit.message, files }, signal);
        const done = await goliathGitHub.applyCommit(plan, signal);
        links.push({ text: 'Commit ' + goliathGitHub.short(done.sha), url: done.url });
        edit.status = 'committed';
        edit.detail = 'Committed ' + goliathGitHub.short(done.sha) + ' to ' + plan.branch + '.';
        followPublish(edit, done.sha);
        setFeedback('complete', 'Committed to ' + edit.repo + '.');
        record('Committed · ' + edit.repo, 'complete');
      } else {
        /* A branch of its own, so the change can be reviewed before it is published. */
        if (!edit.head) {
          let branch = 'goliath/' + goliathGitHub.slug(edit.message);
          for (let n = 2; await goliathGitHub.branchSha(edit.repo, branch, signal); n += 1) branch = 'goliath/' + goliathGitHub.slug(edit.message) + '-' + n;
          const plan = await goliathGitHub.planCommit({ repo: edit.repo, branch, message: edit.message, files }, signal);
          const done = await goliathGitHub.applyCommit(plan, signal);
          edit.head = branch;
          links.push({ text: 'Commit ' + goliathGitHub.short(done.sha), url: done.url });
        }
        const plan = await goliathGitHub.planPull({ repo: edit.repo, head: edit.head, title: edit.message, body: 'Made by Goliath from a chat request.' }, signal);
        const pull = plan.done ? { number: plan.done.number, url: plan.done.url } : await goliathGitHub.applyPull(plan, signal);
        edit.pr = { number: pull.number, url: pull.url };
        links.push({ text: 'Pull request #' + pull.number, url: pull.url });
        edit.status = 'pr-open';
        edit.detail = 'Opened pull request #' + pull.number + ' from ' + edit.head + '. Merge it to publish.';
        setFeedback('complete', 'Opened pull request #' + pull.number + ' in ' + edit.repo + '.');
        record('Pull request · ' + edit.repo, 'complete');
      }
    }
  } catch (error) {
    edit.status = before === 'pr-open' ? 'pr-open' : 'ready';
    edit.detail = error.name === 'TimeoutError' ? 'GitHub took too long. Try again.' : (error.message || 'GitHub did not accept the change.');
    setFeedback('error', edit.detail);
  }
  paint();
}

goliathGitHub.onActivity = (title, state) => window.goliathDisplay?.push(title, state);
goliathGitHub.onChange = paintGitHub;
paintGitHub();
byId('github-connect-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = byId('github-token');
  const token = input?.value.trim() || '';
  if (!token) {
    githubStatus('Paste a GitHub token first. Create one with the link above.', true);
    return;
  }
  if (input) input.value = '';
  githubStatus('Checking the token…');
  try {
    const { account, saved, replaced } = await goliathGitHub.connect(token);
    const missing = goliathGitHub.missingScopes(account.scopes, token);
    const count = account.repos.length;
    const total = saved.repos.length;
    githubStatus((replaced ? 'Updated the token for ' : 'Connected ') + account.login + '. It can change ' + count + (count === 1 ? ' repository' : ' repositories')
      + (saved.accounts.length > 1 ? ' (' + total + ' across your accounts)' : '') + '. Pick one from the repository chip in the command box.'
      + (missing.length ? ' This classic token lacks the ' + missing.join(' and ') + ' scope, so some changes will be refused.' : ''), missing.length > 0);
  } catch (error) {
    githubStatus(error.message, true);
  }
});
byId('github-repo')?.addEventListener('change', (event) => chooseRepo(event.target.value));
byId('repo-pick')?.addEventListener('change', (event) => {
  const value = event.target.value;
  if (value === '__manage' || value === '__refresh') {
    paintGitHub();
    if (value === '__manage') openGitHubSettings();
    else refreshGitHubRepos();
    return;
  }
  chooseRepo(value);
});
byId('github-ask')?.addEventListener('change', (event) => {
  goliathGitHub.ask(event.target.checked);
  githubStatus(event.target.checked
    ? 'Goliath shows each change and waits for Allow.'
    : 'Goliath now commits, opens pull requests and merges without asking. Turn this back on to review each change.');
});

// Drafts stay in memory and follow their own thread, even across a project switch.
let draftId;
const drafts = new Map();
function switchDraft(next, originalDraft) {
  if (draftId && draftId !== next) {
    const draft = originalDraft ?? promptInput.value;
    if (draft) drafts.set(draftId, draft);
    else drafts.delete(draftId);
    promptInput.value = drafts.get(next) || '';
    window.goliathDisplay?.showReply('');
    setFeedback('idle', '');
    sizePrompt();
  }
  draftId = next;
}
const chat = setupChat({
  session,
  persist,
  setFeedback,
  isRunning: () => Boolean(activeRun) || connecting,
  onThreadChange: switchDraft,
  getDraft: () => promptInput.value,
  getModel: runModel,
  fillPrompt,
  beginRun,
  commitGitHub,
  onReplyText(text, added) {
    if (added > 0) window.goliathDisplay?.pulse(Math.min(0.45, 0.14 + added * 0.03));
    if (activeRun && !activeRun.replying) {
      activeRun.replying = true;
      setFeedback('running', activeRun.label + ' is replying…');
    }
    speaker.feed(text.replace(/```goliath-edit[\s\S]*$/i, ''), false);
  },
  finish: finishRun,
  /* An agent's progress shows around the orb and in the activity log as it works. */
  onAgentStep(run, progress) {
    if (activeRun !== run || !run.agent) return;
    const text = run.agent.name + (progress.final ? ' · writing the report' : ' · step ' + progress.step + ' of ' + progress.max);
    run.replying = false;
    setFeedback('running', text + '…');
    window.goliathDisplay?.commandState(text, true);
    if (progress.step > 1) window.goliathDisplay?.push(text, 'running');
  },
  onAgentPlan(run, plan) {
    if (activeRun !== run || !run.agent) return;
    const done = plan.filter((step) => step.status === 'done').length;
    const current = plan.find((step) => step.status === 'running') || plan.find((step) => step.status === 'pending');
    window.goliathDisplay?.push('Plan ' + done + '/' + plan.length + (current ? ' · ' + current.title : ' · all done'), done === plan.length ? 'complete' : 'running');
  }
});

const projectsDialog = byId('projects');
const projectName = byId('project-name');
const searchProjects = byId('project-search');
function currentProject() {
  return session.projects.find((project) => project.id === session.currentProjectId) || session.projects[0];
}

function paintMode() {
  const projectMode = session.mode === 'project';
  byId('mode-project').setAttribute('aria-pressed', String(projectMode));
  byId('mode-chat').hidden = !projectMode;
  byId('project-chip').hidden = !projectMode;
  byId('project-chip-name').textContent = currentProject().name;
  byId('chat-mode').querySelector('span').textContent = projectMode ? 'Project · ' + currentProject().name : 'Temporary chat';
  projectName.value = currentProject().name === 'Untitled' ? '' : currentProject().name;
  chat.refresh();
  setFeedback('idle', '');
}

function choice(label, detail, handler) {
  const button = document.createElement('button');
  button.type = 'button';
  const name = document.createElement('span');
  name.textContent = label;
  const note = document.createElement('small');
  note.textContent = detail;
  button.append(name, note);
  button.addEventListener('click', handler);
  return button;
}
function unusedProject(project) {
  return !drafts.has(project.currentThreadId) && !(draftId === project.currentThreadId && promptInput.value) && project.name === 'Untitled' && !project.instructions && project.threads.length === 1 && !project.threads[0].messages.length;
}
function chooseThread(project, thread) {
  if (activeRun || connecting) {
    window.scrollTo(0, 0);
    return setFeedback('error', 'Finish the current command or connection before switching threads.');
  }
  session.currentProjectId = project.id;
  project.currentThreadId = thread.id;
  session.mode = 'project';
  persist();
  paintMode();
  projectsDialog.close();
  window.scrollTo(0, 0);
}
function listProjects() {
  const list = byId('project-results');
  const query = searchProjects.value.trim().toLowerCase();
  list.replaceChildren();
  for (const project of session.projects) {
    if (unusedProject(project) && session.mode === 'chat') continue;
    const threads = query ? project.threads.filter((thread) =>
      [project.name, thread.title].some((value) => value.toLowerCase().includes(query)) ||
      thread.messages.some((message) => message.content.toLowerCase().includes(query))
    ) : [project.threads.find((thread) => thread.id === project.currentThreadId) || project.threads[0]];
    for (const thread of threads) {
      const button = choice(project.name, thread.title, () => chooseThread(project, thread));
      if (session.mode === 'project' && project.id === session.currentProjectId && thread.id === project.currentThreadId) button.setAttribute('aria-current', 'true');
      list.append(button);
    }
  }
  if (!list.childElementCount) list.textContent = query ? 'No matching conversations.' : 'No saved projects yet.';
}
function openProjects() {
  if (activeRun || connecting) return;
  searchProjects.value = '';
  byId('project-status').textContent = '';
  byId('project-save').hidden = session.mode !== 'chat' || !session.chatThread.messages.length;
  listProjects();
  if (!projectsDialog.open) showSheet(projectsDialog);
  projectsDialog.querySelector('.sheet-body').scrollTop = 0;
}
function createProject(saveChat) {
  if (activeRun || connecting) return;
  const blank = session.projects.find((project) => unusedProject(project) && (session.mode !== 'project' || project !== currentProject()));
  if (session.projects.length >= threadLimit && !blank) {
    openProjects();
    byId('project-status').textContent = 'Project limit reached. Remove an old project or start a thread in an existing one.';
    return;
  }
  const project = blank || emptyProject('Untitled');
  if (saveChat) {
    // Move the current thread, preserving tool proposals, drafts and message identities.
    project.name = session.chatThread.title;
    project.threads = [session.chatThread];
    project.currentThreadId = session.chatThread.id;
    session.chatThread = emptyThread();
  }
  if (!blank) session.projects.unshift(project);
  session.currentProjectId = project.id;
  session.mode = 'project';
  persist();
  paintMode();
  openProjects();
  projectName.focus();
  projectName.select();
}

byId('mode-chat').addEventListener('click', () => {
  if (activeRun || connecting) return;
  session.mode = 'chat';
  persist();
  paintMode();
  projectsDialog.close();
});
for (const id of ['mode-project', 'project-chip', 'chat-mode']) byId(id).addEventListener('click', openProjects);
byId('project-new').addEventListener('click', () => createProject(false));
byId('project-save').addEventListener('click', () => createProject(true));
byId('save-chat').addEventListener('click', () => createProject(true));
byId('project-delete').addEventListener('click', () => {
  if (session.mode !== 'project' || activeRun || connecting) return;
  const current = currentProject();
  if (!window.confirm('Delete “' + current.name + '” and all its threads from this device? This cannot be undone.')) return;
  session.projects = session.projects.filter((item) => item !== current);
  if (!session.projects.length) session.projects.push(emptyProject('Untitled'));
  session.currentProjectId = session.projects[0].id;
  session.mode = 'chat';
  persist();
  paintMode();
  for (const thread of current.threads) drafts.delete(thread.id);
  openProjects();
});
byId('new-thread').addEventListener('click', () => chat.newThread());
searchProjects.addEventListener('input', listProjects);
projectName.addEventListener('input', () => {
  if (session.mode !== 'project') return;
  currentProject().name = projectName.value.trim() || 'Untitled';
  byId('project-chip-name').textContent = currentProject().name;
  byId('chat-mode').querySelector('span').textContent = 'Project · ' + currentProject().name;
  listProjects();
  persist();
});
projectName.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing) projectsDialog.close();
});
for (const id of ['thread-new', 'thread-delete', 'thread-branch', 'thread-id']) {
  byId(id).addEventListener(id === 'thread-id' ? 'change' : 'click', listProjects);
}
byId('chat-clear').addEventListener('click', () => {
  if (!window.confirm('Clear this temporary conversation? Save it as a project first if you want to keep it.')) return;
  if (chat.newThread()) setFeedback('idle', '');
});
paintMode();
updateTarget();

function stopEverything() {
  connectTicket += 1;
  if (connecting) {
    connectRequest?.abort();
    connecting = false;
    showBusy();
    setFeedback('stopped', 'Canceled.');
  }
  if (activeRun) activeRun.controller.abort();
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (activeRun || connecting) return;
  const command = promptInput.value.trim();
  if (!command) {
    setFeedback('error', 'Enter a command.');
    promptInput.focus();
    settleVoiceTurn();
    return;
  }
  const picked = chat.isEditing() ? null : repoCommand(command);
  if (picked) {
    promptInput.value = '';
    sizePrompt();
    chat.recordExchange(command, picked.message);
    setFeedback(picked.ok ? 'complete' : 'error', picked.message);
    if (speaker.conversation()) speaker.complete(picked.message);
    else settleVoiceTurn();
    return;
  }
  if (!runModel() && goliathAgents.active()?.model) {
    updateTarget();
    openModelSetup();
    setFeedback('error', 'The agent’s model needs its cloud key. Your command is still here.');
    settleVoiceTurn();
    return;
  }
  if (!runModel()) {
    const ticket = ++connectTicket;
    connectRequest = new AbortController();
    connecting = true;
    showBusy();
    setFeedback('running', 'Connecting to the model on this device…');
    let failure = '';
    try {
      await connectForCommand(ticket);
    } catch (error) {
      failure = error.message;
    }
    if (ticket !== connectTicket) {
      settleVoiceTurn();
      return;
    }
    connecting = false;
    showBusy();
    if (command !== promptInput.value.trim()) {
      setFeedback('idle', 'Command changed while connecting. Send when ready.');
      settleVoiceTurn();
      return;
    }
    if (!localModel) {
      openModelSetup();
      const message = failure || 'Choose a model, then send your command again.';
      byId('model-status').textContent = message;
      setFeedback('error', message);
      if (speaker.conversation()) speaker.complete(message);
      else settleVoiceTurn();
      return;
    }
  }
  const run = beginRun(command);
  if (!run) {
    settleVoiceTurn();
    return;
  }
  promptInput.value = '';
  sizePrompt();
  finishRun(run, await chat.send(run));
});

promptInput.addEventListener('input', sizePrompt);
promptInput.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  form.requestSubmit();
});

function finishRun(run, outcome) {
  if (!run || activeRun !== run) return;
  const result = outcome?.result || 'error';
  const detailText = outcome?.text || '';
  clearTimeout(run.timeout);
  activeRun = null;
  setRunning(false);
  chat.renderThread(true);
  sizePrompt();
  if (result === 'stopped') {
    speaker.abandon();
    setFeedback('stopped', outcome.restored ? 'Stopped. Your previous reply is still here.' : detailText.trim() ? 'Stopped. The partial reply was kept.' : 'Stopped before the model replied.');
    record('Stopped · ' + run.label, 'stopped');
    return;
  }
  if (result === 'error') {
    const message = detailText || 'The model request failed.';
    setFeedback('error', message);
    window.goliathDisplay?.showReply(message, 'error');
    record('Failed · ' + run.label, 'error');
    if (speaker.conversation()) speaker.complete(message);
    else speaker.abandon();
    return;
  }
  speaker.complete(detailText);
  if (session.mode !== 'chat') completed += 1;
  const summary = outcome.meta ? 'Reply ready · ' + outcome.meta : 'Reply ready';
  setFeedback('complete', '');
  record('Completed · ' + run.label, 'complete');
  window.goliathDisplay?.showReply(summary);
}

stopButton.addEventListener('click', stopEverything);

document.addEventListener('keydown', (event) => {
  if (document.querySelector('dialog[open]') || event.defaultPrevented || event.isComposing) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    openCommands();
    return;
  }
  const target = event.target;
  const typing = target instanceof HTMLElement && /^(?:INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
  if (event.key === 'Escape') {
    if (activeRun || connecting) {
      event.preventDefault();
      stopEverything();
    } else if (chat.cancelEdit()) {
      event.preventDefault();
    }
    return;
  }
  if (event.key === '/' && !typing && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault();
    promptInput.focus();
  }
});

const models = setupLocalModels(setExecutionModel);
setupDevices(models);
const cloud = setupCloudModels(models);
setupModelPicker();

function availableModels() {
  const local = models.choices().map((model) => {
    const endpoint = model.endpoint;
    const destination = endpoint.addressSpace === 'loopback' ? 'Local' : new URL(endpoint.base).host;
    const support = model.toolSupport == null ? '' : model.toolSupport ? ' · Tools' : ' · No tools';
    return {
      id: model.id, source: model.source, base: endpoint.base,
      detail: destination + ' · ' + model.source + support,
      choose: () => models.connect(model)
    };
  });
  return local.concat(cloud.choices().map((model) => ({ ...model, detail: 'Cloud · ' + model.source })));
}

// Match version punctuation and spacing without modifying the ID sent to the provider.
function modelMatcher(query) {
  const compact = (value) => value.toLowerCase().replace(/[\s._/-]+/g, '');
  const terms = query.trim().split(/\s+/).map(compact).filter(Boolean);
  return (id, detail) => {
    const label = compact(id + ' ' + detail);
    return terms.every((term) => label.includes(term));
  };
}

function setupModelPicker() {
  const picker = byId('model-picker');
  const search = byId('model-search');
  const list = byId('model-results');
  const count = byId('model-count');
  const source = byId('model-source');
  const favorite = byId('favorite-model');
  const storage = profileKey('goliath.favoriteModels.v1');
  // Use the displayed destination and model ID. Never persist an endpoint token.
  const identity = model => JSON.stringify([model.source, model.detail.split(' · ')[0], model.id]);
  const favorites = new Set();
  try {
    const saved = JSON.parse(localStorage.getItem(storage));
    if (Array.isArray(saved)) for (const item of saved) if (typeof item === 'string') favorites.add(item);
  } catch { /* Catalog browsing works without storage. */ }
  let catalog = [];
  let activeEntry;
  favorite.onclick = () => {
    if (!activeEntry) return;
    const key = identity(activeEntry);
    const wasSaved = favorites.has(key);
    if (wasSaved) favorites.delete(key);
    else favorites.add(key);
    try { localStorage.setItem(storage, JSON.stringify([...favorites])); }
    catch {
      if (wasSaved) favorites.add(key);
      else favorites.delete(key);
      count.textContent = 'Could not save favorites. Check device storage.';
      return;
    }
    refresh();
  };
  source.onchange = () => render();
  function render(limit = 24) {
    const matches = modelMatcher(search.value);
    const results = catalog.filter(model => {
      if (source.value === 'favorites' && !model.favorite) return false;
      if (source.value.startsWith('source:') && source.value !== 'source:' + model.source) return false;
      return matches(model.id, model.detail);
    });
    const exact = search.value.trim().toLowerCase();
    if (exact) results.sort((a, b) => Number(b.id.toLowerCase() === exact) - Number(a.id.toLowerCase() === exact));
    const pinned = goliathAgents.active()?.model;
    const buttons = results.slice(0, limit).map((model) => {
      const button = choice(model.cloud ? model.id : modelLabel(model.id), model.detail, model.choose);
      button.dataset.kind = model.cloud ? 'cloud' : 'local';
      if (model.favorite) {
        button.dataset.favorite = 'true';
        button.querySelector('small').prepend('★ ');
      }
      button.title = model.id + ' · ' + model.detail;
      button.disabled = Boolean(pinned);
      if (model.current) button.setAttribute('aria-current', 'true');
      return button;
    });
    const previousTop = list.scrollTop;
    list.replaceChildren(...buttons);
    if (results.length > limit) {
      const more = choice('Show more', (results.length - limit) + ' left', () => {
        render(limit + 24);
        list.children[limit]?.focus({ preventScroll: true });
      });
      list.append(more);
    }
    count.textContent = results.length ? results.length + (results.length === 1 ? ' model' : ' models') : 'No matches. Try a different name or provider.';
    list.scrollTop = limit > 24 ? previousTop : 0;
  }
  function refresh() {
    catalog = availableModels();
    byId('choose-cloud').hidden = !catalog.some((item) => item.cloud);
    byId('choose-local').hidden = !catalog.some((item) => !item.cloud);
    picker.hidden = !catalog.length;
    const active = runModel();
    for (const entry of catalog) {
      entry.current = entry.id === active?.id && entry.base === active.endpoint.base;
      entry.favorite = favorites.has(identity(entry));
    }
    activeEntry = catalog.find(entry => entry.current);
    favorite.hidden = !activeEntry;
    favorite.textContent = activeEntry?.favorite ? '★ Favorited' : '☆ Favorite';
    favorite.setAttribute('aria-pressed', String(!!activeEntry?.favorite));
    favorite.title = activeEntry ? 'Toggle favorite for ' + activeEntry.id : '';
    favorite.setAttribute('aria-label', favorite.title);
    const filter = source.value;
    const options = [new Option('All models', '')];
    const total = catalog.filter(entry => entry.favorite).length;
    if (total) options.push(new Option('Favorites (' + total + ')', 'favorites'));
    for (const name of new Set(catalog.map(model => model.source))) {
      options.push(new Option(name, 'source:' + name));
    }
    source.replaceChildren(...options);
    source.value = options.some(option => option.value === filter) ? filter : '';
    source.hidden = !total && options.length <= 2;
    catalog.sort((a, b) => Number(b.current) - Number(a.current) || Number(b.favorite) - Number(a.favorite));
    render();
    updateTarget();
  }
  search.addEventListener('input', () => render());
  picker.addEventListener('keydown', (event) => navigateChoices(event, search, list));
  settingsDialog.addEventListener('sectionchange', () => {
    if (['model-setup-panel', 'settings-agents', 'settings-cloud'].includes(settingsPicker.value)) cloud.sync();
    if (settingsPicker.value === 'model-setup-panel') {
      search.value = '';
      source.value = '';
      refresh();
      if (!picker.hidden && !goliathAgents.active()?.model && matchMedia('(pointer:fine)').matches) {
        queueMicrotask(() => search.focus({ preventScroll: true }));
      }
    }
  });
  models.onChange(refresh);
  models.onCatalog(refresh);
  cloud.onCatalog(refresh);
  cloud.onCatalog(() => {
    if (byId('commands').open) byId('command-search').oninput?.();
  });
}

function navigateChoices(event, search, list) {
  if (event.isComposing || event.defaultPrevented) return;
  const item = event.target.closest('.choices button');
  if (!item && event.target !== search) return;
  if (event.key === 'ArrowDown') (item?.nextElementSibling || list.firstElementChild)?.focus();
  else if (event.key === 'ArrowUp') (item ? item.previousElementSibling || search : list.lastElementChild)?.focus();
  else if (event.key === 'Enter' && event.target === search) list.firstElementChild?.click();
  else return;
  event.preventDefault();
}

setupDesktopModels(models);
byId('add-cloud-key').addEventListener('click', () => {
  openSettings('settings-cloud');
  byId('cloud-key').focus();
});
if (location.hash === '#devices') openSettings('settings-connections');
else if (location.hash === '#models' || (goliathAppShell && !localModel)) openModelSettings();

function enginePhase() {
  return window.goliathDisplay?.phase?.() || 'idle';
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function connectForCommand(ticket) {
  if (localModel) return localModel;
  await models.connectIfReady(connectRequest.signal);
  if (ticket !== connectTicket || localModel) return localModel;
  const phase = enginePhase();
  if (phase !== 'download' && phase !== 'loading' && phase !== 'ready') return null;
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline && ticket === connectTicket) {
    setFeedback('running', 'Waiting for the model to finish loading…');
    await wait(1500);
    if (ticket !== connectTicket) return null;
    if (enginePhase() === 'error') throw new Error('The model did not start. Download it again from model setup.');
    if (enginePhase() === 'ready') {
      await models.connectIfReady(connectRequest.signal);
      if (localModel) return localModel;
    }
  }
  return localModel;
}

window.goliathConnectModel = () => {
  if (!localModel) models.connectIfReady();
};
if (goliathAppShell) setTimeout(() => { if (!localModel) models.connectIfReady(); }, 1200);

function enableVoiceControl() {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const button = byId('voice');
  const label = byId('voice-label');
  const talkButton = byId('voice-chat');
  const talkLabel = byId('voice-chat-label');
  const status = byId('voice-status');
  let listener = null;
  let talking = false;
  let talkGen = 0;

  function report(message, state = 'idle') {
    status.dataset.state = state;
    status.textContent = message;
  }

  const inApp = /GoliathApp/.test(navigator.userAgent || '');
  const nativeVoice = inApp && window.GoliathNative && typeof window.GoliathNative.requestMicrophone === 'function';
  const webRecognition = typeof Recognition === 'function' && window.isSecureContext;
  const canRecord = window.isSecureContext && Boolean(navigator.mediaDevices) && typeof navigator.mediaDevices.getUserMedia === 'function'
    && typeof (window.AudioContext || window.webkitAudioContext) === 'function';
  if (!webRecognition && !nativeVoice && !canRecord) {
    button.disabled = true;
    if (talkButton) talkButton.disabled = true;
    report('Voice input is unavailable in this browser. You can still type a command.');
    return;
  }

  function handleSpeech(spoken, fromTalk) {
    const words = spoken.trim().replace(/\s+/g, ' ');
    const intent = words.toLowerCase().replace(/[.!?]+$/, '');
    if (fromTalk && /^(?:(?:stop|end|cancel) (?:the )?(?:voice chat|talk|talking|conversation)|stop talking)$/.test(intent)) {
      return 'stop-talk';
    }
    if (!fromTalk) {
      const picked = repoCommand(words);
      if (picked) {
        report(picked.message);
        return 'stay';
      }
    }
    const route = /^(?:open|show|go to) (?:the )?(overview|(?:local )?models|connectors|devices|settings|github|activity|projects|agents|commands|plan|checklist)$/.exec(intent);
    if (route) {
      const name = route[1].replace('local ', '');
      if (name === 'checklist') {
        location.href = new URL('checklist.html', document.baseURI).href;
        report('Opened the build checklist.');
        return 'stay';
      }
      if (name === 'settings' || name === 'connectors' || name === 'devices' || name === 'github') {
        openSettings(name === 'settings' ? 'model-setup-panel' : 'settings-connections');
        if (name === 'github') byId('github-connection')?.setAttribute('open', '');
        if (name === 'devices') byId('phone-connection').open = true;
        report(name === 'github' ? 'GitHub is open in Settings.' : name === 'devices' ? 'Settings is open. A model on another phone is under Connections.' : 'Settings is open.');
        return 'stay';
      }
      if (name === 'models') {
        openModelSetup();
        report('Model setup is open.');
        return 'stay';
      }
      if (['projects', 'agents', 'commands'].includes(name)) {
        if (name === 'projects') openProjects();
        if (name === 'agents') openSettings('settings-agents');
        if (name === 'commands') openCommands();
        report('Opened ' + name + '.');
        return 'stay';
      }
      if (name === 'activity') {
        byId('open-activity').click();
        report('Activity is open.');
        return 'stay';
      }
      promptInput.focus();
      report('Everything is on this screen. Say the command you want to run.');
      return 'stay';
    }
    if (/^(?:new|start a new|clear) (?:thread|chat|conversation)$/.test(intent)) {
      report(chat.newThread() ? 'Started a new thread.' : 'Wait for the current reply to finish first.');
      return 'stay';
    }
    if (/^(?:stop|cancel)(?: (?:the )?(?:request|generation|model))?$/.test(intent)) {
      if (activeRun || connecting) {
        stopEverything();
        report('Canceled the model request.');
      } else {
        report('No request is running.');
      }
      return 'stay';
    }
    if (fromTalk) {
      const spokenRun = /^(?:run|execute)(?:[,:]?\s+(.+))?$/i.exec(words.replace(/[.!?]+$/, ''));
      const message = (spokenRun && spokenRun[1] ? spokenRun[1] : words).slice(0, promptInput.maxLength);
      promptInput.value = message;
      sizePrompt();
      if (!promptInput.value.trim()) {
        report('Say what you want to ask.');
        return 'stay';
      }
      form.requestSubmit(runButton);
      report('Sent to Goliath.');
      return 'ran';
    }

    const run = /^(?:run|execute)(?:[,:]?\s+(.+))?$/i.exec(words.replace(/[.!?]+$/, ''));
    if (run && (activeRun || connecting)) {
      report('A request is already running.');
      return 'stay';
    }
    const draft = run ? run[1] : words;
    const useDraft = run && (!draft || /^(?:the )?command$/i.test(draft));
    if (!useDraft) {
      promptInput.value = draft.slice(0, promptInput.maxLength);
      sizePrompt();
      if (draft.length > promptInput.maxLength) {
        report('The transcript was shortened. Review it before running.');
        return 'stay';
      }
    }
    if (run) {
      if (!promptInput.value.trim()) {
        report('Dictate a command first, or say “Run” followed by a request.');
        return 'stay';
      }
      form.requestSubmit(runButton);
      report('Running the voice command.');
      return 'ran';
    }
    report('Dictation added to the command box.');
    return 'stay';
  }

  function paintTalk() {
    if (!talkButton) return;
    talkButton.setAttribute('aria-pressed', String(talking));
    talkButton.setAttribute('aria-label', talking ? 'Stop voice chat' : 'Start voice chat');
    if (talkLabel) talkLabel.textContent = talking ? 'On' : 'Talk';
    button.disabled = talking;
  }

  function release() {
    if (listener) clearTimeout(listener.timeout);
    listener = null;
    button.removeAttribute('data-listening');
    talkButton?.removeAttribute('data-listening');
    label.textContent = 'Voice';
    if (talking && talkLabel) talkLabel.textContent = 'On';
  }

  function stopListen() {
    if (!listener) return;
    if (listener.recorder) {
      listener.cancel();
      release();
      return;
    }
    if (listener.native && window.GoliathNative && typeof window.GoliathNative.stopVoice === 'function') {
      window.GoliathNative.stopVoice();
    }
    const recognition = listener.recognition;
    release();
    if (recognition) {
      try { recognition.abort(); } catch { /* The recognizer had already stopped. */ }
    }
  }

  function scheduleListen() {
    const gen = ++talkGen;
    setTimeout(() => {
      if (gen !== talkGen || !talking || listener || activeRun || connecting) return;
      if (document.querySelector('dialog[open]') || speaker.busy()) return;
      beginListen(true);
    }, 600);
  }

  function endTalk(message) {
    talking = false;
    talkGen += 1;
    speaker.setConversation(false);
    paintTalk();
    stopListen();
    if (activeRun || connecting) stopEverything();
    speaker.abandon();
    if (message) report(message);
  }

  function finishUtterance(words, conversation) {
    if (!words) {
      if (conversation && talking) scheduleListen();
      else report('No speech captured. Tap Voice to try again.');
      return;
    }
    const outcome = handleSpeech(words, conversation);
    if (outcome === 'stop-talk') endTalk('Voice chat is off.');
    else if (outcome !== 'ran' && talking) scheduleListen();
  }

  function armTalk() {
    report('Voice chat is on.', 'listening');
    if (activeRun || connecting || speaker.busy()) return;
    if (speaker.cue("I'm listening.")) return;
    scheduleListen();
  }

  const errors = {
    'not-allowed': 'Microphone access was denied. Allow it in your browser’s site settings to use voice.',
    'service-not-allowed': 'The browser blocked its speech recognition service.',
    'audio-capture': 'No microphone is available. Check your device’s microphone settings.',
    'no-speech': 'No speech detected. Tap Voice and try again.',
    network: 'Speech recognition could not reach its service. Try again or type your command.',
    'language-not-supported': 'This browser cannot recognize English voice commands.'
  };

  function hasMicrophone() {
    return typeof window.GoliathNative.hasMicrophone !== 'function' || window.GoliathNative.hasMicrophone();
  }

  function beginNative(conversation) {
    listener = { recognition: null, native: true, conversation, timeout: undefined, received: false };
    const target = conversation && talkButton ? talkButton : button;
    target.setAttribute('data-listening', '');
    if (!conversation) label.textContent = 'Stop listening';
    report('Listening…', 'listening');
    listener.timeout = setTimeout(() => {
      if (!listener?.native) return;
      if (conversation && talking) {
        stopListen();
        scheduleListen();
        return;
      }
      stopListen();
      report('Listening timed out. Tap Voice to try again.');
    }, conversation ? 20000 : 15000);
    window.GoliathNative.startVoice();
  }

  function beginWeb(conversation) {
    let recognition;
    try {
      recognition = new Recognition();
      recognition.lang = 'en-US';
      recognition.continuous = false;
      recognition.interimResults = false;
    } catch {
      const message = 'Speech recognition could not start. You can still type a command.';
      if (conversation) endTalk(message);
      else report(message, 'error');
      return;
    }

    listener = { recognition, native: false, conversation, timeout: undefined, received: false };
    const target = conversation && talkButton ? talkButton : button;
    target.setAttribute('data-listening', '');
    if (!conversation) label.textContent = 'Stop listening';
    report(conversation ? 'Listening… tap Talk to stop.' : 'Starting microphone…', 'listening');

    recognition.onstart = () => {
      if (listener?.recognition !== recognition) return;
      report('Listening…', 'listening');
      listener.timeout = setTimeout(() => {
        if (listener?.recognition !== recognition) return;
        if (conversation && talking) {
          stopListen();
          scheduleListen();
          return;
        }
        stopListen();
        report('Listening timed out. Tap Voice to try again.');
      }, conversation ? 20000 : 15000);
    };
    recognition.onresult = (event) => {
      if (listener?.recognition !== recognition || listener.received) return;
      const result = event.results[event.resultIndex];
      const words = result?.[0]?.transcript.trim();
      if (!result?.isFinal || !words) return;
      listener.received = true;
      const mode = listener.conversation;
      release();
      try { recognition.stop(); } catch { /* onend follows the result. */ }
      finishUtterance(words, mode);
    };
    recognition.onerror = (event) => {
      if (listener?.recognition !== recognition) return;
      const mode = listener.conversation;
      const received = listener.received;
      release();
      if (received) return;
      const hard = event.error === 'not-allowed' || event.error === 'service-not-allowed' || event.error === 'audio-capture' || event.error === 'language-not-supported';
      if (mode && talking && !hard) {
        scheduleListen();
        return;
      }
      const message = errors[event.error] || 'Speech recognition ended. Tap Voice to try again.';
      if (mode && talking) endTalk(message);
      else report(message, 'error');
    };
    recognition.onend = () => {
      if (listener?.recognition !== recognition) return;
      const mode = listener.conversation;
      const received = listener.received;
      release();
      if (received) return;
      if (mode && talking) scheduleListen();
      else report('No speech captured. Tap Voice to try again.');
    };

    try {
      recognition.start();
    } catch {
      release();
      const message = 'Speech recognition could not start. You can still type a command.';
      if (conversation) endTalk(message);
      else report(message, 'error');
    }
  }

  /* The listening engine to record for, or null to use the built-in recognizer. */
  function recordEngine() {
    if (!canRecord) return null;
    const settings = goliathVoices.readSettings(window.localStorage);
    const engine = settings.listen;
    if (!engine || engine === 'device' || !goliathVoices.ears[engine]) return null;
    let keys = {};
    try {
      const store = typeof readCloudStore === 'function' ? readCloudStore() : null;
      keys = { openai: store?.keys?.openai || '', gemini: store?.keys?.gemini || '' };
    } catch { /* No cloud keys. */ }
    if (engine === 'openai' && !keys.openai) return null;
    if (engine === 'gemini' && !keys.gemini) return null;
    if (engine === 'elevenlabs' && !settings.elevenKey) return null;
    return { engine, settings, keys };
  }

  /* Records with the microphone, ends the turn when the speaker goes quiet, then asks the chosen engine for the words. */
  async function beginRecorder(conversation, choice) {
    const mine = {
      recorder: true, conversation, timeout: undefined, received: false, heard: false, transcribing: false,
      cancel() {},
      finish() {
        mine.cancel();
        release();
        report('Listening canceled.');
      }
    };
    listener = mine;
    const target = conversation && talkButton ? talkButton : button;
    target.setAttribute('data-listening', '');
    if (!conversation) label.textContent = 'Stop listening';
    report(conversation ? 'Listening… tap Talk to stop.' : 'Starting microphone…', 'listening');
    const engineLabel = goliathVoices.ears[choice.engine].label;
    let stream = null;
    let context = null;
    let processor = null;
    let closed = false;
    const aborter = new AbortController();
    const close = () => {
      if (closed) return;
      closed = true;
      try { processor?.disconnect(); } catch { /* Already disconnected. */ }
      if (processor) processor.onaudioprocess = null;
      for (const track of stream?.getTracks?.() || []) track.stop();
      context?.close?.().catch?.(() => {});
    };
    mine.cancel = () => {
      close();
      aborter.abort();
    };
    const fail = (message, hard) => {
      if (listener === mine) release();
      if (conversation && talking && !hard) {
        report(message, 'error');
        scheduleListen();
      } else if (conversation && talking) endTalk(message);
      else report(message, 'error');
    };
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch (error) {
      if (listener !== mine) return;
      const denied = error?.name === 'NotAllowedError' || error?.name === 'SecurityError';
      fail(denied ? errors['not-allowed'] : errors['audio-capture'], true);
      return;
    }
    if (listener !== mine) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    let gate;
    try {
      const Context = window.AudioContext || window.webkitAudioContext;
      context = new Context();
      if (context.state === 'suspended') await context.resume().catch(() => {});
      const source = context.createMediaStreamSource(stream);
      processor = context.createScriptProcessor(4096, 1, 1);
      gate = goliathVoices.speechGate(context.sampleRate, {
        endSilence: conversation ? 900 : 1300,
        waitLimit: conversation ? 20000 : 15000
      });
      source.connect(processor);
      processor.connect(context.destination);
    } catch {
      close();
      fail('The microphone could not start. You can still type a command.', true);
      return;
    }
    report(conversation ? 'Listening… tap Talk to stop.' : 'Listening… tap Stop when you’re done.', 'listening');
    let lastPulse = 0;
    const transcribe = async () => {
      if (mine.transcribing) return;
      mine.transcribing = true;
      close();
      if (listener !== mine) return;
      label.textContent = 'Voice';
      report('Understanding…', 'listening');
      let words = '';
      try {
        words = await goliathVoices.transcribe(choice.engine, gate.wav(16000), choice.settings, choice.keys, aborter.signal);
      } catch (error) {
        if (aborter.signal.aborted || listener !== mine) return;
        fail(error?.message || engineLabel + ' could not transcribe that.', false);
        return;
      }
      if (listener !== mine) return;
      mine.received = true;
      release();
      finishUtterance(words, conversation);
    };
    mine.finish = () => {
      if (mine.transcribing) return;
      if (gate.heard) transcribe();
      else {
        mine.cancel();
        release();
        report('Listening canceled.');
      }
    };
    processor.onaudioprocess = (event) => {
      if (closed || listener !== mine) return;
      const samples = event.inputBuffer.getChannelData(0);
      const state = gate.push(samples);
      mine.heard = gate.heard;
      const now = performance.now();
      if (now - lastPulse > 90) {
        lastPulse = now;
        const level = gate.level(samples);
        if (level > 0.02) window.goliathDisplay?.pulse(Math.min(0.4, level * 2));
      }
      if (state === 'done') transcribe();
      else if (state === 'timeout') {
        close();
        release();
        if (conversation && talking) scheduleListen();
        else report('No speech detected. Tap Voice and try again.');
      }
    };
  }

  function beginListen(conversation) {
    if (listener || activeRun || connecting) return;
    if (conversation && (!talking || byId('settings')?.open)) return;
    const choice = recordEngine();
    if (choice) beginRecorder(conversation, choice);
    else if (nativeVoice) beginNative(conversation);
    else if (webRecognition) beginWeb(conversation);
    else {
      const message = 'This browser has no built-in speech recognition. Choose a listening engine under Settings → Voice.';
      if (conversation && talking) endTalk(message);
      else report(message, 'error');
    }
  }

  window.goliathVoicePermission = (granted) => {
    if (listener) return;
    if (!granted) {
      const message = 'Microphone access was denied. Allow the microphone for Goliath in system settings to use voice.';
      if (talking) endTalk(message);
      else report(message, 'error');
      return;
    }
    if (talking) armTalk();
    else beginListen(false);
  };

  window.goliathVoiceResult = (text) => {
    if (!listener?.native || listener.received) return;
    listener.received = true;
    const conversation = listener.conversation;
    const words = String(text || '').trim();
    release();
    finishUtterance(words, conversation);
  };

  window.goliathVoiceError = (message) => {
    if (!listener?.native) return;
    const conversation = listener.conversation;
    const received = listener.received;
    release();
    if (received) return;
    const text = message || '';
    const benign = /no speech|timed out|try again/i.test(text) && !/denied|not available|could not start/i.test(text);
    if (conversation && talking && benign) {
      scheduleListen();
      return;
    }
    if (conversation && talking) endTalk(text || 'Speech recognition ended.');
    else report(text || 'Speech recognition ended. Tap Voice to try again.', 'error');
  };

  button.addEventListener('click', () => {
    if (talking || button.disabled) return;
    if (listener) {
      if (listener.recorder) {
        listener.finish();
        return;
      }
      stopListen();
      report('Listening canceled.');
      return;
    }
    if (nativeVoice && !hasMicrophone()) {
      report('Requesting microphone access…', 'listening');
      window.GoliathNative.requestMicrophone();
      return;
    }
    beginListen(false);
  });

  talkButton?.addEventListener('click', () => {
    if (talking) {
      endTalk('Voice chat is off.');
      return;
    }
    talking = true;
    paintTalk();
    speaker.setConversation(true);
    if (listener) stopListen();
    if (nativeVoice && !hasMicrophone()) {
      report('Requesting microphone access…', 'listening');
      window.GoliathNative.requestMicrophone();
      return;
    }
    armTalk();
  });

  settleVoiceTurn = () => {
    if (talking) scheduleListen();
  };
  speaker.onQuiet(() => {
    if (talking) scheduleListen();
  });
  settingsDialog.addEventListener('sectionchange', () => {
    if (talking || listener) stopListen();
  });
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('close', () => { if (talking) scheduleListen(); });
    dialog.addEventListener('pausevoice', () => { if (talking || listener) stopListen(); });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (!listener && !talking) return;
      stopListen();
      report(talking ? 'Listening paused.' : 'Listening stopped when you left the dashboard.');
      return;
    }
    if (talking) scheduleListen();
  });
  window.addEventListener('pagehide', () => {
    if (talking) endTalk('');
    else stopListen();
  });
  paintTalk();
}

enableVoiceControl();
setupSettings();
setupAgents();
renderModelCatalog();
{
  const applyStatus = window.goliathApplyStatus;
  let seenPhase = '';
  window.goliathApplyStatus = (status) => {
    if (typeof applyStatus === 'function') applyStatus(status);
    if (legacyStatus?.(status)) return;
    if (status?.apkState) showUpdateStep(status.apkState, status.apkPercent);
    else if (goliathAppShell && status?.phase === 'update' && status.detail !== 'A Goliath update is available.') {
      apkProgress = status.percent >= 0 ? 'Downloading update · ' + status.percent + '%' : 'Downloading update…';
      byId('apk-state').textContent = apkProgress;
      byId('apk-state').dataset.state = 'active';
    } else if (goliathAppShell && /^(Update downloaded|Confirm the install|Allow installs|Update verification failed|Goliath is up to date)/.test(status?.detail || '')) {
      apkProgress = status.detail.startsWith('Update downloaded') ? 'Downloaded · Ready to install' : status.detail;
      byId('apk-state').textContent = apkProgress;
      if (installedAppVersion() >= 15 && installedAppVersion() < 18 && status.detail.startsWith('Update downloaded')) {
        byId('download-apk').textContent = 'Install';
      }
    } else if (goliathAppShell && apkProgress.startsWith('Downloading') && status?.phase === 'error') {
      apkProgress = '';
      byId('apk-state').textContent = 'Download interrupted · Will retry';
    }
    if (status?.phase !== 'update') paintModelProgress(status);
    const phase = status && status.phase || '';
    if (phase !== seenPhase) {
      seenPhase = phase;
      if (phase === 'ready' || phase === 'error' || phase === 'idle') renderModelCatalog();
    }
  };
}

function setupSettings() {
  const dialog = byId('settings');
  const list = byId('mcp-list');
  const form = byId('mcp-form');
  const status = byId('mcp-status');
  if (!dialog || !list || !form) return;
  const storageKey = goliathMcp.storageKey;

  function readServers() {
    try {
      const raw = JSON.parse(localStorage.getItem(storageKey) || '[]');
      if (!Array.isArray(raw)) return [];
      return raw.filter((item) => item && typeof item.url === 'string' && typeof item.name === 'string').slice(0, 12);
    } catch {
      return [];
    }
  }

  function writeServers(servers) {
    localStorage.setItem(storageKey, JSON.stringify(servers.slice(0, 12).map((item) => ({
      id: String(item.id || newId()).slice(0, 80),
      name: String(item.name).slice(0, 80),
      url: String(item.url).slice(0, 300),
      token: String(item.token || '').slice(0, 4096),
      detail: String(item.detail || '').slice(0, 180)
    }))));
  }

  function serverUrl(value) {
    const url = new URL(String(value).trim());
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('Use an http or https address without a username or password.');
    }
    return url.origin + url.pathname.replace(/\/+$/, '') + url.search;
  }

  function note(message) {
    if (status) status.textContent = message;
  }

  function render(servers) {
    list.replaceChildren();
    if (!servers.length) {
      const empty = document.createElement('li');
      empty.textContent = 'No MCP servers yet.';
      list.append(empty);
      return;
    }
    for (const server of servers) {
      const item = document.createElement('li');
      const title = document.createElement('strong');
      title.textContent = server.name;
      const address = document.createElement('span');
      address.textContent = server.url;
      const detail = document.createElement('span');
      detail.textContent = server.detail || 'Not checked yet.';
      const actions = document.createElement('div');
      actions.className = 'mcp-actions';
      const check = document.createElement('button');
      check.type = 'button';
      check.textContent = 'Check';
      check.addEventListener('click', () => checkServer(server.id));
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Remove';
      remove.addEventListener('click', () => {
        const next = readServers().filter((item) => item.id !== server.id);
        writeServers(next);
        goliathMcp.reset();
        render(next);
        note('Removed ' + server.name + '.');
      });
      actions.append(check, remove);
      item.append(title, address, detail, actions);
      list.append(item);
    }
  }

  async function probe(server) {
    return goliathMcp.check(server);
  }

  async function checkServer(id) {
    const servers = readServers();
    const server = servers.find((item) => item.id === id);
    if (!server) return;
    note('Checking ' + server.name + '…');
    try {
      server.detail = await probe(server);
      note(server.detail + '.');
    } catch (error) {
      server.detail = error.message;
      note(error.message);
    }
    writeServers(servers);
    render(servers);
  }

  const auto = byId('mcp-auto');
  if (auto) {
    auto.checked = goliathMcp.autoApprove();
    auto.addEventListener('change', () => {
      goliathMcp.autoApprove(auto.checked);
      note(auto.checked ? 'Tools now run without asking.' : 'Each tool call now asks first.');
    });
    /* Reflect changes to the global tool preference on the next visit. */
    settingsDialog.addEventListener('sectionchange', () => {
      auto.checked = goliathMcp.autoApprove();
    });
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    let url;
    try {
      url = serverUrl(byId('mcp-url').value);
    } catch (error) {
      note(error.message);
      return;
    }
    const typed = byId('mcp-name').value.trim().slice(0, 80);
    const name = typed || new URL(url).host;
    const token = byId('mcp-token').value;
    const servers = readServers().filter((item) => item.url !== url);
    const server = { id: newId(), name, url, token, detail: '' };
    servers.unshift(server);
    writeServers(servers);
    goliathMcp.reset();
    form.reset();
    render(readServers());
    checkServer(server.id);
  });

  byId('open-settings').addEventListener('click', () => openSettings());
  byId('add-local-model')?.addEventListener('click', () => {
    if (window.GoliathNative && typeof window.GoliathNative.chooseModel === 'function') {
      window.goliathDisplay?.push('Add local model', 'running');
      window.GoliathNative.chooseModel();
      return;
    }
    modelStatus('Install the Goliath app to add a GGUF from this phone.');
  });
  byId('open-model-settings')?.addEventListener('click', openModelSettings);
  byId('settings-close')?.addEventListener('click', () => dialog.close());
  byId('settings-model-setup')?.addEventListener('click', () => {
    openModelSetup();
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  render(readServers());
}

/* Agents: saved in Settings, picked from the agent picker. */
function setupAgents() {
  const list = byId('agent-list');
  const form = byId('agent-form');
  const pick = byId('agent-pick');
  const chip = byId('agent-chip');
  if (!list || !form || !pick) return;
  const status = byId('agent-status');
  const editId = byId('agent-edit-id');
  const nameInput = byId('agent-name');
  const instructionsInput = byId('agent-instructions');
  const modelSelect = byId('agent-model');
  const toolsSelect = byId('agent-tools');
  const serverBox = byId('agent-servers');
  const stepsInput = byId('agent-steps');
  const autoInput = byId('agent-auto');
  const cancel = byId('agent-cancel');

  function note(message) {
    if (status) status.textContent = message;
  }

  function cloudOptions(selected) {
    const options = [new Option('Use selected model', '')];
    const store = readCloudStore();
    for (const provider of Object.keys(store.keys)) {
      for (const id of store.models[provider] || []) {
        options.push(new Option(cloudProviders[provider].label + ' · ' + id, 'cloud:' + provider + ':' + id));
      }
    }
    if (selected && !options.some((option) => option.value === selected)) {
      options.push(new Option(selected.split(':').slice(1).join(' · ') + ' (key missing)', selected));
    }
    modelSelect.replaceChildren(...options);
    modelSelect.value = selected || '';
  }

  function renderServers(chosen) {
    const servers = goliathMcp.servers();
    serverBox.replaceChildren();
    serverBox.hidden = toolsSelect.value !== 'pick';
    const github = goliathGitHub.connected();
    if (!servers.length && !github) {
      const empty = document.createElement('p');
      empty.className = 'settings-note';
      empty.textContent = 'No tools yet. Connect GitHub under Connections, or add an MCP server.';
      serverBox.append(empty);
      return;
    }
    if (github) {
      const label = document.createElement('label');
      label.className = 'mcp-auto';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = 'github';
      box.checked = chosen.includes('github');
      label.append(box, ' GitHub (your repositories)');
      serverBox.append(label);
    }
    for (const server of servers) {
      const label = document.createElement('label');
      label.className = 'mcp-auto';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = server.id;
      box.checked = chosen.includes(server.id);
      label.append(box, ' ' + server.name);
      serverBox.append(label);
    }
  }

  function describeAgent(agent) {
    const model = agent.model ? agent.model.split(':').slice(2).join(':') : 'chosen model';
    const tools = agent.tools === 'none' ? 'plan only' : agent.tools === 'pick' ? agent.servers.length + ' server' + (agent.servers.length === 1 ? '' : 's') : 'all tools';
    return model + ' · ' + tools + ' · up to ' + agent.steps + ' steps' + (agent.autoRun ? ' · runs tools without asking' : '');
  }

  function paintPick() {
    const agents = goliathAgents.list();
    const active = goliathAgents.active();
    pick.replaceChildren(new Option(agents.length ? 'No agent' : 'Agent', ''), ...agents.map((agent) => new Option(agent.name, agent.id)), new Option(agents.length ? 'Manage agents…' : 'Create an agent…', '__manage'));
    pick.value = active ? active.id : '';
    updateTarget();
    if (chip) {
      chip.toggleAttribute('data-active', Boolean(active));
      chip.title = active ? active.name + ' runs your next command as a goal. ' + describeAgent(active) : 'Run the command as an agent';
    }
  }

  function render() {
    const agents = goliathAgents.list();
    const active = goliathAgents.active();
    list.replaceChildren();
    if (!agents.length) {
      const empty = document.createElement('li');
      empty.textContent = 'No agents yet. Make one below.';
      list.append(empty);
    }
    for (const agent of agents) {
      const item = document.createElement('li');
      const title = document.createElement('strong');
      title.textContent = agent.name + (active?.id === agent.id ? ' · active' : '');
      const detail = document.createElement('span');
      detail.textContent = describeAgent(agent);
      const actions = document.createElement('div');
      actions.className = 'mcp-actions';
      const use = document.createElement('button');
      use.type = 'button';
      use.textContent = active?.id === agent.id ? 'Stop using' : 'Use';
      use.addEventListener('click', () => {
        goliathAgents.active(active?.id === agent.id ? '' : agent.id);
        refresh();
        note(active?.id === agent.id ? 'Commands go straight to the model again.' : agent.name + ' will run your next command.');
      });
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.textContent = 'Edit';
      edit.addEventListener('click', () => fill(agent));
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Remove';
      remove.addEventListener('click', () => {
        goliathAgents.save(goliathAgents.list().filter((item) => item.id !== agent.id));
        if (goliathAgents.active() === null) goliathAgents.active('');
        if (editId.value === agent.id) fill(null);
        refresh();
        note('Removed ' + agent.name + '.');
      });
      actions.append(use, edit, remove);
      item.append(title, actions, detail);
      list.append(item);
    }
  }

  function fill(agent) {
    editId.value = agent ? agent.id : '';
    nameInput.value = agent ? agent.name : '';
    instructionsInput.value = agent ? agent.instructions : '';
    toolsSelect.value = agent ? agent.tools : 'all';
    stepsInput.value = String(agent ? agent.steps : goliathAgents.defaultSteps);
    autoInput.checked = agent ? agent.autoRun : false;
    cloudOptions(agent ? agent.model : '');
    renderServers(agent ? agent.servers : []);
    byId('agent-save').textContent = agent ? 'Save changes' : 'Save agent';
    cancel.hidden = !agent;
    if (agent) nameInput.focus();
  }

  function refresh() {
    render();
    paintPick();
  }

  toolsSelect.addEventListener('change', () => {
    renderServers([...serverBox.querySelectorAll('input:checked')].map((box) => box.value));
  });
  cancel.addEventListener('click', () => fill(null));

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const agents = goliathAgents.list();
    const id = editId.value || newId();
    const agent = goliathAgents.normalize({
      id,
      name: nameInput.value,
      instructions: instructionsInput.value,
      model: modelSelect.value,
      tools: toolsSelect.value,
      servers: [...serverBox.querySelectorAll('input:checked')].map((box) => box.value),
      steps: stepsInput.value,
      autoRun: autoInput.checked
    });
    if (!agent) {
      note('Give the agent a name.');
      return;
    }
    if (agent.tools === 'pick' && !agent.servers.length) {
      note('Tick at least one server, or choose another Tools option.');
      return;
    }
    const index = agents.findIndex((item) => item.id === id);
    if (index >= 0) agents[index] = agent;
    else agents.push(agent);
    if (agents.length > 24) {
      note('Remove an agent before adding another. This device holds up to 24.');
      return;
    }
    try {
      goliathAgents.save(agents);
    } catch {
      note('Agent could not be saved. Check your browser’s available storage.');
      return;
    }
    if (index < 0 && !goliathAgents.active()) goliathAgents.active(agent.id);
    fill(null);
    refresh();
    note(index >= 0 ? 'Saved ' + agent.name + '.' : 'Created ' + agent.name + '. Pick it beside the model to run a command as a goal.');
    window.goliathDisplay?.push((index >= 0 ? 'Updated agent ' : 'Created agent ') + agent.name, 'complete');
  });

  pick.addEventListener('change', () => {
    if (pick.value === '__manage') {
      paintPick();
      openSettings('settings-agents');
      return;
    }
    goliathAgents.active(pick.value);
    const agent = goliathAgents.active();
    refresh();
    setFeedback('idle', agent ? agent.name + ' will take your next command as a goal and work through it in steps.' : 'Commands go straight to the model.');
    window.goliathDisplay?.push(agent ? 'Agent · ' + agent.name : 'Agent off', 'complete');
    chat.refresh();
  });

  /* Cloud keys and MCP servers can change while Settings is open, so read them again each time it opens. */
  cloud.onCatalog(() => {
    if (settingsDialog.open && settingsPicker.value === 'settings-agents') cloudOptions(modelSelect.value);
  });
  settingsDialog.addEventListener('sectionchange', () => {
    if (settingsPicker.value !== 'settings-agents') return;
    cloudOptions(modelSelect.value);
    renderServers([...serverBox.querySelectorAll('input:checked')].map((box) => box.value));
    render();
  });
  const templates = [
    ['Planner', 'Turn my goal into a prioritized plan. Identify dependencies, risks, and a concrete check for each step.'],
    ['Code reviewer', 'Review the supplied changes for bugs, missing tests and regressions. Cite files and lines where possible. Prioritize findings by impact.'],
    ['Troubleshooter', 'Use the symptoms and logs I provide to narrow down the cause. Separate evidence from guesses and give a minimal fix with a verification step.']
  ];
  for (const [name, instructions] of templates) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = name;
    button.addEventListener('click', () => {
      if ((nameInput.value || instructionsInput.value) && !window.confirm('Replace the agent form with this starter? Saved agents stay unchanged.')) return;
      fill(null);
      nameInput.value = name;
      instructionsInput.value = instructions;
      toolsSelect.value = 'none';
      renderServers([]);
      nameInput.focus();
      note('This starter uses no external tools. Choose tools if needed, then save the agent.');
    });
    byId('agent-templates').append(button);
  }
  fill(null);
  refresh();
}

function showSheet(dialog) {
  dialog.dispatchEvent(new Event('pausevoice'));
  dialog.showModal();
}
for (const sheet of document.querySelectorAll('.sheet')) {
  sheet.addEventListener('click', (event) => {
    if (event.target === sheet || event.target.closest('[data-close]')) sheet.close();
  });
}
byId('open-activity').addEventListener('click', () => showSheet(byId('activity')));

// Prompt templates are opt-in. Drafts, history, model choices and credentials are never saved here.
const promptLibrary = (() => {
  const key = profileKey('goliath.prompts.v1');
  const dialog = byId('saved-prompts');
  const browser = byId('prompt-browser');
  const search = byId('prompt-search');
  const results = byId('prompt-results');
  const editor = byId('prompt-editor');
  const name = byId('prompt-name');
  const body = byId('prompt-body');
  const notice = byId('prompt-notice');
  const remove = byId('prompt-delete');
  let editing;
  let snapshot;

  function read(track = true) {
    try {
      const raw = localStorage.getItem(key);
      const saved = JSON.parse(raw || '[]');
      if (!Array.isArray(saved)) throw new Error();
      if (track) snapshot = raw;
      return saved.filter((item) => typeof item?.id === 'string' && typeof item.name === 'string'
        && typeof item.text === 'string' && item.text.length <= promptInput.maxLength);
    } catch {
      if (track) snapshot = undefined;
      notice.textContent = 'Saved prompts are unavailable. Check browser storage.';
      return [];
    }
  }

  function insert(item) {
    const draft = promptInput.value;
    const next = !draft || draft === item.text ? item.text : item.text + '\n\n' + draft;
    if (next.length > promptInput.maxLength) {
      const message = 'Shorten the draft by ' + (next.length - promptInput.maxLength) + ' characters to add this prompt.';
      if (dialog.open) notice.textContent = message;
      else setFeedback('error', message);
      return;
    }
    dialog.close();
    fillPrompt(next);
  }

  function render() {
    const items = read();
    const query = search.value.trim().toLowerCase();
    results.replaceChildren();
    search.hidden = !items.length;
    for (const item of items) {
      if (!(item.name + ' ' + item.text).toLowerCase().includes(query)) continue;
      const row = document.createElement('div');
      const use = choice(item.name, item.text, () => insert(item));
      use.title = 'Insert into command box';
      const edit = document.createElement('button');
      edit.textContent = 'Edit';
      edit.setAttribute('aria-label', 'Edit ' + item.name);
      edit.onclick = () => editPrompt(item);
      row.append(use, edit);
      results.append(row);
    }
    if (!results.childElementCount) results.textContent = items.length
      ? 'No matching prompts.' : 'Save instructions you use often, then insert them into any chat.';
  }

  function browse() {
    editor.hidden = true;
    browser.hidden = false;
    byId('prompt-from-draft').hidden = !promptInput.value.trim();
    notice.textContent = '';
    search.value = '';
    render();
  }

  function editPrompt(item, draft = '') {
    editing = item;
    browser.hidden = true;
    editor.hidden = false;
    name.value = item?.name || '';
    body.value = item?.text || draft;
    remove.hidden = !item;
    remove.textContent = 'Delete';
    notice.textContent = '';
    name.focus();
  }

  function commit(item) {
    try {
      if (snapshot === undefined || localStorage.getItem(key) !== snapshot) {
        notice.textContent = 'Storage changed. Copy your edits and reopen saved prompts.';
        return;
      }
      const items = read().filter((entry) => entry.id !== editing?.id);
      if (item) items.unshift(item);
      if (items.length > 100) {
        notice.textContent = 'You have 100 saved prompts. Delete one to make room.';
        return;
      }
      localStorage.setItem(key, JSON.stringify(items));
      window.dispatchEvent(new Event('workspace-change'));
    } catch {
      notice.textContent = 'Could not save changes. Check browser storage and try again.';
      return;
    }
    browse();
    notice.textContent = item ? 'Prompt saved.' : 'Prompt deleted.';
  }

  editor.onsubmit = (event) => {
    event.preventDefault();
    if (!name.value.trim() || !body.value.trim()) {
      notice.textContent = 'Enter a name and prompt.';
      return;
    }
    commit({ id: editing?.id || newId(), name: name.value.trim(), text: body.value });
  };
  remove.onclick = () => {
    if (remove.textContent === 'Delete') remove.textContent = 'Confirm delete';
    else commit(null);
  };
  byId('prompt-cancel').onclick = browse;
  byId('prompt-create').onclick = () => editPrompt(null);
  byId('prompt-from-draft').onclick = () => editPrompt(null, promptInput.value);
  byId('open-prompts').onclick = () => {
    browse();
    showSheet(dialog);
    if (!search.hidden && matchMedia('(pointer:fine)').matches) search.focus();
  };
  dialog.addEventListener('close', () => {
    editor.reset();
    results.replaceChildren();
    editing = null;
  });
  search.oninput = render;
  search.onkeydown = (event) => {
    if (event.key === 'Enter' && !event.isComposing) results.querySelector('button')?.click();
  };
  return { read, insert };
})();

function openCommands() {
  const dialog = byId('commands');
  const search = byId('command-search');
  const list = byId('command-results');
  const commands = [
    ['Focus command box', '/', () => promptInput.focus()],
    ['Workspace', 'Search projects, prompts and activity', () => byId('workspace-jump').click()],
    ['Saved prompts', 'Browse or create', () => byId('open-prompts').click()],
    ['Account', 'Sign in and sync', () => byId('open-account').click()],
    ['Activity', 'Session', () => byId('open-activity').click()],
    ...settingsSections.filter(([id]) => [...settingsPicker.options].some((option) => option.value === id))
      .map(([id, name]) => [name, 'Settings', () => openSettings(id)]),
    ['Connect GitHub', 'Connections', openGitHubSettings]
  ];
  if (activeRun || connecting) commands.unshift(['Stop command', 'Esc', stopEverything]);
  else {
    commands.unshift(['Projects', 'Search conversations', openProjects]);
    if (session.mode === 'project') commands.push(['New thread', currentProject().name, () => chat.newThread()]);
    else if (session.chatThread.messages.length) commands.push(['Save as project', 'Temporary chat', () => byId('save-chat').click()]);
    for (const agent of goliathAgents.list()) {
      commands.push([agent.name, 'Use agent', () => {
        byId('agent-pick').value = agent.id;
        byId('agent-pick').dispatchEvent(new Event('change'));
      }]);
    }
    for (const repo of goliathGitHub.read()?.repos || []) {
      commands.push([repo.full_name, 'Use repository', () => chooseRepo(repo.full_name)]);
    }
    for (const item of promptLibrary.read()) commands.push([item.name, 'Insert prompt', () => promptLibrary.insert(item)]);
    for (const button of byId('quick').children) {
      commands.push([button.textContent, 'Prompt starter', () => button.click()]);
    }
  }
  function filter() {
    const query = search.value.toLowerCase().trim();
    const results = commands.filter(([name, category]) => (name + ' ' + category).toLowerCase().includes(query));
    if (!activeRun && !connecting && !goliathAgents.active()?.model) {
      const matches = modelMatcher(query);
      for (const model of availableModels()) {
        if (matches(model.id, model.detail)) results.push([model.id, model.detail, model.choose]);
      }
    }
    if (query) results.sort((a, b) => Number(b[0].toLowerCase() === query) - Number(a[0].toLowerCase() === query));
    list.replaceChildren();
    function appendPage(start) {
      const buttons = results.slice(start, start + 60).map(([name, category, run]) =>
        choice(name, category, () => { dialog.close(); run(); }));
      list.append(...buttons);
      if (start + 60 < results.length) {
        const more = choice('Show more', (results.length - start - 60) + ' left', () => {
          more.remove();
          appendPage(start + 60);
          list.children[start + 60]?.focus();
        });
        list.append(more);
      }
    }
    appendPage(0);
    if (!results.length) list.textContent = 'No matching commands.';
    list.scrollTop = 0;
  }
  search.value = '';
  search.oninput = filter;
  cloud.sync();
  dialog.onkeydown = (event) => navigateChoices(event, search, list);
  filter();
  showSheet(dialog);
  search.focus();
}
byId('open-commands').addEventListener('click', openCommands);
if (/Mac|iPad|iPhone/.test(navigator.platform)) byId('open-commands').querySelector('kbd').textContent = '⌘ K';


function setupWorkspace() {
  const panel = byId('workspace');
  const search = byId('workspace-search');
  const log = byId('hud-log');
  const sections = [...panel.querySelectorAll(':scope > details')];
  const clear = byId('work-clear');
  const filters = [...panel.querySelectorAll('[data-filter]')];
  let filter = 'all';
  for (const button of filters) button.onclick = () => {
    filter = button.dataset.filter;
    search.oninput();
  };
  const visibleGroup = id => filter === 'all' || id === (filter === 'drafts' ? 'projects' : filter);
  function highlight(button, query) {
    if (!query) return;
    for (const part of button.children) {
      const text = part.textContent;
      const index = text.toLowerCase().indexOf(query);
      if (index < 0) continue;
      const mark = document.createElement('mark');
      mark.textContent = text.slice(index, index + query.length);
      part.replaceChildren(text.slice(0, index), mark, text.slice(index + query.length));
    }
  }
  let previous;
  const expanded = new Set();
  byId('work-new-project').onclick = () => {
    if (activeRun || connecting) return;
    window.scrollTo(0, 0);
    createProject(false);
  };
  byId('work-new-prompt').onclick = () => {
    byId('open-prompts').click();
    byId('prompt-create').click();
  };
  clear.onclick = () => {
    filter = 'all';
    search.value = '';
    search.oninput();
    search.focus({ preventScroll: true });
  };
  search.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === 'Escape' && (search.value || filter !== 'all')) {
      event.preventDefault();
      clear.click();
    }
  };
  byId('workspace-jump').onclick = () => {
    panel.scrollIntoView();
    byId('workspace-back').focus({ preventScroll: true });
  };
  byId('workspace-back').onclick = () => {
    window.scrollTo(0, 0);
    byId('workspace-jump').focus({ preventScroll: true });
  };
  function group(id, nodes, empty) {
    const section = byId('work-' + id);
    section.querySelector('summary span').textContent = nodes.length;
    section.querySelector('div').replaceChildren(...(nodes.length ? nodes : [search.value.trim() ? 'No matches.' : empty]));
  }
  function render() {
    const query = search.value.toLowerCase().trim();
    const matches = text => text.toLowerCase().includes(query);
    const projects = [];
    const excerpt = text => {
      const index = query ? text.toLowerCase().indexOf(query) : 0;
      const start = Math.max(0, index - 44);
      return (start ? '…' : '') + text.slice(start, start + 150).replace(/\s+/g, ' ') + (text.length > start + 150 ? '…' : '');
    };
    const threadDraft = thread => draftId === thread.id ? promptInput.value : drafts.get(thread.id) || '';
    for (const project of session.projects) {
      if (!visibleGroup('projects')) break;
      if (session.mode === 'chat' && unusedProject(project)) continue;
      const threads = project.threads.filter(thread => {
        if (filter === 'drafts' && !threadDraft(thread).trim()) return false;
        return matches(project.name) || matches(thread.title) || matches(threadDraft(thread))
          || (filter !== 'drafts' && thread.messages.some(message => matches(message.content)));
      });
      if (!threads.length) continue;
      const card = document.createElement('details');
      card.dataset.project = project.id;
      card.open = !!query || filter === 'drafts' || expanded.has(project.id);
      const title = document.createElement('summary');
      title.textContent = project.name;
      const badge = document.createElement('span');
      badge.textContent = threads.length + (threads.length === 1 ? ' thread' : ' threads');
      title.append(badge);
      card.ontoggle = () => {
        if (!card.isConnected || query || filter === 'drafts') return;
        if (card.open) expanded.add(project.id);
        else expanded.delete(project.id);
      };
      card.append(title);
      for (const thread of threads) {
        const match = query && filter !== 'drafts' && thread.messages.find(message => matches(message.content));
        const draft = threadDraft(thread);
        const summary = match ? excerpt(match.content) : draft ? 'Draft · ' + excerpt(draft)
          : thread.messages.length + (thread.messages.length === 1 ? ' message' : ' messages');
        const button = choice(thread.title, summary, () => {
          const blocked = activeRun || connecting;
          chooseThread(project, thread);
          if (blocked) return;
          if (match) {
            const turn = byId('thread').children[thread.messages.indexOf(match)];
            if (!turn) return;
            turn.tabIndex = -1;
            turn.focus({ preventScroll: true });
            turn.scrollIntoView({ block: 'start' });
            turn.classList.add('search-hit');
            setTimeout(() => turn.classList.remove('search-hit'), 3500);
          } else if (filter === 'drafts') promptInput.focus();
        });
        highlight(button, query);
        if (session.mode === 'project' && project.id === session.currentProjectId && thread.id === project.currentThreadId) {
          button.setAttribute('aria-current', 'true');
        }
        card.append(button);
      }
      projects.push(card);
    }
    group('projects', projects, 'Save a chat as a project to continue it here.');
    group('prompts', promptLibrary.read(false).filter(item => matches(item.name) || matches(item.text))
      .map(item => choice(item.name, excerpt(item.text), () => {
        window.scrollTo(0, 0);
        promptLibrary.insert(item);
      })), 'Your saved prompts will appear here.');
    for (const button of byId('work-prompts').querySelectorAll('button')) highlight(button, query);
    renderActivity();
  }
  function renderActivity() {
    const query = search.value.toLowerCase().trim();
    const matches = text => text.toLowerCase().includes(query);
    const events = [...log.children].map(item => ({
      title: item.querySelector('span').textContent, time: item.querySelector('time').textContent, result: item.dataset.state
    }));
    for (const item of activity) {
      const time = item.time.toLocaleTimeString('en-GB', { hour12: false });
      if (!events.some(entry => entry.title === item.title && entry.time === time)) {
        events.push({ ...item, time: item.time.toLocaleString() });
      }
    }
    group('activity', events.filter(item => matches(item.title) || matches(item.result || '')).map(item => {
      const line = document.createElement('p');
      const detail = document.createElement('small');
      detail.textContent = [item.time, item.result].filter(Boolean).join(' · ');
      line.dataset.state = item.result || '';
      line.append(item.title, detail);
      return line;
    }), 'No recent activity.');
    const total = sections.reduce((sum, section) => {
      const count = Number(section.querySelector('summary span').textContent);
      section.hidden = !visibleGroup(section.id.slice(5)) || ((!!query || filter === 'drafts') && !count);
      return sum + (section.hidden ? 0 : count);
    }, 0);
    byId('workspace-status').textContent = filter === 'drafts' && !query && !total
      ? 'No unfinished project drafts on this device.' : query ? total ? total + (total === 1 ? ' result' : ' results')
      : 'Nothing found. Try another search.' : '';
  }
  let frame;
  function schedule() {
    if (!frame) frame = requestAnimationFrame(() => { frame = null; render(); });
  }
  search.oninput = () => {
    for (const button of filters) button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
    clear.hidden = !search.value && filter === 'all';
    clear.textContent = filter === 'all' ? 'Clear' : 'Reset';
    if (search.value.trim() || filter !== 'all') {
      previous ||= sections.map(section => section.open);
      sections.forEach(section => { section.open = true; });
    } else if (previous) {
      sections.forEach((section, index) => { section.open = previous[index]; });
      previous = null;
    }
    render();
  };
  new MutationObserver(renderActivity).observe(log, { childList: true });
  promptInput.addEventListener('input', () => {
    if (session.mode === 'project' && panel.getBoundingClientRect().top < innerHeight) schedule();
  });
  new IntersectionObserver(entries => {
    if (entries[0].isIntersecting) schedule();
  }).observe(panel);
  window.addEventListener('workspace-change', schedule);
  window.addEventListener('storage', schedule);
  render();
}
setupWorkspace();
