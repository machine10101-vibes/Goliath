const modelProviders = {
  ollama: {
    url: 'http://127.0.0.1:11434',
    list: '/api/tags',
    chat: '/api/chat',
    models(data) {
      if (!Array.isArray(data.models)) return null;
      return data.models.filter((entry) => entry && !entry.remote_host && !entry.remote_model)
        .map((entry) => entry.name ?? entry.model)
        .filter((id) => typeof id === 'string' && !/[:-]cloud(?:$|:)/i.test(id));
    },
    answer: (data) => modelAdapter.visibleAnswer(data.message?.content || '')
  },
  openai: {
    url: 'http://127.0.0.1:1234/v1',
    list: '/v1/models',
    chat: '/v1/chat/completions',
    models: (data) => Array.isArray(data.data) ? data.data.map((entry) => entry?.id) : null,
    answer: (data) => modelAdapter.visibleAnswer(data.choices?.[0]?.message?.content || '')
  },
  pocketpal: {
    url: 'http://127.0.0.1:8080/v1',
    list: '/v1/models',
    chat: '/v1/chat/completions',
    models: (data) => Array.isArray(data.data) ? data.data.map((entry) => entry?.id) : null,
    answer: (data) => modelAdapter.visibleAnswer(data.choices?.[0]?.message?.content || '')
  },
  goliath: {
    url: 'http://127.0.0.1:8080/v1',
    list: '/v1/models',
    chat: '/v1/chat/completions',
    models: (data) => Array.isArray(data.data) ? data.data.map((entry) => entry?.id) : null,
    answer: (data) => modelAdapter.visibleAnswer(data.choices?.[0]?.message?.content || '')
  }
};

async function fetchLocal(url, options) {
  try {
    return await fetch(url, options);
  } catch (error) {
    if (!options.targetAddressSpace) throw error;
    const fallback = {};
    for (const key in options) {
      if (key !== 'targetAddressSpace') fallback[key] = options[key];
    }
    try {
      return await fetch(url, fallback);
    } catch {
      throw error;
    }
  }
}

function readModelEndpoint(address, provider, token) {
  const url = new URL(address);
  const ipv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(url.hostname);
  const ip = url.hostname.split('.').map(Number);
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' ||
    (ipv4 && ip[0] === 127);
  const privateNetwork = ipv4 && (
    ip[0] === 10 ||
    (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31) ||
    (ip[0] === 192 && ip[1] === 168)
  );
  if ((!loopback && !privateNetwork) || !['http:', 'https:'].includes(url.protocol) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error('Use an HTTP or HTTPS loopback address or private IPv4 address without credentials, query, or fragment.');
  }
  const apiSuffix = provider === modelProviders.ollama ? /\/api$/ : /\/v1$/;
  const path = url.pathname.replace(/\/+$/, '').replace(apiSuffix, '');
  return { base: url.origin + path, provider, token, addressSpace: loopback ? 'loopback' : 'local' };
}

async function requestLocalModel(endpoint, path, signal, body) {
  const headers = { Accept: 'application/json' };
  if (endpoint.token) headers.Authorization = 'Bearer ' + endpoint.token;
  if (body) headers['Content-Type'] = 'application/json';
  let response;
  try {
    const options = {
      method: body ? 'POST' : 'GET',
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal,
      mode: 'cors',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store'
    };
    options.targetAddressSpace = endpoint.addressSpace;
    response = await fetchLocal(endpoint.base + path, options);
  } catch (error) {
    if (signal.aborted) throw signal.reason ?? error;
    throw new Error('Could not reach the model server. Check the address, server CORS settings, and local network permission.', { cause: error });
  }
  if (!response.ok) throw new Error(await readModelHttpError(response));
  try {
    return await response.json();
  } catch (error) {
    if (signal.aborted) throw signal.reason ?? error;
    throw new Error('The server response was not valid JSON. Check that the server URL and provider match.', { cause: error });
  }
}

async function readModelHttpError(response, endpoint) {
  let detail = '';
  try {
    const data = await response.json();
    const error = Array.isArray(data) ? data[0]?.error : data && data.error;
    if (typeof error === 'string') detail = error;
    else if (error && typeof error === 'object') {
      detail = endpoint?.cloud
        ? [error.code, error.type, error.status, error.message].filter((part) => typeof part === 'string' && part).join(' · ')
        : error.code || error.message || '';
    }
  } catch {
    /* Status text is enough when the body is not JSON. */
  }
  if (endpoint?.cloud) return modelAdapter.mapCloudHttpError(response.status, detail, endpoint.provider.label);
  return modelAdapter.mapHttpError(response.status, detail);
}

function unreachableMessage(endpoint) {
  return endpoint?.cloud
    ? 'Could not reach ' + endpoint.provider.label + '. Check this device’s internet connection.'
    : 'Could not reach the model server. Check the address, server CORS settings, and local network permission.';
}

