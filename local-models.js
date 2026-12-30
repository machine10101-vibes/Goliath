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
    return 'Found ' + result.choices.length + ' models on this device. Select one to start.';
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

/* Providers whose chat API takes tool definitions. The phone engines run small models without them. */
/* Agents: saved profiles (instructions, model, tools, step budget) that run a goal as a multi-step tool loop. */
const goliathAgents = {
  storageKey: globalThis.profileKey?.('goliath.agents') ?? 'goliath.agents',
  activeKey: globalThis.profileKey?.('goliath.agent') ?? 'goliath.agent',
  defaultSteps: 12,
  maxSteps: 30,

  normalize(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || '').trim().slice(0, 60);
    if (!name) return null;
    const steps = Math.round(Number(raw.steps));
    const model = String(raw.model || '');
    return {
      id: String(raw.id || '').slice(0, 80) || 'agent-' + Math.random().toString(36).slice(2, 10),
      name,
      instructions: String(raw.instructions || '').slice(0, 4000),
      /* '' follows the model chosen under the command box; cloud:<provider>:<model id> pins a cloud model. */
      model: /^cloud:[a-z]+:.+/.test(model) ? model.slice(0, 300) : '',
      /* all: GitHub and every MCP server; none: no tools; pick: only the servers listed ('github' for GitHub). */
      tools: ['all', 'none', 'pick'].includes(raw.tools) ? raw.tools : 'all',
      servers: Array.isArray(raw.servers) ? raw.servers.map(String).slice(0, 12) : [],
      steps: Number.isFinite(steps) ? Math.min(goliathAgents.maxSteps, Math.max(1, steps)) : goliathAgents.defaultSteps,
      autoRun: Boolean(raw.autoRun)
    };
  },

  list() {
    try {
      const raw = JSON.parse(localStorage.getItem(goliathAgents.storageKey) || '[]');
      if (!Array.isArray(raw)) return [];
      return raw.map((item) => goliathAgents.normalize(item)).filter(Boolean).slice(0, 24);
    } catch {
      return [];
    }
  },

  save(agents) {
    const clean = agents.map((item) => goliathAgents.normalize(item)).filter(Boolean).slice(0, 24);
    localStorage.setItem(goliathAgents.storageKey, JSON.stringify(clean));
    return clean;
  },

  get(id) {
    return id ? goliathAgents.list().find((agent) => agent.id === id) || null : null;
  },

  /* The agent the command box runs, or null for plain chat. */
  active(id) {
    try {
      if (id !== undefined) {
        if (id) localStorage.setItem(goliathAgents.activeKey, id);
        else localStorage.removeItem(goliathAgents.activeKey);
      }
      return goliathAgents.get(localStorage.getItem(goliathAgents.activeKey));
    } catch {
      return null;
    }
  },

  allowsGitHub(agent) {
    return !agent || goliathAgents.usesTool(agent, { github: true });
  },

  usesTool(agent, tool) {
    if (tool.builtin) return true;
    if (agent.tools === 'none') return false;
    if (agent.tools === 'pick') return tool.github ? agent.servers.includes('github') : Boolean(tool.server && agent.servers.includes(tool.server.id));
    return true;
  },

  /* The harness instructions go first, the agent's own after, then any project instructions. */
  prompt(agent, canUseTools) {
    const lines = [
      'You are ' + agent.name + ', an autonomous agent running inside the Goliath command center.',
      'Treat the user\'s message as a goal to complete, not just a question to answer.',
      canUseTools
        ? 'Work in steps. Start by calling update_plan with a short list of steps. Then act with your tools, check each result, and call update_plan again as steps finish. Do not ask the user for permission between steps; keep going until the goal is done or you are truly blocked.'
        : 'You cannot call tools in this run, so think the goal through step by step and give the most complete result you can in one reply.',
      'You have at most ' + agent.steps + ' steps. Each round of tool calls uses one.',
      'Finish with a short report: what you did, the result, and anything left open.'
    ];
    if (agent.instructions.trim()) lines.push('', 'Your instructions:', agent.instructions.trim());
    return lines.join('\n');
  },

  withPrompt(agent, messages, canUseTools) {
    const head = goliathAgents.prompt(agent, canUseTools);
    const list = messages.slice();
    if (list[0]?.role === 'system') list[0] = { role: 'system', content: (head + '\n\n' + list[0].content).slice(0, 8000) };
    else list.unshift({ role: 'system', content: head });
    return list;
  },

  /* A pinned cloud model, built from the saved key; null when the agent follows the chosen model. */
  model(agent) {
    if (!agent?.model) return null;
    const [, provider, ...rest] = agent.model.split(':');
    const id = rest.join(':');
    const store = readCloudStore();
    if (!cloudProviders[provider] || !store.keys[provider] || !id) return null;
    return cloudChoice(cloudProviders[provider], store.keys[provider], id);
  },

  /* The built-in planning tool. It runs in the page, so it never needs approval. */
  planTool(plan) {
    return {
      name: 'update_plan',
      label: 'Plan',
      builtin: true,
      description: 'Show the user your plan for the goal as a checklist. Send the whole list each time, with each step marked pending, running or done.',
      schema: {
        type: 'object',
        properties: {
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                status: { type: 'string', enum: ['pending', 'running', 'done'] }
              },
              required: ['title', 'status']
            }
          }
        },
        required: ['steps']
      },
      run(args) {
        const steps = Array.isArray(args?.steps) ? args.steps : [];
        plan.length = 0;
        for (const step of steps.slice(0, 20)) {
          const title = String(step?.title || '').trim().slice(0, 160);
          if (!title) continue;
          plan.push({ title, status: ['pending', 'running', 'done'].includes(step.status) ? step.status : 'pending' });
        }
        if (!plan.length) return { text: 'The plan needs at least one step with a title.', isError: true };
        const done = plan.filter((step) => step.status === 'done').length;
        return { text: 'Plan shown to the user: ' + done + ' of ' + plan.length + ' steps done.', isError: false };
      }
    };
  },

  planText(plan) {
    if (!plan.length) return '';
    const mark = { done: '✓', running: '▸', pending: '○' };
    return '**Plan**\n\n' + plan.map((step) => '- ' + mark[step.status] + ' ' + step.title).join('\n') + '\n\n';
  }
};

const toolProviders = new Set(['anthropic', 'cloud', 'ollama', 'openai']);
/* Reading, committing, opening a pull request, merging and checking the deploy takes several rounds. */
const maxToolRounds = 16;

/* Adds a note to the system turn, or starts one. */
/* Characters of repository text a model without tools is given: the phone engine runs with an 8K-token context. */
function repoBudget(name) {
  if (name === 'goliath') return 10000;
  if (name === 'pocketpal') return 16000;
  return 48000;
}

function withSystemNote(messages, note) {
  if (!note) return messages.slice();
  const out = messages.slice();
  if (out[0]?.role === 'system') out[0] = { role: 'system', content: out[0].content + '\n\n' + note };
  else out.unshift({ role: 'system', content: note });
  return out;
}

function toolDefinitions(name, tools) {
  if (name === 'anthropic') {
    return tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.schema, eager_input_streaming: true }));
  }
  return tools.map((tool) => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.schema } }));
}

/* Some compatible servers return a single JSON message even when streaming was requested. */
function completeReply(name, data, collector) {
  if (data?.error) throw new Error(data.error.message || String(data.error));
  if (name === 'ollama') return modelAdapter.consumeOllama('', JSON.stringify(data) + '\n', collector);
  if (name !== 'anthropic') {
    const choice = data?.choices?.[0];
    if (!choice?.message) throw new Error('The server did not return a chat message.');
    const frame = { choices: [{ delta: choice.message, finish_reason: choice.finish_reason || 'stop' }], usage: data.usage };
    return modelAdapter.consumeOpenAI('', 'data: ' + JSON.stringify(frame) + '\n', collector);
  }
  const blocks = Array.isArray(data.content) ? data.content : [];
  if (data.stop_reason === 'refusal') throw new Error('Claude declined this request.');
  if (!collector && blocks.some((block) => block.type === 'tool_use')) throw new Error('Tools are unavailable for this request.');
  if (collector) {
    collector.blocks = blocks.map((block) => block.type === 'tool_use'
      ? { ...block, partial: JSON.stringify(block.input ?? {}) } : block);
  }
  return {
    done: true, stop: data.stop_reason,
    deltas: blocks.filter((block) => block.type === 'text').map((block) => block.text),
    reasoning: blocks.filter((block) => block.type === 'thinking').map((block) => block.thinking),
    usage: data.usage && { promptTokens: Number(data.usage.input_tokens) || 0, completionTokens: Number(data.usage.output_tokens) || 0 }
  };
}

