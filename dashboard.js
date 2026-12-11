const byId = (id) => document.getElementById(id);
const clockFormat = new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium', timeZone: 'UTC' });
const timestamp = (date) => clockFormat.format(date) + ' UTC';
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
let completed = stored.completed;
const session = {
  mode: stored.mode,
  projects: stored.projects,
  currentProjectId: stored.currentProjectId,
  chatThread: emptyThread()
};

function persist() {
  writeRecords({
    mode: session.mode,
    activity,
    completed,
    projects: session.projects,
    currentProjectId: session.currentProjectId
  });
}

const setupPanel = byId('model-setup-panel');
const setupChip = byId('command-manage');

function setModelSetup(open) {
  if (!setupPanel) return;
  setupPanel.hidden = !open;
  setupChip?.setAttribute('aria-expanded', String(open));
  if (open) byId('console-body')?.scrollTo({ top: 0 });
}

function openModelSetup() {
  setModelSetup(true);
}

setupChip?.addEventListener('click', () => setModelSetup(setupPanel.hidden));
byId('model-setup-close')?.addEventListener('click', () => {
  setModelSetup(false);
  setupChip?.focus();
});

function record(title, result) {
  if (session.mode === 'chat') return;
  activity.unshift({ title, result, time: new Date() });
  activity.length = Math.min(activity.length, 40);
  persist();
  if (window.goliathDisplay) window.goliathDisplay.push(title, result || 'complete');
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

function setFeedback(state, message) {
  feedback.dataset.state = state;
  feedback.textContent = message;
}

function idleHint(model) {
  return model
    ? 'Commands go to ' + modelLabel(model.id) + '. Enter sends, Shift+Enter adds a line.'
    : 'Set up a model to begin. Commands go to that model.';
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
  runButton.hidden = busy;
  stopButton.hidden = !busy;
  if (transferFocus) (busy ? stopButton : runButton).focus({ preventScroll: true });
}

function setRunning(running) {
  showBusy();
  byId('core-state').textContent = running ? 'Running' : 'Standby';
  if (window.goliathDisplay) window.goliathDisplay.commandState(running ? (activeRun?.label || 'Command') : '', running);
  document.body.classList.toggle('processing', running);
}

function setExecutionModel(model) {
  const changed = (localModel && localModel.id) !== (model && model.id);
  localModel = model;
  if (window.goliathDisplay) {
    const host = model ? model.endpoint.base.replace(/^https?:\/\//, '').replace(/\/.*$/, '') : '';
    const link = !model ? '' : model.endpoint.addressSpace !== 'loopback' ? host
      : (model.source || 'server') + (model.device ? ' on this phone' : ' on this device');
    window.goliathDisplay.setModel(model ? modelLabel(model.id) : '', link);
  }
  byId('command-target').textContent = model ? modelLabel(model.id) : 'No model yet';
  const settingsModel = byId('settings-model');
  if (settingsModel) settingsModel.textContent = model ? modelLabel(model.id) : 'not connected';
  byId('command-manage-label').textContent = model ? 'Change' : 'Set up';
  setupChip?.toggleAttribute('data-connected', Boolean(model));
  if (model && changed) setModelSetup(false);
  if (!model && goliathAppShell) openModelSetup();
  promptInput.placeholder = model ? 'Ask ' + modelLabel(model.id) + '…' : 'Ask the model…';
  chat.showCapabilities(model);
  if (!model && activeRun?.model) {
    activeRun.controller.abort();
  } else if (!activeRun && !connecting) {
    setFeedback('idle', idleHint(model));
  }
}

/* Goliath's voice: reads replies aloud sentence by sentence as they stream, where the browser can speak. */
const speaker = (() => {
  const synth = window.speechSynthesis;
  const supported = Boolean(synth) && typeof window.SpeechSynthesisUtterance === 'function';
  const toggle = byId('speak-toggle');
  const label = byId('speak-label');
  let on = false;
  let spoken = 0;
  let queued = 0;
  try {
    on = supported && localStorage.getItem('goliath.speak') === '1';
  } catch {
    on = false;
  }

  function plain(text) {
    return text
      .replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, ' Code block. ')
      .replace(/`([^`\n]*)`/g, '$1')
      .replace(/\[([^\]\n]+)\]\([^)\s]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, 'link')
      .replace(/^[ \t]*(?:[-+*]|#{1,6}|>)[ \t]+/gm, '')
      .replace(/[*_#|]+/g, ' ');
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
  }

  function toggleSpeak() {
    if (!supported) return;
    on = !on;
    if (!on) cancel();
    try {
      localStorage.setItem('goliath.speak', on ? '1' : '0');
    } catch {
      /* The choice still holds for this visit. */
    }
    paint();
    if (on) say('Voice on.');
  }

  function settle() {
    queued = Math.max(0, queued - 1);
    if (!queued) window.goliathDisplay?.speaking(false);
  }

  function say(text) {
    if (!/[\p{L}\p{N}]/u.test(text)) return;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'en-US';
    utterance.onstart = () => window.goliathDisplay?.speaking(true);
    utterance.onboundary = () => window.goliathDisplay?.pulse(0.35);
    utterance.onend = settle;
    utterance.onerror = settle;
    queued += 1;
    synth.speak(utterance);
  }

  function cancel() {
    if (!supported) return;
    queued = 0;
    synth.cancel();
    window.goliathDisplay?.speaking(false);
  }

  toggle?.addEventListener('click', toggleSpeak);
  byId('settings-speak')?.addEventListener('click', toggleSpeak);
  byId('voice')?.addEventListener('click', cancel);
  window.addEventListener('pagehide', cancel);
  paint();

  return {
    begin() {
      cancel();
      spoken = 0;
    },
    /* Speaks whatever whole sentences have arrived since the last call; everything left when done. */
    feed(text, done) {
      if (!on || !supported) return;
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
    },
    cancel
  };
})();

function beginRun(command) {
  if (activeRun || !localModel) return null;
  const run = {
    command,
    model: localModel,
    label: modelLabel(localModel.id),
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
  setFeedback('running', 'Waiting for ' + modelLabel(localModel.id) + '…');
  run.touch();
  return run;
}

const chat = setupChat({
  session,
  persist,
  setFeedback,
  isRunning: () => Boolean(activeRun),
  getModel: () => localModel,
  fillPrompt,
  beginRun,
  onReplyText(text, added) {
    if (added > 0) window.goliathDisplay?.pulse(Math.min(0.45, 0.14 + added * 0.03));
    if (activeRun && !activeRun.replying) {
      activeRun.replying = true;
      setFeedback('running', activeRun.label + ' is replying…');
    }
    speaker.feed(text, false);
  },
  finish: finishRun
});

const modeChat = byId('mode-chat');
const modeProject = byId('mode-project');
const projectBar = byId('project-bar');
const projectName = byId('project-name');
const projectSelect = byId('project-id');

function currentProject() {
  return session.projects.find((project) => project.id === session.currentProjectId) || session.projects[0];
}

function paintMode() {
  const projectMode = session.mode === 'project';
  modeChat?.setAttribute('aria-selected', String(!projectMode));
  modeProject?.setAttribute('aria-selected', String(projectMode));
  if (projectBar) projectBar.hidden = !projectMode;
  if (projectMode && projectSelect && projectName) {
    projectSelect.replaceChildren(...session.projects.map((project) => new Option(project.name, project.id)));
    projectSelect.value = currentProject().id;
    if (document.activeElement !== projectName) {
      projectName.value = currentProject().name === 'Untitled' ? '' : currentProject().name;
    }
  }
  chat.refresh();
}

modeChat?.addEventListener('click', () => {
  if (activeRun || session.mode === 'chat') return;
  session.mode = 'chat';
  persist();
  paintMode();
  setFeedback('idle', localModel ? idleHint(localModel) : 'Chat answers what you say and is not saved.');
});

modeProject?.addEventListener('click', () => {
  if (activeRun || session.mode === 'project') return;
  session.mode = 'project';
  persist();
  paintMode();
  setFeedback('idle', 'This project saves its conversations on this device.');
  if (currentProject().name === 'Untitled') projectName?.focus();
});

projectName?.addEventListener('input', () => {
  if (session.mode !== 'project') return;
  const name = projectName.value.trim().slice(0, 80);
  currentProject().name = name || 'Untitled';
  const option = [...projectSelect.options].find((item) => item.value === currentProject().id);
  if (option) option.textContent = currentProject().name;
  persist();
});

projectSelect?.addEventListener('change', () => {
  if (activeRun) {
    projectSelect.value = session.currentProjectId;
    return;
  }
  session.currentProjectId = projectSelect.value;
  persist();
  paintMode();
});

byId('project-new')?.addEventListener('click', () => {
  if (activeRun) return;
  const project = emptyProject('Untitled');
  session.projects.unshift(project);
  session.projects.length = Math.min(session.projects.length, 20);
  session.currentProjectId = project.id;
  session.mode = 'project';
  persist();
  paintMode();
  projectName?.focus();
  setFeedback('idle', 'Name this project. Its conversations stay on this device.');
});

byId('chat-clear')?.addEventListener('click', () => {
  if (chat.newThread()) setFeedback('idle', 'Cleared this chat. Nothing was saved.');
});

paintMode();

function stopEverything() {
  connectTicket += 1;
  if (connecting) {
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
    return;
  }
  if (!localModel) {
    const ticket = ++connectTicket;
    connecting = true;
    showBusy();
    setFeedback('running', 'Connecting to the model on this device…');
    let failure = '';
    try {
      await connectForCommand(ticket);
    } catch (error) {
      failure = error.message;
    }
    if (ticket !== connectTicket) return;
    connecting = false;
    showBusy();
    if (!localModel) {
      openModelSetup();
      setFeedback('error', failure || 'No model is connected yet. Set one up above, then run the command again.');
      return;
    }
  }
  const run = beginRun(command);
  if (!run) return;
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
  if (result === 'complete') speaker.feed(detailText, true);
  else speaker.cancel();
  if (result === 'stopped') {
    setFeedback('stopped', detailText.trim() ? 'Stopped. The partial reply was kept.' : 'Stopped before the model replied.');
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
  if (session.mode !== 'chat') completed += 1;
  const summary = outcome.meta ? 'Reply ready · ' + outcome.meta : 'Reply ready';
  setFeedback('complete', summary);
  record('Completed · ' + run.label, 'complete');
  window.goliathDisplay?.showReply(summary);
}

stopButton.addEventListener('click', stopEverything);
document.addEventListener('keydown', (event) => {
  const target = event.target;
  const typing = target instanceof HTMLElement && /^(?:INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
  if (event.key === 'Escape') {
    if (activeRun || connecting) {
      event.preventDefault();
      stopEverything();
    } else if (chat.cancelEdit()) {
      event.preventDefault();
      fillPrompt('');
      setFeedback('idle', 'Edit canceled. The thread is unchanged.');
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
if (location.hash === '#models' || location.hash === '#devices' || (goliathAppShell && !localModel)) openModelSetup();

function enginePhase() {
  return window.goliathDisplay?.phase?.() || 'idle';
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function connectForCommand(ticket) {
  if (localModel) return localModel;
  await models.connectIfReady();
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
      await models.connectIfReady();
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
    const route = /^(?:open|show|go to) (?:the )?(overview|(?:local )?models|connectors|devices|settings|activity|plan|checklist)$/.exec(intent);
    if (route) {
      const name = route[1].replace('local ', '');
      if (name === 'checklist') {
        location.href = new URL('checklist.html', document.baseURI).href;
        report('Opened the build checklist.');
        return;
      }
      if (name === 'settings' || name === 'connectors' || name === 'devices') {
        byId('settings')?.showModal();
        report(name === 'devices' ? 'Settings is open. A model on another phone is under Connectors.' : 'Settings is open.');
        return;
      }
      if (name === 'models') {
        openModelSetup();
        report('Model setup is open.');
        return;
      }
      if (name === 'activity') {
        report('Recent activity is on the command display.');
        return;
      }
      promptInput.focus();
      report('Everything is on this screen. Say the command you want to run.');
      return;
    }
    if (/^(?:new|start a new|clear) (?:thread|chat|conversation)$/.test(intent)) {
      report(chat.newThread() ? 'Started a new thread.' : 'Wait for the current reply to finish first.');
      return;
    }
    if (/^(?:stop|cancel)(?: (?:the )?(?:request|generation|model))?$/.test(intent)) {
      if (activeRun || connecting) {
        stopEverything();
        report('Canceled the model request.');
      } else {
        report('No request is running.');
      }
      return;
    }

    const run = /^(?:run|execute)(?:[,:]?\s+(.+))?$/i.exec(words.replace(/[.!?]+$/, ''));
    if (run && (activeRun || connecting)) {
      report('A request is already running.');
      return;
    }
    const draft = run ? run[1] : words;
    const useDraft = run && (!draft || /^(?:the )?command$/i.test(draft));
    if (!useDraft) {
      promptInput.value = draft.slice(0, promptInput.maxLength);
      sizePrompt();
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
setupSettings();

function setupSettings() {
  const dialog = byId('settings');
  const list = byId('mcp-list');
  const form = byId('mcp-form');
  const status = byId('mcp-status');
  if (!dialog || !list || !form) return;
  const storageKey = 'goliath.mcp';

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
        render(next);
        note('Removed ' + server.name + '.');
      });
      actions.append(check, remove);
      item.append(title, address, detail, actions);
      list.append(item);
    }
  }

  async function probe(server) {
    const headers = {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': '2025-03-26'
    };
    if (server.token) headers.Authorization = 'Bearer ' + server.token;
    let response;
    try {
      response = await fetch(server.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'Goliath', version: '1.4.1' }
          }
        }),
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        signal: AbortSignal.timeout(12000)
      });
    } catch {
      throw new Error('The browser could not reach that server. Check the address and that it allows this page.');
    }
    const text = await response.text();
    if (!response.ok) throw new Error('The server returned HTTP ' + response.status + '.');
    const payload = text.trim().startsWith('{') ? text : (text.match(/data:\s*(\{[\s\S]*\})/) || [])[1];
    let data;
    try {
      data = JSON.parse(payload || '');
    } catch {
      throw new Error('The server answered, but not as an MCP initialize result.');
    }
    if (data.error) throw new Error(data.error.message || 'The server refused the connection.');
    const info = data.result?.serverInfo;
    const name = info && typeof info.name === 'string' ? info.name : server.name;
    return 'Connected · ' + name;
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
    form.reset();
    render(readServers());
    checkServer(server.id);
  });

  byId('open-settings')?.addEventListener('click', () => dialog.showModal());
  byId('settings-close')?.addEventListener('click', () => dialog.close());
  byId('settings-model-setup')?.addEventListener('click', () => {
    dialog.close();
    openModelSetup();
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  render(readServers());
}