function providerName(model) {
  if (model.endpoint.cloud) return model.endpoint.provider.format === 'anthropic' ? 'anthropic' : 'cloud';
  if (model.endpoint.provider === modelProviders.ollama) return 'ollama';
  if (model.endpoint.provider === modelProviders.pocketpal) return 'pocketpal';
  if (model.endpoint.provider === modelProviders.goliath) return 'goliath';
  return 'openai';
}

function chatRequestBody(model, messages) {
  const name = providerName(model);
  const body = { model: model.id, messages, stream: true };
  if (name === 'cloud') {
    body[model.endpoint.provider.maxTokensField || 'max_tokens'] = 8192;
    body.stream_options = { include_usage: true };
    return body;
  }
  if (name !== 'ollama') {
    body.max_tokens = 2048;
    body.stream_options = { include_usage: true };
  }
  if (name === 'pocketpal' || name === 'goliath') {
    body.chat_template_kwargs = { enable_thinking: false };
    /* Qwen's non-thinking sampler. Without it a 4B model loops into junk like a binary-digit rant. */
    body.temperature = 0.7;
    body.top_p = 0.8;
    body.top_k = 20;
    body.presence_penalty = 1.5;
  }
  return body;
}

function modelLabel(id) {
  const text = String(id || '').trim();
  const cut = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'));
  const base = (cut >= 0 ? text.slice(cut + 1) : text).replace(/\.gguf$/i, '');
  return base || 'Model';
}

function isMobileDevice() {
  return typeof navigator === 'object' && /Android|iPhone|iPad/i.test(navigator.userAgent || '');
}

function inGoliathApp() {
  return typeof navigator === 'object' && /GoliathApp/.test(navigator.userAgent || '');
}

function thisDeviceTargets() {
  const goliath = {
    key: 'goliath',
    label: 'Goliath',
    url: 'http://127.0.0.1:8080/v1',
    device: { kind: 'android', app: 'Goliath' }
  };
  const pocketpal = {
    key: 'pocketpal',
    label: 'PocketPal',
    url: 'http://127.0.0.1:8080/v1',
    device: { kind: 'android', app: 'PocketPal' }
  };
  const ollama = { key: 'ollama', label: 'Ollama', url: 'http://127.0.0.1:11434', device: null };
  const openai = { key: 'openai', label: 'LM Studio', url: 'http://127.0.0.1:1234/v1', device: null };
  if (inGoliathApp()) return [goliath, ollama, openai];
  return isMobileDevice() ? [pocketpal, ollama, openai] : [ollama, openai, pocketpal];
}

function modelChoice(hit, id) {
  return {
    endpoint: hit.endpoint,
    id,
    device: hit.device,
    source: hit.label,
    label: hit.label + ' · ' + id
  };
}

function explainUnreachable(target, serverUp) {
  const origin = typeof location === 'object' ? location.origin : 'this site';
  if (serverUp && target.key === 'goliath') {
    return 'Goliath is running but blocked this page. Close the app and open it again.';
  }
  if (serverUp && target.key === 'pocketpal') {
    return 'PocketPal is running but blocked this page. Turn the server off, enable Allow web apps, then start it again.';
  }
  if (serverUp && target.key === 'ollama') {
    return 'Ollama is running but blocked this page. Quit it and start it with OLLAMA_ORIGINS=' + origin;
  }
  if (serverUp) {
    return target.label + ' is running but blocked this page. Enable CORS for ' + origin + '.';
  }
  if (target.key === 'goliath') {
    return 'No answer from the Goliath engine at 127.0.0.1:8080. Download a model, then run the command again after it loads.';
  }
  if (target.key === 'pocketpal') {
    return 'No answer from PocketPal at 127.0.0.1:8080. Load a chat model, enable Local API server and Allow web apps, and keep PocketPal in front.';
  }
  if (target.key === 'ollama') {
    return 'No answer from Ollama at 127.0.0.1:11434. Start Ollama on this computer.';
  }
  return 'No answer from LM Studio at 127.0.0.1:1234. Start the local server on this computer.';
}

async function serverResponded(endpoint, signal) {
  try {
    const options = {
      method: 'GET',
      mode: 'no-cors',
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'follow',
      referrerPolicy: 'no-referrer',
      signal,
      targetAddressSpace: endpoint.addressSpace
    };
    await fetchLocal(endpoint.base + endpoint.provider.list, options);
    return true;
  } catch {
    return false;
  }
}