/* One request and its stream. Returns the visible answer and any tool calls the model made. */
async function streamReply(model, name, messages, tools, lastRound, signal, onVisible, info) {
  const headers = { Accept: 'application/json, text/event-stream, application/x-ndjson' };
  let body = chatRequestBody(model, messages);
  if (name === 'anthropic') {
    Object.assign(headers, anthropicHeaders(model.endpoint.token));
    body = anthropicRequestBody(model, messages);
    if (body.fallbacks) headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
  } else if (model.endpoint.token) {
    headers.Authorization = 'Bearer ' + model.endpoint.token;
  }
  if (tools.length) {
    if (name === 'ollama') {
      if (!lastRound) body.tools = toolDefinitions(name, tools);
    } else {
      body.tools = toolDefinitions(name, tools);
      /* Once the tool rounds are used up, the model must answer in words. */
      if (lastRound) body.tool_choice = name === 'anthropic' ? { type: 'none' } : 'none';
    }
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
  if (!response.ok) {
    /* A local model without tool support rejects the request; the caller retries without tools. */
    if (body.tools && !model.endpoint.cloud && response.status >= 400 && response.status < 500) {
      const detail = await response.clone().text().catch(() => '');
      if (/tool/i.test(detail)) {
        const error = new Error('This model does not support tools.');
        error.toolsRejected = true;
        throw error;
      }
    }
    throw new Error(await readModelHttpError(response, model.endpoint));
  }
  const calls = { blocks: [], list: [], stop: '' };
  const consume = name === 'ollama' ? modelAdapter.consumeOllama
    : name === 'anthropic' ? modelAdapter.consumeAnthropic
      : modelAdapter.consumeOpenAI;
  const collector = tools.length ? calls : undefined;
  let text = '';
  let reasoning = false;
  let finished = false;
  let stop = '';
  let usage;
  function accept(parsed) {
    if (parsed.error) throw new Error(parsed.error);
    if (parsed.reasoning.length || parsed.usage || parsed.deltas.length) info?.onProgress?.();
    if (parsed.usage) {
      usage = {
        promptTokens: parsed.usage.promptTokens || usage?.promptTokens || 0,
        completionTokens: parsed.usage.completionTokens + (info?.priorTokens || 0)
      };
    }
    if (parsed.stop) stop = parsed.stop;
    if (parsed.done) finished = true;
    if (parsed.reasoning.some((value) => value?.trim())) reasoning = true;
    if (parsed.deltas.length) {
      text += parsed.deltas.join('');
      const visible = modelAdapter.visibleAnswer(text);
      if (visible.trim()) onVisible(visible);
    }
  }
  if (!response.body) {
    accept(completeReply(name, await response.json(), collector));
  } else {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let format = name === 'ollama' ? 'lines' : '';
    let timer;
    let tail;
    try {
      while (true) {
        // Allow one short grace period for a final usage event, even if the server sends heartbeats.
        if (finished && !tail) tail = new Promise((resolve) => {
          timer = setTimeout(() => resolve({ done: true }), 1500);
        });
        const { value, done } = tail ? await Promise.race([reader.read(), tail]) : await reader.read();
        if (signal.aborted) throw signal.reason || new DOMException('Stopped.', 'AbortError');
        const piece = decoder.decode(value, { stream: !done });
        if (!format && (buffer + piece).trimStart()) format = (buffer + piece).trimStart()[0] === '{' ? 'json' : 'lines';
        if (format === 'json') {
          buffer += piece;
          if (!done) continue;
          let data;
          try { data = JSON.parse(buffer); } catch { throw new Error('The model returned an incomplete JSON reply. Try again.'); }
          accept(completeReply(name, data, collector));
        } else {
          const parsed = consume(buffer, piece + (done ? '\n' : ''), collector);
          buffer = parsed.rest;
          accept(parsed);
        }
        if (done || (finished && (name === 'ollama' || name === 'anthropic' || !info || usage))) break;
      }
    } finally {
      if (timer) clearTimeout(timer);
      reader.cancel().catch(() => {});
    }
  }
  if (!finished) throw new Error('The connection ended before the reply finished. Check your connection and retry.');
  if (info && usage) {
    info.usage = usage;
    info.priorTokens = usage.completionTokens;
  }
  const answer = modelAdapter.visibleAnswer(text).trim();
  const found = !collector ? [] : name === 'anthropic' ? modelAdapter.anthropicCalls(calls)
    : name === 'ollama' ? calls.list : modelAdapter.openaiCalls(calls);
  // Never act on an unfinished call, even when its arguments happen to be valid JSON.
  if (stop === 'length' || stop === 'max_tokens' || stop === 'model_context_window_exceeded') {
    if (found.length) throw new Error('The reply ran out of room before its tool call was complete. Ask again with a shorter request.');
    if (answer) throw new Error('The model reached its output limit. Retry with a shorter request.');
  }
  if (stop === 'content_filter') throw new Error('The provider stopped this reply with a content filter.');
  if (found.length && !lastRound) return { answer, calls: found, raw: calls, text };
  if (!answer && reasoning) throw new Error('The model did not answer. Try a shorter request or a different model.');
  return { answer, calls: [] };
}

/* Adds the model's tool turn and the tool results to the conversation, in that provider's format. */
function appendToolTurn(name, convo, turn, results) {
  if (name === 'anthropic') {
    convo.push(modelAdapter.anthropicTurn(turn.raw));
    convo.push({
      role: 'user',
      content: results.map(({ call, result }) => ({ type: 'tool_result', tool_use_id: call.id, content: result.text, is_error: result.isError }))
    });
    return;
  }
  if (name === 'ollama') {
    convo.push({
      role: 'assistant',
      content: turn.text || '',
      tool_calls: results.map(({ call }) => ({ function: { name: call.name, arguments: call.args } }))
    });
    for (const { call, result } of results) convo.push({ role: 'tool', tool_name: call.name, content: result.text });
    return;
  }
  convo.push({
    role: 'assistant',
    content: turn.text || null,
    tool_calls: results.map(({ call }) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.partial || JSON.stringify(call.args) } }))
  });
  for (const { call, result } of results) convo.push({ role: 'tool', tool_call_id: call.id, content: result.text });
}

