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

function persist() {
  writeRecords({
    activity,
    completed,
    projectInstructions: stored.projectInstructions,
    threads: stored.threads,
    currentThreadId: stored.currentThreadId
  });
}

function openModelSetup() {
  const drawer = byId('model-setup-panel');
  if (!drawer) return;
  drawer.open = true;
  drawer.scrollIntoView({ block: 'nearest' });
}

if (location.hash === '#models' || location.hash === '#devices') openModelSetup();

function record(title, result) {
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
let localModel = null;
let activeRun = null;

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
  if (window.goliathDisplay) window.goliathDisplay.commandState(running ? (activeRun?.label || 'Command') : '', running);
  document.body.classList.toggle('processing', running);
}

function setExecutionModel(model) {
  localModel = model;
  if (window.goliathDisplay) window.goliathDisplay.setModel(model ? model.id : '');
  byId('command-target').textContent = model ? model.id : 'No model yet';
  byId('command-manage').textContent = model ? 'Change model' : 'Set up model';
  const drawer = byId('model-setup-panel');
  if (drawer && goliathAppShell && !model) drawer.open = true;
  promptInput.placeholder = model ? 'Ask ' + model.id + '…' : 'Ask the model…';
  chat.showCapabilities(model);
  if (!model && activeRun?.model) {
    finishRun(activeRun, 'stopped');
  } else if (!activeRun) {
    setFeedback('idle', model
      ? 'Commands go to ' + model.id + '.'
      : 'Download a model first. Commands go to that model.');
  }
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
    setFeedback('error', 'Enter a command.');
    promptInput.focus();
    return;
  }
  if (!localModel) {
    const ticket = ++connectTicket;
    openModelSetup();
    setFeedback('running', 'Connecting to the model on this device…');
    try {
      await connectForCommand(ticket);
    } catch (error) {
      if (ticket !== connectTicket) return;
      setFeedback('error', error.message);
      return;
    }
    if (ticket !== connectTicket) return;
    if (!localModel) {
      setFeedback('error', 'Download a model first. After it loads, your command goes to that model.');
      return;
    }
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
    setFeedback('stopped', detailText?.trim() ? 'Model request stopped. Partial reply kept.' : 'Model request canceled.');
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
  const reply = (detailText && detailText.trim()) || '';
  completed += 1;
  persist();
  setFeedback('complete', reply || 'The command finished without any text.');
  record('Completed · ' + run.label, 'complete');
  window.goliathDisplay?.showReply(reply || 'The command finished without any text.');
}
stopButton.addEventListener('click', () => {
  connectTicket += 1;
  if (activeRun) finishRun(activeRun, 'stopped');
});
form.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  connectTicket += 1;
  if (!activeRun) return;
  event.preventDefault();
  finishRun(activeRun, 'stopped');
});
const models = setupLocalModels(setExecutionModel);
setupDevices(models);
let connectTicket = 0;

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
    if (enginePhase() === 'error') throw new Error('The model did not start. Download it again from Set up model.');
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
    const route = /^(?:open|show|go to) (?:the )?(overview|(?:local )?models|connectors|devices|activity|plan|checklist)$/.exec(intent);
    if (route) {
      const name = route[1].replace('local ', '');
      if (name === 'checklist') {
        location.href = new URL('checklist.html', document.baseURI).href;
        report('Opened the build checklist.');
        return;
      }
      if (name === 'models' || name === 'devices') {
        openModelSetup();
        report(name === 'devices' ? 'Model setup is open. Use A model on another phone if it is not on this device.' : 'Model setup is open.');
        return;
      }
      promptInput.focus();
      report('Everything is on this screen. Say the command you want to run.');
      return;
    }
    if (/^(?:stop|cancel)(?: (?:the )?(?:request|generation|model))?$/.test(intent)) {
      if (activeRun) {
        finishRun(activeRun, 'stopped');
        report('Canceled the model request.');
      } else {
        connectTicket += 1;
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
    const useDraft = run && (!draft || /^(?:the )?command$/i.test(draft));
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
