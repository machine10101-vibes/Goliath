const byId = (id) => document.getElementById(id);
const clock = byId('clock');
const clockFormat = new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium', timeZone: 'UTC' });
const timestamp = (date) => clockFormat.format(date) + ' UTC';

function updateClock() {
  const now = new Date();
  clock.dateTime = now.toISOString();
  clock.textContent = timestamp(now);
}
updateClock();
setInterval(updateClock, 1000);

const views = {
  overview: { title: 'Mission control' },
  models: { title: 'Local models' },
  connectors: {
    title: 'Connectors',
    description: 'GitHub repositories for this account.',
    rows: []
  },
  devices: {
    title: 'Devices',
    description: 'This phone and this computer.'
  },
  activity: { title: 'Activity', description: 'The latest events in this session. They stay in this browser after reload.' },
  plan: { title: 'Build plan', description: 'Phase 01 scope for the first working slice. Check a task on the checklist only after its acceptance condition passes.' }
};
const dashboard = byId('dashboard');
const detail = byId('detail');
const githubRepositories = byId('github-repositories');
const title = byId('view-title');
const downloadApk = byId('download-apk');
const goliathAppShell = /GoliathApp/.test(navigator.userAgent);
if (downloadApk && goliathAppShell) downloadApk.hidden = true;

function installedAppVersion() {
  const match = /GoliathApp\/(\d+)/.exec(navigator.userAgent || '');
  return match ? Number(match[1]) : 0;
}

async function publishedRelease() {
  try {
    const response = await fetch('https://machine10101-vibes.github.io/Goliath/version.json', { cache: 'no-store' });
    if (response.ok) return await response.json();
  } catch {
    /* The page metadata is the fallback when the site file cannot be read. */
  }
  const code = Number(document.querySelector('meta[name="goliath-latest"]')?.content);
  const name = document.querySelector('meta[name="goliath-latest-name"]')?.content || '';
  return code > 0 ? { versionCode: code, versionName: name } : null;
}

async function showAppUpdate() {
  const banner = byId('app-update');
  if (!banner || !goliathAppShell) return;
  const release = await publishedRelease();
  if (!release || !(Number(release.versionCode) > installedAppVersion())) return;
  const label = banner.querySelector('[data-update-label]');
  const link = byId('app-update-link');
  const name = release.versionName ? 'Goliath ' + release.versionName : 'A newer Goliath';
  if (label) label.textContent = name + ' is ready.';
  if (link) link.href = 'https://machine10101-vibes.github.io/Goliath/goliath.apk?v=' + release.versionCode;
  banner.hidden = false;
  window.goliathDisplay?.push(name + ' is ready. Download the update.', 'running');
}

showAppUpdate();
const stored = readRecords();
const activity = stored.activity;
const preview = byId('activity-preview');
let currentView;
let completed = stored.completed;
byId('task-count').textContent = String(completed);

function persist() {
  writeRecords({
    activity,
    completed,
    projectInstructions: stored.projectInstructions,
    threads: stored.threads,
    currentThreadId: stored.currentThreadId
  });
}

function renderActivity(list, limit) {
  list.replaceChildren(...activity.slice(0, limit).map((event) => {
    const row = document.createElement('li');
    if (event.result) row.dataset.result = event.result;
    const label = document.createElement('span');
    label.className = 'activity-title';
    label.textContent = event.title;
    const stamp = document.createElement('time');
    stamp.dateTime = event.time.toISOString();
    stamp.textContent = timestamp(event.time);
    row.append(label, stamp);
    return row;
  }));
}

function renderDetail(view, name) {
  const description = document.createElement('p');
  description.textContent = view.description;
  detail.append(description);
  if (name === 'activity') {
    const list = document.createElement('ol');
    list.className = 'activity';
    detail.append(list);
    renderActivity(list, 40);
    return;
  }
  if (name === 'plan') {
    renderPlan(detail);
    return;
  }
  for (const [symbol, title, note, status] of view.rows) {
    const row = document.createElement('div');
    row.className = 'entry';
    const icon = document.createElement('b');
    icon.className = 'icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = symbol;
    const content = document.createElement('div');
    const subtitle = document.createElement('small');
    subtitle.textContent = note;
    content.append(title, subtitle);
    const badge = document.createElement('span');
    badge.className = 'tag';
    badge.textContent = status;
    row.append(icon, content, badge);
    detail.append(row);
  }
}