async function generateLocalReply(model, messages, signal, onDelta, info) {
  const name = providerName(model);
  const agent = info?.agent ? goliathAgents.normalize(info.agent) : null;
  const plan = [];
  const github = goliathAgents.allowsGitHub(agent) && typeof goliathGitHub !== 'undefined' && goliathGitHub.connected() ? goliathGitHub : null;
  let tools = [];
  if (toolProviders.has(name) && agent?.tools !== 'none') {
    if (github) tools = github.tools().filter((tool) => !agent || goliathAgents.usesTool(agent, tool));
    if (typeof goliathMcp !== 'undefined' && goliathMcp.servers().length) {
      try {
        const found = await goliathMcp.tools(signal, agent?.tools === 'pick' ? agent.servers : null);
        tools = tools.concat(agent ? found.tools.filter((tool) => goliathAgents.usesTool(agent, tool)) : found.tools);
        if (found.failed.length && info) info.toolNote = 'Could not reach ' + found.failed.join(', ') + '.';
      } catch (error) {
        if (signal.aborted) throw signal.reason ?? error;
      }
    }
  }
  if (agent && toolProviders.has(name)) tools.unshift(goliathAgents.planTool(plan));
  const maxRounds = agent ? agent.steps : maxToolRounds;
  const prompt = (canUseTools) => modelAdapter.normalizeMessages(agent ? goliathAgents.withPrompt(agent, messages, canUseTools) : messages);
  /* A model with the GitHub tools is told how to use them; one without them gets the edit block and the files it needs. */
  const editNote = async () => {
    let files = null;
    try {
      files = await github.editContext(messages, repoBudget(name), signal);
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? error;
    }
    return github.note(false, files);
  };
  let convo = withSystemNote(prompt(tools.length > 0), !github ? '' : tools.some((tool) => tool.github) ? github.note(true) : await editNote());
  /* Tool activity stays in the reply above the answer, so the thread shows what ran. An agent's plan sits on top. */
  let shown = '';
  const view = (extra = '') => goliathAgents.planText(plan) + shown + extra;
  for (let round = 0; ; round += 1) {
    if (agent && info) {
      /* The round after the budget is spent only writes the final report, so it counts as the last step. */
      info.steps = Math.min(round + 1, maxRounds);
      info.onStep?.({ step: info.steps, max: maxRounds, final: round >= maxRounds, plan: plan.slice() });
    }
    let turn;
    try {
      turn = await streamReply(model, name, convo, tools, round >= maxRounds, signal, (visible) => onDelta?.(view(visible)), info);
    } catch (error) {
      if (error?.toolsRejected && round === 0) {
        tools = [];
        convo = withSystemNote(prompt(false), github ? await editNote() : '');
        if (info) info.toolNote = 'This model does not support tools, so ' + (agent ? 'the agent ran without them.' : 'tools were left out.');
        round -= 1;
        continue;
      }
      throw error;
    }
    if (!turn.calls.length) {
      const reply = view(turn.answer).trim();
      if (reply) return reply;
      throw new Error('The model returned no text. Choose a chat model and try again.');
    }
    if (turn.answer) shown += turn.answer + '\n\n';
    const results = [];
    for (const call of turn.calls) {
      const entry = tools.find((tool) => tool.name === call.name);
      const label = entry ? entry.label : call.name || 'unknown tool';
      let result;
      let declined = false;
      if (!entry) result = { text: 'There is no tool named ' + call.name + '.', isError: true };
      else if (call.invalid) result = { text: 'The tool input was not valid JSON, so the tool did not run: ' + call.invalid.slice(0, 2000), isError: true };
      else if (entry.builtin) {
        result = entry.run(call.args);
        info?.onPlan?.(plan.slice());
        onDelta?.(view());
        results.push({ call, result });
        continue;
      }
      else if (entry.github) {
        info?.onTool?.(label);
        /* GitHub reads run at once. A change is checked first, then shown with its diff for Allow or Deny. */
        if (entry.write && github.ask()) onDelta?.(view('> Preparing **' + label + '**…'));
        result = await github.run(entry, call.args, signal, {
          approve: info?.approve ? (request) => {
            onDelta?.(view('> Waiting for you to allow **' + label + '**…'));
            return info.approve(request);
          } : null,
          progress: (text) => onDelta?.(view('> ' + text))
        });
        declined = Boolean(result.declined);
      }
      else {
        info?.onTool?.(label);
        /* Each call waits for the user's yes unless Settings, or this agent, allows tools to run without asking. */
        const auto = goliathMcp.autoApprove() || Boolean(agent?.autoRun);
        if (!auto) onDelta?.(view('> Waiting for you to allow **' + label + '**…'));
        const allowed = auto || (info?.approve ? await info.approve({ label, args: call.args, tool: entry.name }) : false);
        if (signal.aborted) throw signal.reason ?? new DOMException('Stopped', 'AbortError');
        if (allowed) {
          onDelta?.(view('> Running **' + label + '**…'));
          result = await goliathMcp.call(entry, call.args, signal);
        }
        else {
          declined = true;
          result = { text: 'The user declined this tool call. Do not try it again; answer without it or ask the user what to do.', isError: true };
        }
      }
      shown += '> ' + (declined ? 'Declined' : result.isError ? 'Tried' : 'Used') + ' **' + label + '**'
        + (result.isError && !declined ? ': ' + result.text.split('\n')[0].slice(0, 160) : result.note && !declined ? ' · ' + result.note : '') + '\n\n';
      onDelta?.(view());
      results.push({ call, result });
    }
    appendToolTurn(name, convo, turn, results);
  }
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
  const catalogListeners = [];
  const catalogChanged = () => catalogListeners.forEach((fn) => fn());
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
    catalogChanged();
    showScanLog([]);
    showSteps(false);
  }

  function fillChoices(choices) {
    catalog = choices;
    catalogChanged();
    markToolSupport(choices);
  }

  /* Ollama reports each model's capabilities; label the ones that can call tools in the picker. */
  const toolSupport = new Map();
  async function markToolSupport(choices) {
    await Promise.all(choices.map(async (choice, index) => {
      if (choice.endpoint.provider !== modelProviders.ollama) return;
      const key = choice.endpoint.base + '\n' + choice.id;
      if (!toolSupport.has(key)) {
        const request = new AbortController();
        const timer = setTimeout(() => request.abort(), 4000);
        try {
          const data = await requestLocalModel(choice.endpoint, '/api/show', request.signal, { model: choice.id });
          if (Array.isArray(data?.capabilities)) toolSupport.set(key, data.capabilities.includes('tools'));
        } catch {
          /* Older Ollama, or the server went away: leave the label as it is. */
        } finally {
          clearTimeout(timer);
        }
      }
      if (!toolSupport.has(key) || catalog[index] !== choice) return;
      choice.toolSupport = toolSupport.get(key);
    }));
    if (choices === catalog && choices.some((choice) => choice.toolSupport != null)) catalogChanged();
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
      ? (model.source ? model.source + ' · ' : '') + modelLabel(model.id)
      : '';
    element('active-model-name').textContent = label;
    element('model-active').hidden = !model;
  }

  function notify() {
    onConnectionChange(active || null);
    for (const fn of listeners) fn(active || null);
  }

  function connect(model) {
    // A slow background scan must never replace an explicit model choice.
    if (pending) {
      pending.abort();
      pending = undefined;
      findButton.disabled = false;
      if (deviceFindButton) deviceFindButton.disabled = false;
    }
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

  async function connectIfReady(signal) {
    if (active) return active;
    if (pending) return null;
    const request = new AbortController();
    const cancel = () => {
      request.abort();
      if (pending === request) pending = undefined;
    };
    signal?.addEventListener('abort', cancel, { once: true });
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
        report('Choose a model in Select model.');
      }
      return null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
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
      report(ids.length === 1 ? 'Found ' + ids[0] + '.' : 'Choose a model in Select model.');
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

  element('disconnect-model').addEventListener('click', () => {
    disconnect();
    findButton.focus();
  });

  updateSetup();
  return {
    connect,
    disconnect,
    choices: () => catalog.slice(),
    onCatalog: (fn) => catalogListeners.push(fn),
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
    preferred: ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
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
        /^(?:ft:|gpt-|o\d|chatgpt-)/.test(id) &&
        !/(?:audio|realtime|tts|transcribe|image|embedding|instruct|moderation|codex|deep-research)/.test(id))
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
        .filter((id) => /^(?:gemini-|gemma-)/.test(id) && !/(?:embedding|tts|image|audio|live)/.test(id))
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

const cloudStorageKey = globalThis.profileKey?.('goliath.cloud') ?? 'goliath.cloud';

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
  const url = new URL(provider.base + provider.list);
  const seen = new Set();
  const ids = [];
  while (true) {
    let response;
    try {
      response = await fetch(url.href, {
        method: 'GET', headers, signal, mode: 'cors', credentials: 'omit',
        redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store'
      });
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      throw new Error(unreachableMessage(endpoint), { cause: error });
    }
    if (!response.ok) throw new Error(await readModelHttpError(response, endpoint));
    const data = await response.json();
    const page = data && provider.models(data);
    if (!Array.isArray(page)) throw new Error(provider.label + ' returned an unexpected model list.');
    ids.push(...page);
    if (!data.has_more && !data.nextPageToken) break;
    const cursor = data.nextPageToken || data.last_id;
    if (typeof cursor !== 'string' || !cursor || seen.has(cursor)) {
      throw new Error(provider.label + ' returned an incomplete model list.');
    }
    seen.add(cursor);
    // Only pass back a cursor. Never forward a key to a URL from a response.
    url.searchParams.set(data.nextPageToken ? 'pageToken' : provider.format === 'anthropic' ? 'after_id' : 'after', cursor);
  }
  return sortCloudModels(provider, ids);
}

