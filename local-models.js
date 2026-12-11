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
    answer: (data) => data.message?.content
  },
  openai: {
    url: 'http://127.0.0.1:1234/v1',
    list: '/v1/models',
    chat: '/v1/chat/completions',
    models: (data) => Array.isArray(data.data) ? data.data.map((entry) => entry?.id) : null,
    answer: (data) => data.choices?.[0]?.message?.content || data.choices?.[0]?.message?.reasoning_content
  },
  pocketpal: {
    url: 'http://192.168.1.1:8080/v1',
    list: '/v1/models',
    chat: '/v1/chat/completions',
    models: (data) => Array.isArray(data.data) ? data.data.map((entry) => entry?.id) : null,
    answer: (data) => data.choices?.[0]?.message?.content || data.choices?.[0]?.message?.reasoning_content
  }
};

const supportsAddressSpaceHints = (() => {
  try {
    return new Request(location.href, { targetAddressSpace: 'loopback' }).targetAddressSpace === 'loopback';
  } catch {
    return false;
  }
})();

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
    response = await fetch(endpoint.base + path, {
      method: body ? 'POST' : 'GET',
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal,
      mode: 'cors',
      ...(supportsAddressSpaceHints ? { targetAddressSpace: endpoint.addressSpace } : {}),
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store'
    });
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

async function readModelHttpError(response) {
  let detail = '';
  try {
    const data = await response.json();
    const error = data && data.error;
    if (typeof error === 'string') detail = error;
    else if (error && typeof error === 'object') detail = error.code || error.message || '';
  } catch {
    /* Status text is enough when the body is not JSON. */
  }
  return modelAdapter.mapHttpError(response.status, detail);
}

function providerName(model) {
  if (model.endpoint.provider === modelProviders.ollama) return 'ollama';
  if (model.endpoint.provider === modelProviders.pocketpal) return 'pocketpal';
  return 'openai';
}

function chatRequestBody(model, messages) {
  const name = providerName(model);
  const body = { model: model.id, messages, stream: true };
  if (name !== 'ollama') {
    body.max_tokens = 2048;
    body.stream_options = { include_usage: true };
  }
  if (name === 'pocketpal') body.chat_template_kwargs = { enable_thinking: false };
  return body;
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

async function generateLocalReply(model, messages, signal, onDelta) {
  const name = providerName(model);
  const normalized = modelAdapter.normalizeMessages(messages);
  const headers = { Accept: 'application/json, text/event-stream, application/x-ndjson' };
  if (model.endpoint.token) headers.Authorization = 'Bearer ' + model.endpoint.token;
  headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch(model.endpoint.base + model.endpoint.provider.chat, {
      method: 'POST',
      headers,
      body: JSON.stringify(chatRequestBody(model, normalized)),
      signal,
      mode: 'cors',
      ...(supportsAddressSpaceHints ? { targetAddressSpace: model.endpoint.addressSpace } : {}),
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store'
    });
  } catch (error) {
    if (signal.aborted) throw signal.reason ?? error;
    throw new Error('Could not reach the model server. Check the address, server CORS settings, and local network permission.', { cause: error });
  }
  if (!response.ok) throw new Error(await readModelHttpError(response));
  if (!response.body) {
    const data = await response.json();
    const reply = data && model.endpoint.provider.answer(data);
    if (typeof reply !== 'string' || !reply.trim()) throw new Error('The model returned no text. Choose a chat model and try again.');
    onDelta?.(reply);
    return reply;
  }

  const consume = name === 'ollama' ? modelAdapter.consumeOllama : modelAdapter.consumeOpenAI;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  while (true) {
    const { value, done } = await reader.read();
    const piece = decoder.decode(value || new Uint8Array(), { stream: !done });
    const parsed = consume(buffer, piece + (done && buffer + piece && !(buffer + piece).endsWith('\n') ? '\n' : ''));
    buffer = parsed.rest;
    if (parsed.error) throw new Error(parsed.error);
    if (parsed.deltas.length) {
      text += parsed.deltas.join('');
      onDelta?.(text);
    }
    if (parsed.done || done) break;
  }
  if (!text.trim() && buffer.trim()) {
    try {
      const data = JSON.parse(buffer);
      const reply = model.endpoint.provider.answer(data);
      if (typeof reply === 'string' && reply.trim()) {
        onDelta?.(reply);
        return reply;
      }
    } catch {
      /* Stream did not include a complete JSON object. */
    }
  }
  if (!text.trim()) throw new Error('The model returned no text. Choose a chat model and try again.');
  return text;
}