function renderView(moveFocus = false) {
  const fragment = location.hash.slice(1);
  const name = Object.hasOwn(views, fragment) ? fragment : 'overview';
  if (currentView === name && !moveFocus) return;
  currentView = name;
  const view = views[name];
  const period = document.createElement('span');
  period.textContent = '.';
  title.replaceChildren(view.title, period);
  document.title = name === 'overview' ? 'Goliath — Command Center' : view.title + ' — Goliath';
  const overview = name === 'overview';
  dashboard.classList.toggle('workspace', !overview);
  for (const id of ['core', 'resources', 'telemetry']) byId(id).hidden = !overview;
  for (const link of document.querySelectorAll('nav [data-view]')) {
    if (link.dataset.view === name) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const models = name === 'models';
  const devices = name === 'devices';
  byId('models-panel').hidden = !models;
  byId('devices-panel').hidden = !devices;
  detail.hidden = overview || models || devices;
  if (name !== 'connectors') byId('github-overview').append(githubRepositories);
  detail.replaceChildren();
  if (!detail.hidden) renderDetail(view, name);
  if (name === 'connectors') detail.querySelector('p').after(githubRepositories);
  if (moveFocus) {
    title.focus({ preventScroll: true });
    title.scrollIntoView({ block: 'nearest' });
  }
}

document.querySelector('.top').addEventListener('click', handleNavigation);
dashboard.addEventListener('click', handleNavigation);
function handleNavigation(event) {
  const link = event.target.closest('a[href^="#"]');
  if (!link || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigateTo(link.hash);
}

function navigateTo(hash) {
  if (location.hash !== hash) {
    const url = new URL(location.href);
    url.hash = hash;
    history.pushState(null, '', url);
  }
  renderView(true);
}
window.addEventListener('hashchange', () => {
  if (location.hash !== '#main') renderView();
});
renderView();
renderActivity(preview, 3);

function record(title, result) {
  activity.unshift({ title, result, time: new Date() });
  activity.length = Math.min(activity.length, 40);
  persist();
  renderActivity(preview, 3);
  if (window.goliathDisplay) window.goliathDisplay.push(title, result || 'complete');
  if (currentView === 'activity') renderActivity(detail.querySelector('ol'), 40);
}

function heading(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function renderPlan(root) {
  const scope = typeof goliathScope === 'object' ? goliathScope : null;
  if (!scope) {
    root.append(Object.assign(document.createElement('p'), { textContent: 'Build plan data failed to load.' }));
    return;
  }
  const intro = document.createElement('p');
  intro.textContent = 'Launch user: ' + scope.launchUser.name + ' — ' + scope.launchUser.role + ' Updated ' + scope.updated + '.';
  root.append(intro);

  root.append(heading('h3', 'First-demo scripts'));
  const demos = document.createElement('ol');
  demos.className = 'plan-list';
  for (const step of scope.demos) {
    const item = document.createElement('li');
    item.textContent = step;
    demos.append(item);
  }
  root.append(demos);

  root.append(heading('h3', 'Target jobs'));
  for (const job of scope.jobs) {
    const block = document.createElement('div');
    block.className = 'plan-block';
    const title = heading('h4', job.title);
    const script = document.createElement('p');
    script.textContent = job.script;
    const now = document.createElement('p');
    now.className = 'plan-now';
    now.textContent = 'Now: ' + job.now + ' (Phase ' + job.phase + ')';
    block.append(title, script, now);
    root.append(block);
  }

  root.append(heading('h3', 'Must / later / not supported'));
  for (const row of scope.matrix) {
    const block = document.createElement('div');
    block.className = 'plan-block';
    block.append(heading('h4', row.product));
    for (const [label, text] of [['Must ship', row.must], ['Later', row.later], ['Not supported', row.notSupported]]) {
      const line = document.createElement('p');
      const strong = document.createElement('b');
      strong.textContent = label + ': ';
      line.append(strong, text);
      block.append(line);
    }
    root.append(block);
  }

  root.append(heading('h3', 'Action boundaries'));
  const bounds = document.createElement('dl');
  bounds.className = 'plan-dl';
  for (const row of scope.boundaries) {
    const dt = document.createElement('dt');
    dt.textContent = row.class;
    const dd = document.createElement('dd');
    dd.textContent = row.items;
    bounds.append(dt, dd);
  }
  root.append(bounds);

  root.append(heading('h3', 'Stack and ownership'));
  const stack = document.createElement('ul');
  stack.className = 'plan-list';
  for (const row of scope.stack) {
    const item = document.createElement('li');
    item.textContent = row.layer + ' — ' + row.choice + ' Owner: ' + row.owner + '. Fallback: ' + row.fallback;
    stack.append(item);
  }
  root.append(stack);

  root.append(heading('h3', 'Targets'));
  const targets = document.createElement('ul');
  targets.className = 'plan-list';
  for (const row of scope.targets) {
    const item = document.createElement('li');
    item.textContent = row.name + ': ' + row.value;
    targets.append(item);
  }
  root.append(targets);

  root.append(heading('h3', 'Data that may leave the workspace'));
  for (const row of scope.data) {
    const block = document.createElement('div');
    block.className = 'plan-block';
    block.append(heading('h4', row.path));
    const leaves = document.createElement('p');
    leaves.textContent = 'Leaves: ' + row.leaves;
    const retain = document.createElement('p');
    retain.textContent = 'Retain: ' + row.retain;
    block.append(leaves, retain);
    root.append(block);
  }

  root.append(heading('h3', 'Delivery and rollback'));
  for (const text of [scope.delivery.environments, scope.delivery.protection, scope.delivery.rollback, scope.delivery.pilot, scope.delivery.incident]) {
    const line = document.createElement('p');
    line.textContent = text;
    root.append(line);
  }

  const link = document.createElement('a');
  link.className = 'text-button';
  link.href = 'checklist.html';
  link.textContent = 'Open the build checklist';
  const chevron = document.createElement('span');
  chevron.setAttribute('aria-hidden', 'true');
  chevron.textContent = '→';
  link.append(chevron);
  root.append(link);
}

const form = byId('command-form');
const promptInput = byId('prompt');
const runButton = byId('run');
const stopButton = byId('stop');
const feedback = byId('feedback');
const quickCommands = [...document.querySelectorAll('[data-prompt]')];
const simulationExamples = quickCommands.map((button) => [button.textContent, button.dataset.prompt]);
const localExamples = [
  ['Draft a checklist', 'Draft a checklist for testing a browser application before release.'],
  ['Explain a concept', 'Explain how local language models run on a computer.'],
  ['Brainstorm ideas', 'Brainstorm three ideas for improving a project dashboard.']
];
let localModel = null;
let activeRun = null;

for (const button of quickCommands) {
  button.addEventListener('click', () => {
    promptInput.value = button.dataset.prompt;
    promptInput.focus();
  });
}

function setFeedback(state, message) {
  feedback.dataset.state = state;
  feedback.textContent = message;
}

function setRunning(running) {
  const transferFocus = document.activeElement === (running ? runButton : stopButton);
  runButton.hidden = running;
  stopButton.hidden = !running;
  if (transferFocus) (running ? stopButton : runButton).focus({ preventScroll: true });
  byId('core-state').textContent = running ? 'Running' : 'Standby';
  const processing = activeRun?.model ? 'Streaming from local model' : 'Simulating execution';
  byId('core-caption').textContent = running ? processing : 'Awaiting command';
  if (window.goliathDisplay) window.goliathDisplay.commandState(running ? (activeRun?.label || 'Command') : '', running);
  document.body.classList.toggle('processing', running);
}

function setExecutionModel(model) {
  localModel = model;
  const onDevice = model?.device?.app === 'Goliath';
  const phone = model?.device?.kind === 'android';
  byId('execution-mode').textContent = onDevice ? 'On-device model' : phone ? 'Phone model' : model ? 'Local model' : 'Simulation';
  if (window.goliathDisplay) window.goliathDisplay.setModel(model ? model.id : '');
  byId('command-target').textContent = onDevice
    ? 'Goliath · ' + model.id
    : phone ? 'PocketPal · ' + model.id
      : model ? 'Local model · ' + model.id : 'Simulation';
  const manage = byId('command-manage');
  manage.hash = phone ? '#devices' : '#models';
  manage.dataset.view = phone ? 'devices' : 'models';
  manage.textContent = phone ? 'Manage devices' : 'Manage models';
  promptInput.placeholder = model ? 'Ask your local model…' : 'Give Goliath a command…';
  const examples = model ? localExamples : simulationExamples;
  quickCommands.forEach((button, index) => {
    [button.textContent, button.dataset.prompt] = examples[index];
  });
  chat.showCapabilities(model);
  if (!model && activeRun?.model) {
    finishRun(activeRun, 'stopped');
  } else if (!activeRun) {
    setFeedback('idle', phone
      ? 'Run streams your prompt to the model loaded in PocketPal on the paired phone.'
      : model
        ? 'Run streams your prompt to the selected model. Project instructions apply to this thread.'
        : 'Commands run locally in simulation mode.');
  }
}

function readinessReply() {
  const parts = [];
  if (localModel) {
    const where = localModel.device?.app === 'Goliath' ? ' on this phone' : '';
    parts.push(localModel.id + ' is loaded' + where + ' and available for a prompt.');
  } else if (goliathAppShell) {
    parts.push('The command screen is available. No model is loaded yet, so this answer is from the app. Download a model on the Models tab, wait until loading finishes, then tap Find models on this device.');
  } else {
    parts.push('The command screen is available. No local model is connected, so this answer is from the dashboard. Start a local model server, then tap Find models on this device.');
  }
  const update = byId('app-update');
  if (update && !update.hidden) parts.push('An app update is ready. Tap Download update.');
  return parts.join(' ');
}

function resultFor(command) {
  if (/\b(?:ready|available|online|status|alive)\b/i.test(command)) return readinessReply();
  if (/\b(?:mcp|connectors?)\b/i.test(command)) return 'Simulation complete. GitHub and workspace files are examples. MCP transport is unconfigured.';
  if (/\b(?:devices?|phones?|desktops?|mobile|pocketpal|android)\b/i.test(command)) {
    if (localModel?.device) {
      return 'Phone is paired over Wi-Fi. Run a prompt to use ' + localModel.id + ' in PocketPal. This does not control the phone’s screen or apps.';
    }
    return 'Simulation complete. Pair an Android phone on Devices to use PocketPal’s loaded model. Desktop companion control is still unpaired.';
  }
  if (/\b(?:github|workspace)\b/i.test(command)) return 'Simulation complete. Open Connectors to browse GitHub repositories and recent commits.';
  return 'Simulation complete. The command was recorded in Activity.';
}

function beginRun(command) {
  if (activeRun || !localModel) return null;
  const run = {
    command,
    model: localModel,
    label: localModel.id,
    controller: new AbortController()
  };
  activeRun = run;
  record('Queued · ' + run.label, 'queued');
  setRunning(true);
  setFeedback('running', 'Waiting for ' + localModel.id + '…');
  run.timeout = setTimeout(() => {
    run.controller.abort(new DOMException('The model request timed out.', 'TimeoutError'));
  }, 180000);
  return run;
}

const chat = setupChat({
  session: stored,
  persist,
  setFeedback,
  isRunning: () => Boolean(activeRun),
  getModel: () => localModel,
  fillPrompt(text) {
    promptInput.value = text;
    promptInput.focus();
  },
  beginRun,
  finish(run, result, text) {
    finishRun(run, result, text);
  }
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (activeRun) return;
  const command = promptInput.value.trim();
  if (!command) {
    setFeedback('error', 'Enter a command or prompt.');
    promptInput.focus();
    return;
  }
  if (!localModel) {
    const run = {
      command,
      model: null,
      label: command,
      controller: null
    };
    activeRun = run;
    record('Queued · ' + run.label, 'queued');
    setRunning(true);
    setFeedback('running', 'Running simulation…');
    const reply = resultFor(command);
    promptInput.value = '';
    run.timeout = setTimeout(() => {
      chat.recordExchange(command, reply);
      finishRun(run, 'complete', reply);
    }, 400);
    return;
  }
  const run = beginRun(command);
  if (!run) return;
  promptInput.value = '';
  const outcome = await chat.send(run);
  finishRun(run, outcome.result, outcome.text);
});

function finishRun(run, result, detailText) {
  if (!run || activeRun !== run) return;
  clearTimeout(run.timeout);
  activeRun = null;
  setRunning(false);
  chat.renderThread();
  if (result === 'stopped') {
    run.controller?.abort();
    setFeedback('stopped', run.model
      ? (detailText?.trim() ? 'Model request stopped. Partial reply kept.' : 'Model request canceled.')
      : 'Simulation stopped.');
    record('Stopped · ' + run.label, 'stopped');
    return;
  }
  if (result === 'error') {
    const message = detailText || 'The model request failed.';
    setFeedback('error', message);
    window.goliathDisplay?.showReply(message, 'error');
    record('Failed · ' + run.label, 'error');
    return;
  }
  const reply = (detailText && detailText.trim()) || (run.model ? '' : resultFor(run.command));
  byId('task-count').textContent = String(++completed);
  persist();
  setFeedback('complete', reply || 'The command finished without any text.');
  record('Completed · ' + run.label, 'complete');
  window.goliathDisplay?.showReply(reply || 'The command finished without any text.');
}
stopButton.addEventListener('click', () => finishRun(activeRun, 'stopped'));
form.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && activeRun) {
    event.preventDefault();
    finishRun(activeRun, 'stopped');
  }
});
setupDevices(setupLocalModels(setExecutionModel));