function readCloudStore() {
  try {
    const raw = JSON.parse(localStorage.getItem(cloudStorageKey) || '{}');
    if (typeof accountSession !== 'undefined' && accountSession) {
      const claude = connectionVault.current.claude;
      raw.keys ||= {};
      delete raw.keys.anthropic;
      if (claude) {
        raw.keys.anthropic = claude.token;
        raw.models ||= {};
        raw.models.anthropic ||= claude.models;
        const preferred = JSON.parse(localStorage.getItem(profileKey('goliath.preferred')));
        if (!raw.active && preferred?.provider === 'anthropic') raw.active = preferred;
      }
    }
    const store = { keys: {}, models: {}, active: null };
    if (!raw || typeof raw !== 'object') return store;
    for (const name of Object.keys(cloudProviders)) {
      if (typeof raw.keys?.[name] === 'string' && raw.keys[name]) {
        store.keys[name] = raw.keys[name];
        store.models[name] = Array.isArray(raw.models?.[name]) ? raw.models[name].filter((id) => typeof id === 'string') : [];
      }
    }
    if (raw.active && Array.isArray(store.models[raw.active.provider]) && store.models[raw.active.provider].includes(raw.active.id)) {
      store.active = { provider: raw.active.provider, id: raw.active.id };
    }
    return store;
  } catch {
    return { keys: {}, models: {}, active: null };
  }
}

function writeCloudStore(store) {
  try {
    if (typeof accountSession !== 'undefined' && accountSession) {
      const { anthropic, ...keys } = store.keys;
      if (!connectionVault.unlocked && (anthropic || JSON.parse(localStorage.getItem(cloudStorageKey))?.keys?.anthropic)) return false;
      if (anthropic !== connectionVault.current.claude?.token) {
        connectionVault.change('claude', anthropic ? { token: anthropic, models: store.models.anthropic } : null);
      }
      localStorage.setItem(cloudStorageKey, JSON.stringify({ ...store, keys }));
    } else localStorage.setItem(cloudStorageKey, JSON.stringify(store));
    return true;
  } catch {
    return false;
  }
}

function setupCloudModels(models) {
  const element = (id) => document.getElementById(id);
  const form = element('cloud-form');
  if (!form) return null;
  const providerInput = element('cloud-provider');
  const keyInput = element('cloud-key');
  const list = element('cloud-list');
  const status = element('cloud-status');
  const submit = form.querySelector('[type=submit]');
  const listeners = [];
  let store = readCloudStore();
  let pending = null;
  let syncing = false;
  const background = new Map();
  const refreshAfter = new Map();
  const refreshInterval = 15 * 60 * 1000;
  const stale = new Set();

  function cancelBackground(name) {
    background.get(name)?.abort();
    background.delete(name);
    refreshAfter.delete(name);
    stale.delete(name);
  }

  async function syncProvider(name) {
    const key = store.keys[name];
    if (!key || pending?.name === name || background.has(name) || Date.now() < refreshAfter.get(name)) return;
    const controller = new AbortController();
    background.set(name, controller);
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const ids = await listCloudModels(cloudProviders[name], key, controller.signal);
      if (background.get(name) !== controller || store.keys[name] !== key) return;
      if (!ids.length) throw new Error('Empty catalog');
      stale.delete(name);
      refreshAfter.set(name, Date.now() + refreshInterval);
      if (JSON.stringify(ids) === JSON.stringify(store.models[name])) return;
      // Updating the catalog must never switch models or interrupt a running request.
      if (save({ ...store, models: { ...store.models, [name]: ids } })) render();
      else stale.add(name);
    } catch {
      if (background.get(name) !== controller) return;
      stale.add(name);
      refreshAfter.set(name, Date.now() + 60000);
    } finally {
      clearTimeout(timer);
      if (background.get(name) === controller) background.delete(name);
      showSyncStatus();
    }
  }

  function showSyncStatus() {
    const note = element('catalog-sync');
    note.textContent = background.size ? 'Checking for new models…' : stale.size
      ? 'Could not refresh ' + [...stale].map((name) => cloudProviders[name].label).join(', ') + '. Showing saved models. Retry in Cloud models.' : '';
  }

  function sync() {
    if (document.hidden || !navigator.onLine) return;
    for (const name of Object.keys(store.keys)) syncProvider(name);
    showSyncStatus();
  }

  function report(message, error = false) {
    status.textContent = message;
    status.dataset.state = error ? 'error' : 'idle';
  }

  function choices() {
    return Object.entries(cloudProviders).flatMap(([name, provider]) =>
      (store.models[name] || []).map((id) => ({
        id, source: provider.label, cloud: true, base: provider.base, choose: () => use(name, id)
      })));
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
      const chips = document.createElement('div');
      chips.className = 'chips';
      chips.append(toolChip(true, 'Every chat model from ' + provider.label + ' can call tools.'));
      copy.append(title, detail, chips);
      const actions = document.createElement('div');
      actions.className = 'model-actions';
      const refresh = document.createElement('button');
      refresh.type = 'button';
      refresh.textContent = 'Refresh';
      refresh.addEventListener('click', () => addKey(name, store.keys[name], true));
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
    for (const fn of listeners) fn();
  }

  function setBusy(request) {
    pending = request;
    submit.disabled = providerInput.disabled = keyInput.disabled = Boolean(request);
    for (const button of list.querySelectorAll('button:not([data-role=remove])')) button.disabled = Boolean(request);
  }

  function save(next) {
    if (!writeCloudStore(next)) {
      report(typeof accountSession !== 'undefined' && accountSession && !connectionVault.unlocked
        ? 'Connections locked. Check Account and sign in again.'
        : 'Could not update browser storage. Check available space and site permissions, then retry.', true);
      return false;
    }
    store = next;
    return true;
  }

  async function addKey(name, key, refresh = false) {
    const provider = cloudProviders[name];
    if (!provider || !key || pending) return;
    cancelBackground(name);
    const request = { name, controller: new AbortController() };
    setBusy(request);
    const timer = setTimeout(() => request.controller.abort(new DOMException('Timed out.', 'TimeoutError')), 20000);
    report('Checking the key with ' + provider.label + '…');
    try {
      const ids = await listCloudModels(provider, key, request.controller.signal);
      if (pending !== request) return;
      if (!ids.length) throw new Error(provider.label + ' accepted the key but offered no chat models.');
      const active = models.getActive();
      const replace = active?.endpoint.cloud && active.endpoint.provider.key === name;
      if (!save({
        keys: { ...store.keys, [name]: key },
        models: { ...store.models, [name]: ids },
        active: replace && !ids.includes(active.id) ? null : store.active
      })) return;
      if (!refresh) keyInput.value = '';
      if (!active && typeof profileKey === 'function') {
        const preferred = JSON.parse(localStorage.getItem(profileKey('goliath.preferred')));
        if (preferred?.provider === name && ids.includes(preferred.id)) use(name, preferred.id);
      }
      refreshAfter.set(name, Date.now() + refreshInterval);
      if (replace) {
        if (ids.includes(active.id)) use(name, active.id);
        else models.disconnect();
      }
      render();
      report(provider.label + ' connected with ' + ids.length + (ids.length === 1 ? ' model.' : ' models.')
        + (replace && !ids.includes(active.id) ? ' The previous model is unavailable. Select another model.' : ''));
      window.goliathDisplay?.push('Connected ' + provider.label, 'complete');
    } catch (error) {
      if (pending === request) report(error?.name === 'TimeoutError' ? provider.label + ' did not answer in time. Retry.' : error.message, true);
    } finally {
      clearTimeout(timer);
      if (pending === request) setBusy(null);
    }
  }

  function removeKey(name) {
    cancelBackground(name);
    showSyncStatus();
    if (pending?.name === name) {
      pending.controller.abort();
      setBusy(null);
    }
    const active = models.getActive();
    const next = { keys: { ...store.keys }, models: { ...store.models }, active: store.active };
    delete next.keys[name];
    delete next.models[name];
    if (next.active?.provider === name) next.active = null;
    if (!save(next)) return;
    if (active?.endpoint.cloud && active.endpoint.provider.key === name) models.disconnect();
    render();
    report(cloudProviders[name].label + ' key removed.');
  }

  function use(name, id) {
    if (store.keys[name] && store.models[name]?.includes(id)) models.connect(cloudChoice(cloudProviders[name], store.keys[name], id));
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
  window.addEventListener('goliath-vault', () => {
    store = readCloudStore();
    if (store.active && !models.getActive()) use(store.active.provider, store.active.id);
    render();
    sync();
  });
  // Follow credential changes in other tabs without adopting another tab's model choice.
  window.addEventListener('storage', (event) => {
    if (event.key !== cloudStorageKey && event.key !== null) return;
    const next = readCloudStore();
    for (const name of Object.keys(store.keys)) {
      if (next.keys[name] !== store.keys[name]) cancelBackground(name);
    }
    showSyncStatus();
    if (pending && next.keys[pending.name] !== store.keys[pending.name]) {
      pending.controller.abort();
      setBusy(null);
    }
    store = next;
    const active = models.getActive();
    syncing = true;
    try {
      if (active?.endpoint.cloud) {
        const name = active.endpoint.provider.key;
        if (!store.models[name]?.includes(active.id)) models.disconnect();
        else if (active.endpoint.token !== store.keys[name]) use(name, active.id);
      }
      render();
    } finally {
      syncing = false;
    }
  });
  if (store.active && !models.getActive()) use(store.active.provider, store.active.id);
  models.onChange((model) => {
    const next = model?.endpoint.cloud ? { provider: model.endpoint.provider.key, id: model.id } : null;
    if (!syncing && JSON.stringify(next) !== JSON.stringify(store.active)) {
      if (save({ ...store, active: next }) && typeof profileKey === 'function') {
        // A new selection supersedes a preference waiting for a provider key.
        try { localStorage.removeItem(profileKey('goliath.preferred')); } catch { /* Active model takes priority. */ }
      }
    }
  });
  render();
  window.addEventListener('online', sync);
  document.addEventListener('visibilitychange', sync);
  setInterval(sync, refreshInterval);
  sync();
  return { choices, sync, onCatalog: (fn) => listeners.push(fn) };
}