function setupLocalModels(onConnectionChange) {
  const element = (id) => document.getElementById(id);
  const form = element('model-form');
  const providerInput = element('model-provider');
  const urlInput = element('model-url');
  const tokenInput = element('model-token');
  const findButton = element('discover-models');
  const selection = element('model-selection');
  const modelSelect = element('model-id');
  const status = element('model-status');
  const listeners = [];
  let pending;
  let catalog;
  let active;

  function report(message, error = false) {
    status.textContent = message;
    status.dataset.state = error ? 'error' : 'idle';
  }

  function resetDiscovery() {
    pending?.abort();
    pending = undefined;
    findButton.disabled = false;
    catalog = undefined;
    selection.hidden = true;
  }

  function showActive(model) {
    const label = model
      ? (model.device ? model.device.app + ' · ' + model.id : model.id)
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
    notify();
  }

  function updateSetup() {
    const name = providerInput.value;
    element('model-token-field').hidden = name === 'ollama';
    element('model-setup').textContent = name === 'ollama'
      ? 'Start Ollama with OLLAMA_ORIGINS set to ' + location.origin + ' and download a chat model.'
      : name === 'pocketpal'
        ? 'On the phone, load a chat model in PocketPal, enable Local API server, Allow other devices on the network, and Allow web apps. Use the Wi-Fi URL PocketPal shows.'
        : 'Start your server with CORS enabled. For LM Studio, use the Developer tab or run lms server start --cors. Enter the server’s API token if it requires one.';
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

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    resetDiscovery();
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
    report('Looking for models…');
    const timer = setTimeout(() => request.abort(new DOMException('Model discovery timed out.', 'TimeoutError')), 30000);
    try {
      const data = await requestLocalModel(endpoint, endpoint.provider.list, request.signal);
      if (pending !== request) return;
      const models = data && endpoint.provider.models(data);
      if (!Array.isArray(models)) throw new Error('The server returned an unexpected model list. Check the provider setting.');
      const ids = [...new Set(models.filter((id) => typeof id === 'string' && id.trim()))];
      if (!ids.length) {
        report('No local models available. Download or load a chat model, then try again.');
        return;
      }
      modelSelect.replaceChildren(...ids.map((id) => new Option(id, id)));
      if (active && ids.includes(active.id)) modelSelect.value = active.id;
      catalog = endpoint;
      selection.hidden = false;
      report('Select a model and choose Use model.');
    } catch (error) {
      if (pending === request) report(error.message, true);
    } finally {
      clearTimeout(timer);
      if (pending === request) {
        pending = undefined;
        findButton.disabled = false;
      }
    }
  });

  element('activate-model').addEventListener('click', () => {
    if (!catalog || !modelSelect.value) return;
    const device = catalog.provider === modelProviders.pocketpal
      ? { kind: 'android', app: 'PocketPal' }
      : null;
    connect({ endpoint: catalog, id: modelSelect.value, device });
    report('Model selected. Run a prompt from the command interface.');
  });

  element('disconnect-model').addEventListener('click', () => {
    disconnect();
    report('Disconnected.');
    findButton.focus();
  });

  updateSetup();
  return {
    connect,
    disconnect,
    getActive: () => active || null,
    onChange(fn) {
      listeners.push(fn);
      fn(active || null);
    }
  };
}