async function probeThisDeviceTarget(target, token, signal) {
  const endpoint = readModelEndpoint(target.url, modelProviders[target.key], token);
  try {
    const data = await requestLocalModel(endpoint, endpoint.provider.list, signal);
    const models = data && endpoint.provider.models(data);
    const ids = Array.isArray(models)
      ? [...new Set(models.filter((id) => typeof id === 'string' && id.trim()))]
      : [];
    return {
      endpoint,
      ids,
      label: target.label,
      device: target.device,
      error: ids.length ? null : (target.key === 'goliath'
        ? 'Goliath answered but no model is loaded. Download a GGUF from the bar above.'
        : target.key === 'pocketpal'
        ? 'PocketPal answered but no model is loaded. Open Qwen in PocketPal and keep the app in front.'
        : target.label + ' answered but listed no chat models.')
    };
  } catch (error) {
    if (signal.aborted && signal.reason) {
      return { endpoint, ids: [], label: target.label, device: target.device, error: signal.reason.message || 'Find timed out. Tap Find models on this device again.' };
    }
    const permission = await loopbackPermissionState();
    if (permission === 'denied') {
      return { endpoint, ids: [], label: target.label, device: target.device, error: 'Chrome blocked loopback. Allow it in site settings, then tap Find again.' };
    }
    const up = await serverResponded(endpoint, signal);
    return { endpoint, ids: [], label: target.label, device: target.device, error: explainUnreachable(target, up) };
  }
}

async function discoverThisDevice(token, signal, onHit) {
  const hits = await Promise.all(thisDeviceTargets().map(async (target) => {
    const hit = await probeThisDeviceTarget(target, token, signal);
    onHit?.(hit);
    return hit;
  }));
  const choices = hits.flatMap((hit) => hit.ids.map((id) => modelChoice(hit, id)));
  return { hits, choices };
}

function hitLine(hit) {
  const host = hit.endpoint.base.replace(/^https?:\/\//, '');
  if (hit.ids.length) return hit.label + ' on ' + host + ' — ' + hit.ids.join(', ');
  return hit.label + ' on ' + host + ' — ' + (hit.error || 'no answer');
}

async function loopbackPermissionState() {
  if (typeof navigator !== 'object' || !navigator.permissions?.query) return 'unknown';
  try {
    const status = await navigator.permissions.query({ name: 'loopback-network' });
    return status.state;
  } catch {
    return 'unknown';
  }
}

function findSteps() {
  if (inGoliathApp()) {
    return [
      'Open Settings and download a model, or add a GGUF already on this phone.',
      'When loading finishes, type a command. That model answers it.'
    ];
  }
  return [
    'Start Ollama or LM Studio on this computer, allow local network access if the browser asks, then tap Find again.'
  ];
}

function discoveryMessage(result, permission) {
  if (result.choices.length === 1) return 'Found ' + result.choices[0].label + ' on this device.';
  if (result.choices.length > 1) {
    return 'Found ' + result.choices.length + ' models on this device. Select one and choose Use model.';
  }
  if (permission === 'denied') {
    return 'The browser is blocking models on this device. Allow local network access, then tap Find again.';
  }
  const detail = result.hits.map((hit) => hit.error).find((error) => error && !/Could not reach the model server/.test(error));
  return detail || 'Nothing on this device accepted the connection. Tap Find again after the model is running.';
}

function readPhoneEndpoint(host, port, token) {
  const raw = String(host || '').trim();
  if (!raw) throw new Error('Enter the phone’s Wi-Fi IPv4 address or the URL shown in PocketPal.');
  let address;
  if (/^https?:\/\//i.test(raw)) {
    address = raw;
  } else {
    if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(raw)) {
      throw new Error('Enter a private IPv4 address such as 192.168.1.42, or the full http URL from PocketPal.');
    }
    const n = Number(port);
    if (!Number.isInteger(n) || n < 1024 || n > 65535) {
      throw new Error('Use the PocketPal local API port (default 8080).');
    }
    address = 'http://' + raw + ':' + n + '/v1';
  }
  return readModelEndpoint(address, modelProviders.pocketpal, token);
}