/* A badge that says whether a model can call tools (GitHub, MCP servers, agent steps). */
function toolChip(supported, title) {
  const tag = document.createElement('span');
  tag.className = 'chip tool-chip';
  tag.dataset.tools = supported ? 'yes' : 'no';
  tag.textContent = supported ? 'Tools' : 'No tools';
  tag.title = title || (supported
    ? 'Can call tools: GitHub, MCP servers and agent steps.'
    : 'Cannot call tools. Chat still works, and GitHub edits use the edit block instead.');
  return tag;
}

/* Desktop models: pulled through Ollama on a PC or Mac. Sizes are the q4 downloads listed on ollama.com/library (Dec 2026).
   tools: Ollama tags the model "tools" there, so it accepts tool calls (GitHub, MCP servers, agents). Granite 4.2 and Phi-4 carry no such tag.
   hf: a Hugging Face GGUF that Ollama cannot pull by name (its repo also holds split files, which Ollama refuses).
   The Windows app downloads that one file and creates the model in Ollama from it; a browser gets the file link and the commands. */
const desktopTiers = [
  { key: 'laptop', label: 'Laptop', max: 8, hint: 'Up to 8 GB of GPU memory, or a 16 GB Mac' },
  { key: 'gaming', label: 'Gaming PC', max: 24, hint: '12 to 24 GB of VRAM, or a 32 GB Mac' },
  { key: 'workstation', label: 'Workstation', max: 48, hint: '32 to 48 GB of VRAM, or a 64 GB Mac' },
  { key: 'heavy', label: 'Heavy', max: 96, hint: '64 to 96 GB of VRAM, or a 128 GB Mac' }
];

const DESKTOP_MODELS = [
  { tag: 'qwen3.5:2b-q4_K_M', name: 'Qwen 3.5 2B', gb: 1.9, kinds: ['chat'], tools: true },
  { tag: 'deepseek-r1:1.5b', name: 'DeepSeek R1 1.5B', gb: 1.1, kinds: ['reasoning'], tools: true },
  { tag: 'granite4.2:3b', name: 'Granite 4.2 3B', gb: 2.2, kinds: ['chat'], tools: false },
  { tag: 'qwen3.5:4b-q4_K_M', name: 'Qwen 3.5 4B', gb: 3.3, kinds: ['chat', 'vision'], tools: true },
  { tag: 'gemma4:e2b-it-qat', name: 'Gemma 4 E2B', gb: 4.3, kinds: ['chat', 'vision'], tools: true },
  { tag: 'lfm2.5:8b', name: 'LFM2.5 8B-A1B', gb: 5.2, kinds: ['chat', 'fast'], tools: true },
  { tag: 'deepseek-r1:8b', name: 'DeepSeek R1 8B', gb: 5.2, kinds: ['reasoning'], tools: true },
  { tag: 'granite4.2:8b', name: 'Granite 4.2 8B', gb: 5.3, kinds: ['chat'], tools: false },
  { tag: 'gemma4:e4b-it-qat', name: 'Gemma 4 E4B', gb: 6.1, kinds: ['chat', 'vision'], tools: true },
  { tag: 'qwen3.5:9b-q4_K_M', name: 'Qwen 3.5 9B', gb: 6.6, kinds: ['chat', 'vision'], tools: true },
  { tag: 'mimo-v2.6:9b-q4_K_M', name: 'MiMo V2.6 9B', gb: 6.6, kinds: ['code'], tools: true },
  { tag: 'ornith-1.5:9b', name: 'Ornith 1.5 9B', gb: 6.6, kinds: ['chat'], tools: true },
  { tag: 'gemma4:12b-it-qat', name: 'Gemma 4 12B', gb: 7.2, kinds: ['chat', 'vision'], tools: true },
  { tag: 'nemotron-3.5-bolt:e4b-q4_K_M', name: 'Nemotron 3.5 Bolt E4B', gb: 7.9, kinds: ['chat', 'vision'], tools: true },
  { tag: 'deepseek-r1:14b', name: 'DeepSeek R1 14B', gb: 9.0, kinds: ['reasoning'], tools: true },
  { tag: 'phi4:14b', name: 'Phi-4 14B', gb: 9.1, kinds: ['chat', 'reasoning'], tools: false },
  { tag: 'gpt-oss:20b', name: 'gpt-oss 20B', gb: 14, kinds: ['reasoning'], tools: true },
  { tag: 'lfm2.5:24b', name: 'LFM2.5 24B-A2B', gb: 15, kinds: ['chat', 'fast'], tools: true },
  { tag: 'gemma4:26b-a4b-it-qat', name: 'Gemma 4 26B-A4B', gb: 16, kinds: ['chat', 'vision', 'fast'], tools: true },
  { tag: 'qwen3.8:27b-q4_K_M', name: 'Qwen 3.8 27B', gb: 18, kinds: ['chat', 'code'], tools: true },
  { tag: 'granite4.2:30b', name: 'Granite 4.2 30B', gb: 18, kinds: ['chat'], tools: false },
  { tag: 'qwen3.6:27b', name: 'Qwen 3.6 27B', gb: 19, kinds: ['chat', 'vision'], tools: true },
  { tag: 'gemma4:31b-it-qat', name: 'Gemma 4 31B', gb: 19, kinds: ['chat', 'vision'], tools: true },
  { tag: 'inkling-2-mini:26b-a5b-iq4_NL', name: 'Inkling 2 Mini 26B-A5B', gb: 19, kinds: ['chat', 'vision', 'fast'], tools: true },
  { tag: 'glm-4.7-flash:q4_K_M', name: 'GLM-4.7 Flash', gb: 19, kinds: ['code'], tools: true },
  { tag: 'deepseek-r1:32b', name: 'DeepSeek R1 32B', gb: 20, kinds: ['reasoning'], tools: true },
  { tag: 'qwen3.5:35b-a3b-q4_K_M', name: 'Qwen 3.5 35B-A3B', gb: 22, kinds: ['chat', 'vision', 'fast'], tools: true },
  { tag: 'qwen3.6:35b', name: 'Qwen 3.6 35B-A3B', gb: 23, kinds: ['chat', 'vision', 'fast'], tools: true },
  { tag: 'ornith-1.5:35b', name: 'Ornith 1.5 35B', gb: 23, kinds: ['chat'], tools: true },
  { tag: 'flint-1.1:40b-a2b-q4_K_M', name: 'Flint 1.1 40B-A2B', gb: 24, kinds: ['code'], tools: true },
  { tag: 'nemotron-3.5-lightning:30b-a3b-q4_K_M', name: 'Nemotron 3.5 Lightning 30B', gb: 25, kinds: ['chat', 'fast'], tools: true },
  { tag: 'nemotron-3.5-bolt:74b-a9b', name: 'Nemotron 3.5 Bolt 74B-A9B', gb: 25, kinds: ['chat', 'vision'], tools: true },
  { tag: 'qwen4:35b-a3b-q4_K_M', name: 'Qwen 4 35B-A3B', gb: 37, kinds: ['chat', 'code'], tools: true },
  {
    tag: 'qwen4-uncensored:35b-a3b-q4_K_M', name: 'Qwen 4 35B-A3B Uncensored', gb: 38.6, kinds: ['chat', 'uncensored'], tools: false,
    hf: { repo: 'AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF', file: 'recompute-20261205/gguf/Qwen4-35B-A3B-Uncensored-AD-Q4_K_M.gguf' }
  },
  { tag: 'ripple-preview:65b-q4_K_M', name: 'Ripple Preview 65B', gb: 39, kinds: ['code'], tools: true },
  { tag: 'deepseek-r1:70b', name: 'DeepSeek R1 70B', gb: 43, kinds: ['reasoning'], tools: true },
  { tag: 'llama3.3:70b', name: 'Llama 3.3 70B', gb: 43, kinds: ['chat'], tools: true },
  { tag: 'gpt-oss:120b', name: 'gpt-oss 120B', gb: 65, kinds: ['reasoning'], tools: true },
  { tag: 'llama4:scout', name: 'Llama 4 Scout', gb: 67, kinds: ['chat', 'vision'], tools: true },
  { tag: 'ornith-1.5:122b-q4_K_M', name: 'Ornith 1.5 122B', gb: 77, kinds: ['chat'], tools: true },
  { tag: 'mistral-medium-3.5:128b', name: 'Mistral Medium 3.5 128B', gb: 80, kinds: ['chat', 'vision'], tools: true },
  { tag: 'qwen3.5:122b-a10b-q4_K_M', name: 'Qwen 3.5 122B-A10B', gb: 81, kinds: ['chat', 'vision'], tools: true },
  { tag: 'nemotron-3-super:120b', name: 'Nemotron 3 Super 120B', gb: 87, kinds: ['chat'], tools: true }
];