function enableVoiceControl() {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const button = byId('voice');
  const label = byId('voice-label');
  const status = byId('voice-status');
  let listener = null;

  function report(message, state = 'idle') {
    status.dataset.state = state;
    status.textContent = message;
  }

  const inApp = /GoliathApp/.test(navigator.userAgent || '');
  const nativeVoice = inApp && window.GoliathNative && typeof window.GoliathNative.requestMicrophone === 'function';
  if ((typeof Recognition !== 'function' || !window.isSecureContext) && !nativeVoice) {
    button.disabled = true;
    report('Voice input is unavailable in this browser. You can still type a command.');
    return;
  }

  function handleSpeech(spoken) {
    const words = spoken.trim().replace(/\s+/g, ' ');
    const intent = words.toLowerCase().replace(/[.!?]+$/, '');
    const route = /^(?:open|show|go to) (?:the )?(overview|(?:local )?models|connectors|devices|activity|plan|checklist)$/.exec(intent);
    if (route) {
      const name = route[1].replace('local ', '');
      if (name === 'checklist') {
        location.href = new URL('checklist.html', document.baseURI).href;
        report('Opened the build checklist.');
        return;
      }
      navigateTo('#' + name);
      report('Opened ' + views[name].title + '.');
      return;
    }
    if (/^(?:stop|cancel)(?: (?:the )?(?:simulation|request|generation))?$/.test(intent)) {
      if (activeRun) {
        const message = activeRun.model ? 'Canceled the model request.' : 'Stopped the simulation.';
        finishRun(activeRun, 'stopped');
        report(message);
      } else {
        report('No request is running.');
      }
      return;
    }

    const run = /^(?:run|execute)(?:[,:]?\s+(.+))?$/i.exec(words.replace(/[.!?]+$/, ''));
    if (run && activeRun) {
      report('A request is already running.');
      return;
    }
    const draft = run ? run[1] : words;
    const useDraft = run && (!draft || /^(?:the )?(?:command|simulation)$/i.test(draft));
    if (!useDraft) {
      promptInput.value = draft.slice(0, promptInput.maxLength);
      if (draft.length > promptInput.maxLength) {
        report('The transcript was shortened. Review it before running.');
        return;
      }
    }
    if (run) {
      if (!promptInput.value.trim()) {
        report('Dictate a command first, or say “Run” followed by a request.');
        return;
      }
      form.requestSubmit(runButton);
      report('Running the voice command.');
    } else {
      report('Dictation added to the command box.');
    }
  }

  function release() {
    if (listener) clearTimeout(listener.timeout);
    listener = null;
    button.removeAttribute('data-listening');
    label.textContent = 'Voice';
  }

  function cancel(message) {
    if (!listener) return;
    if (listener.native && window.GoliathNative && typeof window.GoliathNative.stopVoice === 'function') {
      window.GoliathNative.stopVoice();
    }
    const recognition = listener.recognition;
    release();
    if (recognition) recognition.abort();
    report(message);
  }

  const errors = {
    'not-allowed': 'Microphone access was denied. Allow it in your browser’s site settings to use voice.',
    'service-not-allowed': 'The browser blocked its speech recognition service.',
    'audio-capture': 'No microphone is available. Check your device’s microphone settings.',
    'no-speech': 'No speech detected. Tap Voice and try again.',
    network: 'Speech recognition could not reach its service. Try again or type your command.',
    'language-not-supported': 'This browser cannot recognize English voice commands.'
  };

  function beginNative() {
    listener = { recognition: null, native: true, timeout: undefined, received: false };
    button.setAttribute('data-listening', '');
    label.textContent = 'Stop listening';
    report('Listening…', 'listening');
    listener.timeout = setTimeout(() => cancel('Listening timed out. Tap Voice to try again.'), 15000);
    window.GoliathNative.startVoice();
  }

  window.goliathVoicePermission = (granted) => {
    if (listener) return;
    if (!granted) {
      report('Microphone access was denied. Allow the microphone for Goliath in system settings to use voice.', 'error');
      return;
    }
    beginNative();
  };

  window.goliathVoiceResult = (text) => {
    if (!listener?.native || listener.received) return;
    listener.received = true;
    const words = String(text || '').trim();
    release();
    if (words) handleSpeech(words);
    else report('No speech captured. Tap Voice to try again.');
  };

  window.goliathVoiceError = (message) => {
    if (!listener?.native) return;
    const received = listener.received;
    release();
    if (!received) report(message || 'Speech recognition ended. Tap Voice to try again.', 'error');
  };

  button.addEventListener('click', () => {
    if (listener) {
      cancel('Listening canceled.');
      return;
    }
    if (nativeVoice && (typeof window.GoliathNative.hasMicrophone !== 'function' || !window.GoliathNative.hasMicrophone())) {
      report('Requesting microphone access…', 'listening');
      window.GoliathNative.requestMicrophone();
      return;
    }
    if (nativeVoice) {
      beginNative();
      return;
    }

    let recognition;
    try {
      recognition = new Recognition();
      recognition.lang = 'en-US';
      recognition.continuous = false;
      recognition.interimResults = false;
    } catch {
      report('Speech recognition could not start. You can still type a command.', 'error');
      return;
    }

    listener = { recognition, timeout: undefined, received: false };
    button.setAttribute('data-listening', '');
    label.textContent = 'Stop listening';
    report('Starting microphone…', 'listening');

    recognition.onstart = () => {
      if (listener?.recognition !== recognition) return;
      report('Listening…', 'listening');
      listener.timeout = setTimeout(() => cancel('Listening timed out. Tap Voice to try again.'), 15000);
    };
    recognition.onresult = (event) => {
      if (listener?.recognition !== recognition || listener.received) return;
      const result = event.results[event.resultIndex];
      const words = result?.[0]?.transcript.trim();
      if (!result?.isFinal || !words) return;
      listener.received = true;
      handleSpeech(words);
    };
    recognition.onerror = (event) => {
      if (listener?.recognition !== recognition) return;
      const received = listener.received;
      release();
      if (!received) {
        const message = errors[event.error] || 'Speech recognition ended. Tap Voice to try again.';
        report(message, 'error');
      }
    };
    recognition.onend = () => {
      if (listener?.recognition !== recognition) return;
      const received = listener.received;
      release();
      if (!received) report('No speech captured. Tap Voice to try again.');
    };

    try {
      recognition.start();
    } catch {
      release();
      report('Speech recognition could not start. You can still type a command.', 'error');
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancel('Listening stopped when you left the dashboard.');
  });
  window.addEventListener('pagehide', () => cancel('Listening stopped when you left the dashboard.'));
}

enableVoiceControl();