async function generateLocalReply(model, messages, signal, onDelta, info) {
  const name = providerName(model);
  const normalized = modelAdapter.normalizeMessages(messages);
  const headers = { Accept: 'application/json, text/event-stream, application/x-ndjson' };
  let body = chatRequestBody(model, normalized);
  if (name === 'anthropic') {
    Object.assign(headers, anthropicHeaders(model.endpoint.token));
    body = anthropicRequestBody(model, normalized);
    if (body.fallbacks) headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
  } else if (model.endpoint.token) {
    headers.Authorization = 'Bearer ' + model.endpoint.token;
  }
  headers['Content-Type'] = 'application/json';
  let response;
  try {
    const options = {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
      mode: 'cors',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store'
    };
    if (!model.endpoint.cloud) options.targetAddressSpace = model.endpoint.addressSpace;
    response = await fetchLocal(model.endpoint.base + model.endpoint.provider.chat, options);
  } catch (error) {
    if (signal.aborted) throw signal.reason ?? error;
    throw new Error(unreachableMessage(model.endpoint), { cause: error });
  }
  if (!response.ok) throw new Error(await readModelHttpError(response, model.endpoint));
  if (!response.body) {
    const data = await response.json();
    const reply = data && model.endpoint.provider.answer(data);
    if (typeof reply === 'string' && reply.trim()) {
      onDelta?.(reply.trim());
      return reply.trim();
    }
    const thought = data?.choices?.[0]?.message?.reasoning_content || data?.message?.thinking;
    if (typeof thought === 'string' && thought.trim()) {
      throw new Error('The model thought about this and did not answer. Update the app, then ask again.');
    }
    throw new Error('The model returned no text. Choose a chat model and try again.');
  }

  const consume = name === 'ollama' ? modelAdapter.consumeOllama
    : name === 'anthropic' ? modelAdapter.consumeAnthropic
      : modelAdapter.consumeOpenAI;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let reasoning = '';
  let finished = false;
  while (true) {
    /* After the last text chunk, wait briefly for the usage chunk instead of holding the run open. */
    const { value, done } = finished
      ? await Promise.race([reader.read(), new Promise((resolve) => setTimeout(() => resolve({ done: true }), 1500))])
      : await reader.read();
    const piece = decoder.decode(value || new Uint8Array(), { stream: !done });
    const parsed = consume(buffer, piece + (done && buffer + piece && !(buffer + piece).endsWith('\n') ? '\n' : ''));
    buffer = parsed.rest;
    if (parsed.error) throw new Error(parsed.error);
    if (parsed.usage && info) info.usage = parsed.usage;
    if (parsed.reasoning.length) reasoning += parsed.reasoning.join('');
    if (parsed.deltas.length) {
      text += parsed.deltas.join('');
      const visible = modelAdapter.visibleAnswer(text);
      if (visible.trim()) onDelta?.(visible);
    }
    if (done) break;
    if (parsed.done) {
      if (name === 'ollama' || name === 'anthropic' || !info || info.usage) break;
      finished = true;
    }
  }
  reader.cancel().catch(() => {});
  const answer = modelAdapter.visibleAnswer(text).trim();
  if (answer) return answer;
  if (buffer.trim()) {
    try {
      const data = JSON.parse(buffer);
      const reply = model.endpoint.provider.answer(data);
      if (typeof reply === 'string' && reply.trim()) {
        onDelta?.(reply.trim());
        return reply.trim();
      }
    } catch {
      /* Stream did not include a complete JSON object. */
    }
  }
  /* Thinking is not the reply. Showing it is why a question like "10 + 10" never came back as 20. */
  if (reasoning.trim()) {
    throw new Error('The model thought about this and did not answer. Update the app, then ask again.');
  }
  throw new Error('The model returned no text. Choose a chat model and try again.');
}

function renderFindSteps() {
  if (typeof document === 'undefined' || !inGoliathApp()) return;
  const appModels = document.getElementById('app-models');
  if (appModels) appModels.hidden = false;
  const guide = document.querySelector('#models-panel details.model-guide');
  if (guide) guide.hidden = true;
  const steps = findSteps();
  const list = document.getElementById('model-steps');
  if (!list) return;
  list.replaceChildren();
  for (const text of steps) {
    const item = document.createElement('li');
    item.textContent = text;
    list.appendChild(item);
  }
}