/* Weights plus room for the context cache: about 10%, at least 1.5 GB. */
function desktopModelNeed(gb) {
  return Math.ceil(gb + Math.max(1.5, gb * 0.1));
}

function desktopTierFor(need) {
  return desktopTiers.find((tier) => need <= tier.max) || null;
}

function desktopModelGroups(models = DESKTOP_MODELS) {
  const groups = desktopTiers.map((tier) => ({ ...tier, models: [] }));
  for (const model of models) {
    const need = desktopModelNeed(model.gb);
    const tier = desktopTierFor(need);
    if (!tier) continue;
    groups.find((group) => group.key === tier.key).models.push({ ...model, need });
  }
  for (const group of groups) group.models.sort((a, b) => a.need - b.need || a.name.localeCompare(b.name));
  return groups;
}

/* Ollama streams one JSON object per line. Layers report their own totals, so add them up. */
function pullProgress(state, event) {
  if (event && typeof event.error === 'string') throw new Error('Ollama: ' + event.error);
  const next = { layers: { ...(state?.layers || {}) }, status: event?.status || state?.status || '', percent: state?.percent ?? -1 };
  if (event?.digest && Number(event.total) > 0) {
    next.layers[event.digest] = { total: Number(event.total), completed: Number(event.completed) || 0 };
  }
  const layers = Object.values(next.layers);
  const total = layers.reduce((sum, layer) => sum + layer.total, 0);
  const done = layers.reduce((sum, layer) => sum + Math.min(layer.completed, layer.total), 0);
  next.done = done;
  next.total = total;
  if (total > 0) next.percent = Math.min(100, Math.floor(done * 100 / total));
  if (next.status === 'success') next.percent = 100;
  return next;
}

function formatBytes(bytes) {
  if (!(bytes > 0)) return '0 MB';
  const gb = bytes / 1e9;
  return gb >= 1 ? gb.toFixed(1) + ' GB' : Math.round(bytes / 1e6) + ' MB';
}

/* One line for the activity log: what Ollama is doing, and how much of the download has arrived. */
function pullNote(state) {
  if (!state || state.percent < 0 || !(state.total > 0)) {
    const status = String(state?.status || '').trim();
    return status ? status.charAt(0).toUpperCase() + status.slice(1) + '…' : 'Starting…';
  }
  if (state.status === 'success') return 'Done';
  if (state.done >= state.total && /verifying|writing|manifest|removing/i.test(state.status || '')) {
    return 'Verifying…';
  }
  return state.percent + '% · ' + formatBytes(state.done) + ' of ' + formatBytes(state.total);
}

/* Ollama answers 403 with no body when the page's origin is not in OLLAMA_ORIGINS. */
function ollamaOriginHelp() {
  const origin = typeof location === 'object' ? location.origin : '';
  const desktop = typeof navigator === 'object' && /GoliathDesktop/.test(navigator.userAgent || '');
  return desktop
    ? 'Ollama refused the download (HTTP 403) because it does not trust the Goliath app yet. Close and reopen Goliath to install the update that fixes this. Until then, set the Windows environment variable OLLAMA_ORIGINS to goliath://app, quit Ollama from the tray, and start it again.'
    : 'Ollama refused the download (HTTP 403) because it does not trust this page. Set OLLAMA_ORIGINS to ' + origin + ', restart Ollama, then try again.';
}

async function pullOllamaModel(endpoint, tag, signal, onProgress) {
  let response;
  try {
    response = await fetchLocal(endpoint.base + '/api/pull', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
      body: JSON.stringify({ model: tag, stream: true }),
      signal,
      mode: 'cors',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      targetAddressSpace: endpoint.addressSpace
    });
  } catch (error) {
    if (signal.aborted) throw signal.reason ?? error;
    const desktop = typeof navigator === 'object' && /GoliathDesktop/.test(navigator.userAgent || '');
    throw new Error(desktop
      ? 'Could not reach Ollama at ' + endpoint.base + '. Press Install Ollama above if it is not on this PC yet. If it is, check that its llama icon is in the tray, then close and reopen Goliath to get the latest update.'
      : 'Could not reach Ollama at ' + endpoint.base + '. Start Ollama with OLLAMA_ORIGINS set to ' + location.origin + ', then try again.', { cause: error });
  }
  if (response.status === 403) throw new Error(ollamaOriginHelp());
  if (!response.ok) throw new Error(await readModelHttpError(response));
  let state = pullProgress(null, { status: 'starting' });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const take = (line) => {
    if (!line.trim()) return;
    state = pullProgress(state, JSON.parse(line));
    onProgress?.(state);
  };
  for (;;) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    lines.forEach(take);
    if (done) break;
  }
  take(buffer);
  if (state.status !== 'success') throw new Error('Ollama stopped before the download finished. Try again to resume.');
  return state;
}

