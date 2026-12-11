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
    answer: (data) => data.choices?.[0]?.message?.content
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
  if (!response.ok) throw new Error(modelAdapter.mapHttpError(response.status));
  try {
    return await response.json();
  } catch (error) {
    if (signal.aborted) throw signal.reason ?? error;
    throw new Error('The server response was not valid JSON. Check that the server URL and provider match.', { cause: error });
  }
}

function providerName(model) {
  return model.endpoint.provider === modelProviders.ollama ? 'ollama' : 'openai';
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
      body: JSON.stringify({ model: model.id, messages: normalized, stream: true }),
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
  if (!response.ok) throw new Error(modelAdapter.mapHttpError(response.status));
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

  function updateSetup() {
    const ollama = providerInput.value === 'ollama';
    element('model-token-field').hidden = ollama;
    element('model-setup').textContent = ollama
      ? 'Start Ollama with OLLAMA_ORIGINS set to ' + location.origin + ' and download a chat model.'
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
      endpoint = readModelEndpoint(urlInput.value, provider, provider === modelProviders.openai ? tokenInput.value.trim() : '');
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
    active = { endpoint: catalog, id: modelSelect.value };
    element('active-model-name').textContent = active.id;
    element('model-active').hidden = false;
    report('Model selected. Run a prompt from the command interface.');
    onConnectionChange(active);
  });

  element('disconnect-model').addEventListener('click', () => {
    active = undefined;
    tokenInput.value = '';
    element('model-active').hidden = true;
    resetDiscovery();
    report('Disconnected.');
    onConnectionChange(null);
    findButton.focus();
  });

  updateSetup();
}