function setupLocalModels(onConnectionChange) {
  renderFindSteps();
  const element = (id) => document.getElementById(id);
  const form = element('model-form');
  const providerInput = element('model-provider');
  const urlInput = element('model-url');
  const tokenInput = element('model-token');
  const findButton = element('discover-models');
  const deviceFindButton = element('discover-device-models');
  const selection = element('model-selection');
  const deviceSelection = element('device-model-selection');
  const modelSelect = element('model-id');
  const deviceModelSelect = element('device-model-id');
  const status = element('model-status');
  const deviceStatus = element('device-status');
  const listeners = [];
  let pending;
  let catalog = [];
  let active;

  function report(message, error = false) {
    status.textContent = message;
    status.dataset.state = error ? 'error' : 'idle';
    if (deviceStatus) {
      deviceStatus.textContent = message;
      deviceStatus.dataset.state = error ? 'error' : 'idle';
    }
  }

  function showScanLog(lines) {
    for (const id of ['model-scan-log', 'device-scan-log']) {
      const log = element(id);
      if (!log) continue;
      log.replaceChildren(...lines.map((text) => {
        const item = document.createElement('li');
        item.textContent = text;
        return item;
      }));
      log.hidden = !lines.length;
    }
  }

  function showSteps(visible) {
    const list = element('model-steps');
    if (list) list.hidden = !visible;
  }

  function resetDiscovery() {
    pending?.abort();
    pending = undefined;
    findButton.disabled = false;
    if (deviceFindButton) deviceFindButton.disabled = false;
    catalog = [];
    selection.hidden = true;
    if (deviceSelection) deviceSelection.hidden = true;
    showScanLog([]);
    showSteps(false);
  }

  function fillChoices(choices) {
    catalog = choices;
    const options = choices.map((choice, index) => new Option(choice.label, String(index)));
    modelSelect.replaceChildren(...options.map((option) => option.cloneNode(true)));
    if (deviceModelSelect) {
      deviceModelSelect.replaceChildren(...choices.map((choice, index) => new Option(choice.label, String(index))));
    }
    selection.hidden = !choices.length;
    if (deviceSelection) deviceSelection.hidden = !choices.length;
    if (active) {
      const current = choices.findIndex((choice) =>
        choice.id === active.id && choice.endpoint.base === active.endpoint.base
      );
      if (current >= 0) {
        modelSelect.value = String(current);
        if (deviceModelSelect) deviceModelSelect.value = String(current);
      }
    }
  }

  function connectFromSelect(select) {
    const choice = catalog[Number(select.value)];
    if (!choice) return;
    connect(choice);
    report('Using ' + choice.label + '.');
  }

  async function scanThisDevice() {
    if (pending) return;
    const request = new AbortController();
    pending = request;
    findButton.disabled = true;
    if (deviceFindButton) deviceFindButton.disabled = true;
    showScanLog(thisDeviceTargets().map((target) => 'Checking ' + target.label + '…'));
    window.goliathDisplay?.push('Find models on this device', 'running');
    report('Looking for models on this device. Allow loopback / local network access if Chrome asks.');
    const timer = setTimeout(() => request.abort(new DOMException('Model discovery timed out.', 'TimeoutError')), 60000);
    try {
      const seen = [];
      const result = await discoverThisDevice('', request.signal, (hit) => {
        seen.push(hit);
        const pendingLabels = thisDeviceTargets()
          .filter((target) => !seen.some((item) => item.label === target.label))
          .map((target) => 'Checking ' + target.label + '…');
        showScanLog(seen.map(hitLine).concat(pendingLabels));
      });
      if (pending !== request) return;
      fillChoices(result.choices);
      showScanLog(result.hits.map(hitLine));
      const permission = result.choices.length ? 'granted' : await loopbackPermissionState();
      showSteps(!result.choices.length);
      report(discoveryMessage(result, permission), !result.choices.length);
      window.goliathDisplay?.push(
        result.choices.length ? 'Found ' + result.choices[0].label : 'No model answered on this device',
        result.choices.length ? 'complete' : 'error'
      );
      if (result.choices.length === 1) connect(result.choices[0]);
    } catch (error) {
      if (pending === request) {
        showSteps(true);
        report(discoveryMessage({ hits: [{ error: error.message }], choices: [] }, 'unknown'), true);
      }
    } finally {
      clearTimeout(timer);
      if (pending === request) {
        pending = undefined;
        findButton.disabled = false;
        if (deviceFindButton) deviceFindButton.disabled = false;
      }
    }
  }

  function showActive(model) {
    const label = model
      ? (model.device ? model.device.app + ' · ' + modelLabel(model.id) : modelLabel(model.id))
      : '';
    element('active-model-name').textContent = label;
    element('model-active').hidden = !model;
  }

  function notify() {
    onConnectionChange(active || null);
    for (const fn of listeners) fn(active || null);
  }

  function connect(model) {
    active = model;
    showActive(model);
    notify();
  }

  function disconnect() {
    active = undefined;
    tokenInput.value = '';
    showActive(null);
    resetDiscovery();
    report('Disconnected. Find models on this device when you want to connect again.');
    notify();
  }

  function updateSetup() {
    const name = providerInput.value;
    element('model-token-field').hidden = name === 'ollama';
    element('model-setup').textContent = name === 'ollama'
      ? 'Start Ollama with OLLAMA_ORIGINS set to ' + location.origin + ' and download a chat model. Find models on this device probes 127.0.0.1:11434.'
      : name === 'pocketpal'
        ? 'On this phone, load a chat model in PocketPal, enable Local API server and Allow web apps. Find models probes 127.0.0.1:8080. Allow other devices on the network only if Goliath is open on a different machine.'
        : name === 'goliath'
          ? 'The Goliath app serves this model at 127.0.0.1:8080. Download a GGUF from the bar above if Find does not see one.'
          : 'Start your server with CORS enabled. For LM Studio, use the Developer tab or run lms server start --cors. Find models on this device probes 127.0.0.1:1234.';
  }

  providerInput.addEventListener('change', () => {
    const provider = modelProviders[providerInput.value];
    urlInput.value = provider.url;
    tokenInput.value = '';
    updateSetup();
    resetDiscovery();
    report('');
  });
  for (const input of [urlInput, tokenInput]) {
    input.addEventListener('input', () => {
      resetDiscovery();
      report('');
    });
  }

  const downloadQwen = element('download-qwen');
  const chooseGguf = element('choose-gguf');
  if (downloadQwen) {
    downloadQwen.addEventListener('click', () => {
      if (window.GoliathNative && typeof window.GoliathNative.downloadQwen === 'function') {
        window.goliathDisplay?.push('Download Qwen 3.5 4B', 'running');
        window.GoliathNative.downloadQwen();
      }
    });
  }
  if (chooseGguf) {
    chooseGguf.addEventListener('click', () => {
      if (window.GoliathNative && typeof window.GoliathNative.chooseModel === 'function') {
        window.goliathDisplay?.push('Choose a GGUF file', 'running');
        window.GoliathNative.chooseModel();
      }
    });
  }

  async function connectIfReady() {
    if (active) return active;
    if (pending) return null;
    const request = new AbortController();
    const timer = setTimeout(() => request.abort(), 4000);
    pending = request;
    try {
      const result = await discoverThisDevice('', request.signal);
      if (pending !== request) return active || null;
      if (result.choices.length === 1) {
        fillChoices(result.choices);
        connect(result.choices[0]);
        showSteps(false);
        report('Using ' + result.choices[0].label + '.');
        return active;
      }
      if (result.choices.length > 1) {
        fillChoices(result.choices);
        report('Select a model and choose Use model.');
      }
      return null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      if (pending === request) pending = undefined;
    }
  }

  findButton.addEventListener('click', (event) => {
    event.preventDefault();
    scanThisDevice();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    pending?.abort();
    let endpoint;
    try {
      const provider = modelProviders[providerInput.value];
      const token = provider === modelProviders.ollama ? '' : tokenInput.value.trim();
      endpoint = readModelEndpoint(urlInput.value, provider, token);
    } catch (error) {
      report(error instanceof TypeError ? 'Enter a full local server URL, including http:// or https://.' : error.message, true);
      return;
    }
    const request = new AbortController();
    pending = request;
    findButton.disabled = true;
    if (deviceFindButton) deviceFindButton.disabled = true;
    report('Looking for models on that server…');
    const timer = setTimeout(() => request.abort(new DOMException('Model discovery timed out.', 'TimeoutError')), 30000);
    try {
      const data = await requestLocalModel(endpoint, endpoint.provider.list, request.signal);
      if (pending !== request) return;
      const models = data && endpoint.provider.models(data);
      if (!Array.isArray(models)) throw new Error('The server returned an unexpected model list. Check the provider setting.');
      const ids = [...new Set(models.filter((id) => typeof id === 'string' && id.trim()))];
      if (!ids.length) {
        fillChoices([]);
        report('No local models available. Download or load a chat model, then try again.', true);
        return;
      }
      const device = endpoint.provider === modelProviders.pocketpal
        ? { kind: 'android', app: 'PocketPal' }
        : endpoint.provider === modelProviders.goliath
          ? { kind: 'android', app: 'Goliath' }
          : null;
      const hit = {
        endpoint,
        ids,
        label: endpoint.provider === modelProviders.ollama
          ? 'Ollama'
          : device ? device.app : 'Local server',
        device
      };
      fillChoices(ids.map((id) => modelChoice(hit, id)));
      report(ids.length === 1 ? 'Found ' + ids[0] + '.' : 'Select a model and choose Use model.');
      if (ids.length === 1) connect(catalog[0]);
    } catch (error) {
      if (pending === request) report(error.message, true);
    } finally {
      clearTimeout(timer);
      if (pending === request) {
        pending = undefined;
        findButton.disabled = false;
        if (deviceFindButton) deviceFindButton.disabled = false;
      }
    }
  });

  element('activate-model').addEventListener('click', () => connectFromSelect(modelSelect));

  element('disconnect-model').addEventListener('click', () => {
    disconnect();
    findButton.focus();
  });

  updateSetup();
  return {
    connect,
    disconnect,
    connectFromSelect,
    connectIfReady,
    scanThisDevice,
    setChoices(choices, message, error = false) {
      fillChoices(choices);
      report(message, error);
    },
    getActive: () => active || null,
    onChange(fn) {
      listeners.push(fn);
      fn(active || null);
    }
  };
}