function hfFileUrl(hf) {
  return 'https://huggingface.co/' + hf.repo + '/resolve/main/' + hf.file.split('/').map(encodeURIComponent).join('/') + '?download=true';
}

/* For a browser: Ollama cannot pull these by name, so download the file and create the model from it. */
function hfImportCommands(model) {
  const name = model.hf.file.split('/').pop();
  return [
    '# 1. Download ' + name + ' (' + model.gb + ' GB): ' + hfFileUrl(model.hf),
    '# 2. In the same folder, make a text file named Modelfile that holds this one line:',
    'FROM ./' + name,
    '# 3. Then run this in that folder:',
    'ollama create ' + model.tag + ' -f Modelfile'
  ].join('\n');
}

const importPhases = {
  download: 'Downloading',
  check: 'Checking the file',
  copy: 'Copying into Ollama',
  create: 'Creating the model in Ollama'
};

function importNote(progress) {
  const phase = importPhases[progress?.phase] || 'Working';
  if (progress?.phase === 'create') return phase + '…';
  if (!(progress?.total > 0)) return phase + (progress?.done ? ' · ' + formatBytes(progress.done) : '…');
  return phase + ' · ' + progress.percent + '% · ' + formatBytes(progress.done) + ' of ' + formatBytes(progress.total);
}

/* The Windows app does the download in its main process (see desktop/main.js); only a loopback Ollama is allowed there. */
async function importHfModel(endpoint, model, signal, onProgress) {
  const desktop = typeof window === 'object' ? window.goliathDesktop : null;
  if (!desktop?.importModel) throw new Error('Download ' + model.name + ' in the Goliath Windows app, or press Copy for the commands.');
  const local = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(endpoint.base);
  if (!local) throw new Error(model.name + ' can only go into Ollama on this PC. Pick Ollama at 127.0.0.1 first.');
  const off = desktop.onImportProgress?.(onProgress);
  const stop = () => desktop.cancelImport?.();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const result = await desktop.importModel({ repo: model.hf.repo, file: model.hf.file, tag: model.tag, base: endpoint.base });
    if (result?.stopped || signal.aborted) throw signal.reason ?? new DOMException('Stopped', 'AbortError');
    if (!result?.ok) throw new Error(result?.error || 'The import did not finish.');
    return result;
  } finally {
    off?.();
    signal.removeEventListener('abort', stop);
  }
}

function desktopPullTarget(active) {
  if (active && active.endpoint.provider === modelProviders.ollama) return active.endpoint;
  if (inGoliathApp() || isMobileDevice()) return null;
  return readModelEndpoint(modelProviders.ollama.url, modelProviders.ollama);
}

const desktopVramKey = 'goliath.desktop.vram';

function setupDesktopModels(models) {
  if (typeof document === 'undefined') return null;
  const element = (id) => document.getElementById(id);
  const list = element('desktop-catalog');
  const vramInput = element('desktop-vram');
  const toolsOnly = element('desktop-tools-only');
  const status = element('desktop-model-status');
  const meter = element('desktop-model-meter');
  const bar = element('desktop-model-meter-bar');
  const where = element('desktop-model-where');
  if (!list) return null;
  let installed = new Set();
  let pulling = null;
  let installingOllama = false;
  let watchTimer = null;
  const missing = element('ollama-missing');
  const installButton = element('ollama-install');
  const installStatus = element('ollama-install-status');
  const installMeter = element('ollama-install-meter');
  const installBar = element('ollama-install-meter-bar');

  try {
    const saved = localStorage.getItem(desktopVramKey);
    if (saved && vramInput) vramInput.value = saved;
  } catch {
    /* Storage can be blocked; the filter then starts at All. */
  }

  function report(message, error = false) {
    if (!status) return;
    status.textContent = message;
    status.dataset.state = error ? 'error' : 'idle';
  }

  function showMeter(percent) {
    if (!meter || !bar) return;
    meter.hidden = percent < 0;
    if (!meter.hidden) bar.style.width = Math.max(0, Math.min(100, percent)) + '%';
  }

  function describeTarget() {
    const target = desktopPullTarget(models.getActive());
    if (where) {
      where.textContent = target
        ? 'Downloads go to Ollama at ' + target.base + '.'
        : 'Connect to Ollama on your PC first (Find a model already running, using its network address). Downloads go to that PC, not this phone.';
    }
    return target;
  }

  async function refreshInstalled() {
    const target = describeTarget();
    if (!target) return;
    const request = new AbortController();
    const timer = setTimeout(() => request.abort(), 4000);
    try {
      const data = await requestLocalModel(target, '/api/tags', request.signal);
      installed = new Set((modelProviders.ollama.models(data) || []).map(String));
      ollamaFound(true);
      render();
      return true;
    } catch {
      /* Ollama is not running yet; the catalog still shows, with the offer to install it. */
      ollamaFound(false);
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  /* Only on a PC: a phone downloads to a PC it is linked to, so it has nothing to install. */
  function ollamaFound(found) {
    if (!missing) return;
    const offer = !found && !inGoliathApp() && !isMobileDevice();
    if (!offer && !missing.hidden && found) {
      installStatus.textContent = '';
      window.goliathDisplay?.push('Ollama is running', 'complete');
    }
    missing.hidden = !offer;
    if (installButton && !installingOllama) {
      installButton.textContent = window.goliathDesktop ? 'Install Ollama' : 'Download Ollama';
    }
    if (found) stopWatching();
  }

  function stopWatching() {
    clearInterval(watchTimer);
    watchTimer = null;
  }

  /* After the installer starts, look for Ollama every few seconds for ten minutes. */
  function watchForOllama() {
    stopWatching();
    const until = Date.now() + 10 * 60 * 1000;
    watchTimer = setInterval(() => {
      if (Date.now() > until) {
        stopWatching();
        if (installStatus) installStatus.textContent = 'Still no Ollama. Finish the installer, open Ollama from the Start menu, then press Check Ollama.';
        return;
      }
      refreshInstalled();
    }, 4000);
  }

  async function installOllama() {
    const desktop = window.goliathDesktop;
    if (!desktop?.installOllama) {
      /* A browser, or an older Windows app: open Ollama's download page. */
      window.open('https://ollama.com/download', '_blank', 'noopener');
      if (installStatus) installStatus.textContent = 'Run the installer from ollama.com, then come back. Goliath looks for Ollama on its own.';
      watchForOllama();
      return;
    }
    if (installingOllama) return;
    installingOllama = true;
    installButton.disabled = true;
    installButton.textContent = 'Downloading…';
    const activity = 'Install Ollama';
    const display = window.goliathDisplay;
    display?.push(activity, 'running');
    display?.progress?.(activity, -1, 'Downloading the installer…');
    installStatus.textContent = 'Downloading the Ollama installer…';
    const off = desktop.onOllamaProgress?.((state) => {
      const note = state.percent >= 0 ? state.percent + '% · ' + formatBytes(state.done) + ' of ' + formatBytes(state.total) : formatBytes(state.done);
      installStatus.textContent = 'Downloading the Ollama installer · ' + note;
      if (installMeter && installBar) {
        installMeter.hidden = false;
        installBar.style.width = Math.max(0, state.percent) + '%';
      }
      display?.progress?.(activity, state.percent, note);
    });
    try {
      const result = await desktop.installOllama();
      if (!result?.ok) throw new Error(result?.error || 'The Ollama install did not start.');
      display?.progress?.(activity, null, 'complete');
      display?.push('Ollama installer opened', 'complete');
      installStatus.textContent = result.opened === 'page'
        ? 'Install Ollama from the page that opened. Goliath looks for it on its own.'
        : 'The Ollama installer is open. Click Install, and Goliath finds Ollama as soon as it starts.';
      watchForOllama();
    } catch (error) {
      display?.progress?.(activity, null, 'error');
      display?.push('Install Ollama failed: ' + error.message, 'error');
      installStatus.textContent = error.message + ' You can also get it from ollama.com/download.';
    } finally {
      off?.();
      if (installMeter) installMeter.hidden = true;
      installingOllama = false;
      installButton.disabled = false;
      installButton.textContent = 'Install Ollama';
    }
  }
  installButton?.addEventListener('click', installOllama);

  function isInstalled(tag) {
    return installed.has(tag) || (!tag.includes(':') && installed.has(tag + ':latest'));
  }

  function use(model, target) {
    models.connect({ endpoint: target, id: model.tag, device: null, source: 'Ollama', label: 'Ollama · ' + model.tag });
    report('Using ' + model.name + ' through Ollama.');
  }

  async function download(model) {
    const target = describeTarget();
    if (!target) {
      report('Connect to Ollama on your PC first, then download.', true);
      return;
    }
    if (pulling) {
      report('Wait for ' + pulling.model.name + ' to finish, or stop it.', true);
      return;
    }
    const request = new AbortController();
    pulling = { model, request };
    render();
    const activity = 'Download ' + model.name + ' to desktop';
    const display = window.goliathDisplay;
    display?.push(activity, 'running');
    display?.progress?.(activity, -1, 'Connecting to Ollama…');
    report('Downloading ' + model.name + ' (' + model.gb + ' GB) into Ollama…' + (model.hf ? ' It needs about twice that much free disk while it copies.' : ''));
    showMeter(0);
    let ended = 'error';
    try {
      if (model.hf) {
        await importHfModel(target, model, request.signal, (progress) => {
          showMeter(progress.percent);
          const button = list.querySelector('button[data-tag="' + CSS.escape(model.tag) + '"]');
          if (button && progress.percent >= 0) button.textContent = progress.percent + '%';
          const note = importNote(progress);
          report(model.name + ' · ' + note);
          display?.progress?.(activity, progress.phase === 'download' ? progress.percent : -1, note);
        });
      } else await pullOllamaModel(target, model.tag, request.signal, (state) => {
        showMeter(state.percent);
        const button = list.querySelector('button[data-tag="' + CSS.escape(model.tag) + '"]');
        if (button && state.percent >= 0) button.textContent = state.percent + '%';
        const note = pullNote(state);
        if (state.percent < 0 && state.status) report(model.name + ': ' + state.status + '…');
        else if (state.percent >= 0) report('Downloading ' + model.name + ' · ' + note);
        display?.progress?.(activity, state.percent, note);
      });
      installed.add(model.tag);
      ended = 'complete';
      report(model.name + ' is ready in Ollama.');
      display?.progress?.(activity, null, 'complete');
      display?.push('Downloaded ' + model.name, 'complete');
      if (!models.getActive()) use(model, target);
    } catch (error) {
      const stopped = request.signal.aborted;
      if (stopped) ended = 'complete';
      if (!stopped && /Could not reach Ollama/.test(error.message)) ollamaFound(false);
      report(stopped ? 'Stopped ' + model.name + '. Download again to resume where it left off.' : error.message, !stopped);
      display?.progress?.(activity, null, ended);
      display?.push(stopped ? 'Stopped ' + model.name + ' download' : 'Download ' + model.name + ' failed: ' + error.message, stopped ? 'complete' : 'error');
    } finally {
      display?.progress?.(activity, null, ended);
      pulling = null;
      showMeter(-1);
      render();
    }
  }

  async function copyCommand(model, button) {
    const command = model.hf ? hfImportCommands(model) : 'ollama pull ' + model.tag;
    try {
      await navigator.clipboard.writeText(command);
      button.textContent = 'Copied';
      setTimeout(() => { button.textContent = 'Copy'; }, 1500);
    } catch {
      report('Run this in a terminal: ' + command);
    }
  }

  function chip(text, kind) {
    const tag = document.createElement('span');
    tag.className = 'chip';
    if (kind) tag.dataset.kind = kind;
    tag.textContent = text;
    return tag;
  }

  function render() {
    const target = describeTarget();
    const limit = Number(vramInput?.value) || Infinity;
    const groups = desktopModelGroups(toolsOnly?.checked ? DESKTOP_MODELS.filter((model) => model.tools) : DESKTOP_MODELS);
    list.replaceChildren();
    for (const group of groups) {
      if (!group.models.length) continue;
      const section = document.createElement('li');
      section.className = 'tier';
      section.dataset.tier = group.key;
      const head = document.createElement('div');
      head.className = 'tier-head';
      const name = document.createElement('strong');
      name.textContent = group.label;
      const hint = document.createElement('span');
      hint.textContent = group.hint;
      head.append(name, hint);
      const rows = document.createElement('ul');
      rows.className = 'model-catalog';
      for (const model of group.models) {
        const item = document.createElement('li');
        const fits = model.need <= limit;
        if (!fits) item.dataset.fit = 'no';
        const have = isInstalled(model.tag);
        const active = models.getActive();
        const inUse = Boolean(active && active.endpoint.provider === modelProviders.ollama && active.id === model.tag);
        if (inUse) item.dataset.active = 'true';
        const copy = document.createElement('div');
        copy.className = 'model-copy';
        const title = document.createElement('strong');
        title.textContent = model.name;
        const meta = document.createElement('span');
        meta.textContent = model.gb + ' GB download · needs ~' + model.need + ' GB' + (have ? (inUse ? ' · in use' : ' · in Ollama') : '') + (fits ? '' : ' · too big for ' + limit + ' GB');
        const chips = document.createElement('div');
        chips.className = 'chips';
        chips.append(toolChip(model.tools), ...model.kinds.map((kind) => chip(kind, kind)));
        const code = document.createElement('code');
        code.textContent = model.tag;
        copy.append(title, meta, chips, code);
        const actions = document.createElement('div');
        actions.className = 'model-actions';
        const primary = document.createElement('button');
        primary.type = 'button';
        primary.dataset.tag = model.tag;
        if (pulling && pulling.model.tag === model.tag) {
          primary.textContent = 'Stop';
          primary.addEventListener('click', () => pulling?.request.abort());
        } else if (inUse) {
          primary.textContent = 'In use';
          primary.disabled = true;
        } else if (have && target) {
          primary.textContent = 'Use';
          primary.addEventListener('click', () => use(model, target));
        } else if (model.hf && !window.goliathDesktop?.importModel) {
          /* A browser cannot hand a file to Ollama: offer the file itself, and Copy gives the commands. */
          primary.textContent = 'Get file';
          primary.title = 'Download the GGUF from Hugging Face';
          primary.addEventListener('click', () => {
            window.open(hfFileUrl(model.hf), '_blank', 'noopener');
            report('When the file is down, press Copy for the two commands that put it into Ollama.');
          });
        } else {
          primary.textContent = 'Download';
          primary.disabled = !target || Boolean(pulling);
          primary.addEventListener('click', () => download(model));
        }
        const copyButton = document.createElement('button');
        copyButton.type = 'button';
        copyButton.dataset.role = 'copy';
        copyButton.textContent = 'Copy';
        copyButton.title = model.hf ? 'Copy the commands that put this file into Ollama' : 'Copy: ollama pull ' + model.tag;
        copyButton.addEventListener('click', () => copyCommand(model, copyButton));
        actions.append(primary, copyButton);
        item.append(copy, actions);
        rows.append(item);
      }
      section.append(head, rows);
      list.append(section);
    }
  }

  toolsOnly?.addEventListener('change', render);
  vramInput?.addEventListener('change', () => {
    try {
      localStorage.setItem(desktopVramKey, vramInput.value);
    } catch {
      /* Not saved; the filter still applies now. */
    }
    render();
  });
  element('desktop-refresh')?.addEventListener('click', () => {
    report('Checking which models Ollama already has…');
    refreshInstalled().then(() => report(installed.size ? 'Ollama has ' + installed.size + (installed.size === 1 ? ' model.' : ' models.') : 'Ollama did not answer, or has no models yet.'));
  });
  models.onChange(() => {
    render();
    refreshInstalled();
  });
  return { render, refreshInstalled };
}