/* Hosted models reached with the user's own API key. Each request goes straight from this page to the provider. */
const cloudProviders = {
  anthropic: {
    key: 'anthropic',
    label: 'Anthropic',
    format: 'anthropic',
    base: 'https://api.anthropic.com/v1',
    list: '/models?limit=100',
    chat: '/messages',
    keyHint: 'sk-ant-…',
    preferred: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
    models: (data) => Array.isArray(data.data) ? data.data.map((entry) => entry?.id) : null,
    answer: (data) => Array.isArray(data.content)
      ? data.content.filter((block) => block?.type === 'text').map((block) => block.text).join('')
      : ''
  },
  openai: {
    key: 'openai',
    label: 'OpenAI',
    format: 'openai',
    base: 'https://api.openai.com/v1',
    list: '/models',
    chat: '/chat/completions',
    keyHint: 'sk-…',
    maxTokensField: 'max_completion_tokens',
    models: (data) => Array.isArray(data.data)
      ? data.data.map((entry) => entry?.id).filter((id) => typeof id === 'string' &&
        /^(?:gpt-|o\d|chatgpt-)/.test(id) &&
        !/(?:audio|realtime|tts|transcribe|image|embedding|search|instruct|moderation|codex)/.test(id))
      : null,
    answer: (data) => modelAdapter.visibleAnswer(data.choices?.[0]?.message?.content || '')
  },
  gemini: {
    key: 'gemini',
    label: 'Google Gemini',
    format: 'openai',
    base: 'https://generativelanguage.googleapis.com/v1beta/openai',
    list: '/models',
    chat: '/chat/completions',
    keyHint: 'AIza…',
    models: (data) => Array.isArray(data.data)
      ? data.data.map((entry) => String(entry?.id || '').replace(/^models\//, ''))
        .filter((id) => /^gemini-/.test(id) && !/(?:embedding|tts|image|audio|live)/.test(id))
      : null,
    answer: (data) => modelAdapter.visibleAnswer(data.choices?.[0]?.message?.content || '')
  },
  openrouter: {
    key: 'openrouter',
    label: 'OpenRouter',
    format: 'openai',
    base: 'https://openrouter.ai/api/v1',
    list: '/models',
    chat: '/chat/completions',
    keyHint: 'sk-or-…',
    models: (data) => Array.isArray(data.data)
      ? data.data.filter((entry) => {
        const output = entry?.architecture?.output_modalities;
        return !Array.isArray(output) || output.includes('text');
      }).map((entry) => entry?.id)
      : null,
    answer: (data) => modelAdapter.visibleAnswer(data.choices?.[0]?.message?.content || '')
  }
};

const cloudStorageKey = 'goliath.cloud';

function cloudEndpoint(provider, key) {
  return { base: provider.base, provider, token: key, addressSpace: 'public', cloud: true };
}

function cloudChoice(provider, key, id) {
  return {
    endpoint: cloudEndpoint(provider, key),
    id,
    device: null,
    source: provider.label,
    label: provider.label + ' · ' + id
  };
}

function anthropicHeaders(key) {
  return {
    'x-api-key': key,
    'anthropic-version': '2026-10-21',
    'anthropic-dangerous-direct-browser-access': 'true'
  };
}

/* Claude takes the system prompt as its own field, and the first turn must be the user's. */
function anthropicRequestBody(model, messages) {
  const system = messages.filter((item) => item.role === 'system').map((item) => item.content).join('\n\n');
  const turns = messages.filter((item) => item.role !== 'system');
  while (turns.length && turns[0].role !== 'user') turns.shift();
  const body = { model: model.id, max_tokens: 16000, stream: true, messages: turns };
  if (system) body.system = system;
  /* These models can decline a request; with fallbacks the server retries it on another Claude model instead. */
  if (/^claude-(?:fable-5-[12]|opus-5(?:-5)?|sonnet-5-5)$/.test(model.id)) body.fallbacks = 'default';
  return body;
}

function sortCloudModels(provider, ids) {
  const unique = [...new Set(ids.filter((id) => typeof id === 'string' && id.trim()))];
  const rank = (id) => {
    const index = (provider.preferred || []).indexOf(id);
    return index < 0 ? Infinity : index;
  };
  return unique.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

async function listCloudModels(provider, key, signal) {
  const headers = { Accept: 'application/json' };
  if (provider.format === 'anthropic') Object.assign(headers, anthropicHeaders(key));
  else headers.Authorization = 'Bearer ' + key;
  const endpoint = cloudEndpoint(provider, key);
  let response;
  try {
    response = await fetch(provider.base + provider.list, {
      method: 'GET', headers, signal, mode: 'cors', credentials: 'omit',
      redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store'
    });
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? error;
    throw new Error(unreachableMessage(endpoint), { cause: error });
  }
  if (!response.ok) throw new Error(await readModelHttpError(response, endpoint));
  const data = await response.json();
  const ids = data && provider.models(data);
  if (!Array.isArray(ids)) throw new Error(provider.label + ' returned an unexpected model list.');
  return sortCloudModels(provider, ids);
}

function readCloudStore() {
  try {
    const raw = JSON.parse(localStorage.getItem(cloudStorageKey) || 'null');
    const store = { keys: {}, models: {}, active: null };
    if (!raw || typeof raw !== 'object') return store;
    for (const name of Object.keys(cloudProviders)) {
      if (typeof raw.keys?.[name] === 'string' && raw.keys[name]) {
        store.keys[name] = raw.keys[name];
        store.models[name] = Array.isArray(raw.models?.[name]) ? raw.models[name].filter((id) => typeof id === 'string').slice(0, 800) : [];
      }
    }
    if (raw.active && store.keys[raw.active.provider] && typeof raw.active.id === 'string') store.active = raw.active;
    return store;
  } catch {
    return { keys: {}, models: {}, active: null };
  }
}

function writeCloudStore(store) {
  localStorage.setItem(cloudStorageKey, JSON.stringify(store));
}

function setupCloudModels(models) {
  const element = (id) => document.getElementById(id);
  const form = element('cloud-form');
  if (!form) return null;
  const providerInput = element('cloud-provider');
  const keyInput = element('cloud-key');
  const list = element('cloud-list');
  const status = element('cloud-status');
  const selection = element('cloud-selection');
  const select = element('cloud-model-id');
  let store = readCloudStore();
  let pending = null;

  function report(message, error = false) {
    status.textContent = message;
    status.dataset.state = error ? 'error' : 'idle';
  }

  function choiceFor(name, id) {
    const provider = cloudProviders[name];
    return provider && store.keys[name] ? cloudChoice(provider, store.keys[name], id) : null;
  }

  function renderPicker() {
    const groups = [];
    for (const [name, provider] of Object.entries(cloudProviders)) {
      const ids = store.models[name] || [];
      if (!store.keys[name] || !ids.length) continue;
      const group = document.createElement('optgroup');
      group.label = provider.label;
      for (const id of ids) group.append(new Option(id, name + '\n' + id));
      groups.push(group);
    }
    select.replaceChildren(...groups);
    selection.hidden = !groups.length;
    const active = models.getActive();
    if (active?.endpoint.cloud) select.value = active.endpoint.provider.key + '\n' + active.id;
  }

  function renderList() {
    list.replaceChildren();
    for (const [name, provider] of Object.entries(cloudProviders)) {
      if (!store.keys[name]) continue;
      const item = document.createElement('li');
      const copy = document.createElement('div');
      copy.className = 'model-copy';
      const title = document.createElement('strong');
      title.textContent = provider.label;
      const detail = document.createElement('span');
      const count = (store.models[name] || []).length;
      detail.textContent = 'Key ending ' + store.keys[name].slice(-4) + ' · ' + count + (count === 1 ? ' model' : ' models');
      copy.append(title, detail);
      const actions = document.createElement('div');
      actions.className = 'model-actions';
      const refresh = document.createElement('button');
      refresh.type = 'button';
      refresh.textContent = 'Refresh';
      refresh.addEventListener('click', () => addKey(name, store.keys[name]));
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.dataset.role = 'remove';
      remove.textContent = 'Remove';
      remove.addEventListener('click', () => removeKey(name));
      actions.append(refresh, remove);
      item.append(copy, actions);
      list.append(item);
    }
    list.hidden = !list.childElementCount;
  }

  function render() {
    renderList();
    renderPicker();
  }

  async function addKey(name, key) {
    const provider = cloudProviders[name];
    if (!provider || !key || pending) return;
    pending = new AbortController();
    const timer = setTimeout(() => pending?.abort(new DOMException('Timed out.', 'TimeoutError')), 20000);
    report('Checking the key with ' + provider.label + '…');
    try {
      const ids = await listCloudModels(provider, key, pending.signal);
      if (!ids.length) throw new Error(provider.label + ' accepted the key but offered no chat models.');
      store.keys[name] = key;
      store.models[name] = ids.slice(0, 800);
      writeCloudStore(store);
      keyInput.value = '';
      render();
      report(provider.label + ' connected with ' + ids.length + (ids.length === 1 ? ' model' : ' models') + '. Pick one from the model button.');
      window.goliathDisplay?.push('Connected ' + provider.label, 'complete');
      if (!models.getActive()) use(name, ids[0]);
    } catch (error) {
      report(error?.name === 'TimeoutError' ? provider.label + ' did not answer in time. Retry.' : error.message, true);
    } finally {
      clearTimeout(timer);
      pending = null;
    }
  }

  function removeKey(name) {
    const active = models.getActive();
    delete store.keys[name];
    delete store.models[name];
    if (store.active?.provider === name) store.active = null;
    writeCloudStore(store);
    if (active?.endpoint.cloud && active.endpoint.provider.key === name) models.disconnect();
    render();
    report(cloudProviders[name].label + ' key removed from this device.');
  }

  function use(name, id) {
    const choice = choiceFor(name, id);
    if (!choice) return;
    models.connect(choice);
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const key = keyInput.value.trim();
    if (!key) {
      report('Paste an API key first.', true);
      return;
    }
    addKey(providerInput.value, key);
  });
  providerInput.addEventListener('change', () => {
    keyInput.placeholder = cloudProviders[providerInput.value]?.keyHint || '';
  });
  keyInput.placeholder = cloudProviders[providerInput.value]?.keyHint || '';
  element('activate-cloud-model')?.addEventListener('click', () => {
    const [name, id] = String(select.value).split('\n');
    use(name, id);
  });

  if (store.active && !models.getActive()) use(store.active.provider, store.active.id);
  models.onChange((model) => {
    const next = model?.endpoint.cloud ? { provider: model.endpoint.provider.key, id: model.id } : null;
    if (JSON.stringify(next) !== JSON.stringify(store.active)) {
      store.active = next;
      writeCloudStore(store);
    }
    renderPicker();
  });
  render();
  return { hasKeys: () => Object.keys(store.keys).length > 0 };
}
