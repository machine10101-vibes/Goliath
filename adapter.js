const modelAdapter = {
  capabilities: {
    ollama: {
      label: 'Ollama',
      stream: true,
      system: true,
      tools: true,
      images: false,
      attachments: false,
      unsupported: 'Images and file attachments are rejected. Tools come only from the MCP servers saved in Settings, and only if the model supports tools.'
    },
    openai: {
      label: 'OpenAI-compatible',
      stream: true,
      system: true,
      tools: true,
      images: false,
      attachments: false,
      unsupported: 'Images and file attachments are rejected. Tools come only from the MCP servers saved in Settings, and only if the model supports tools.'
    },
    pocketpal: {
      label: 'PocketPal on Android',
      stream: true,
      system: true,
      tools: false,
      images: false,
      attachments: false,
      unsupported: 'Uses the chat model loaded in PocketPal. This does not tap the phone, open apps, or read the screen.'
    },
    goliath: {
      label: 'Goliath on this phone',
      stream: true,
      system: true,
      tools: false,
      images: false,
      attachments: false,
      unsupported: 'Uses the GGUF loaded in the Goliath app. This does not tap the phone, open apps, or read the screen.'
    },
    cloud: {
      label: 'Cloud API',
      stream: true,
      system: true,
      tools: true,
      images: false,
      attachments: false,
      unsupported: 'Prompts go to the provider you chose and use your API key. The model can use tools from the MCP servers saved in Settings. Images and file attachments are rejected.'
    }
  },
  roles: new Set(['system', 'user', 'assistant']),

  /* Qwen 3.5 writes a hidden <think> block before the answer. Only the text outside that block is the reply. */
  visibleAnswer(text) {
    if (typeof text !== 'string') return '';
    let out = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
    const open = out.search(/<think>/i);
    if (open >= 0) out = out.slice(0, open);
    return out.replace(/<\/think>/gi, '');
  },

  normalizeMessages(messages) {
    if (!Array.isArray(messages)) throw new Error('Chat messages must be a list.');
    const out = [];
    for (const item of messages) {
      if (!item || !modelAdapter.roles.has(item.role) || typeof item.content !== 'string') {
        throw new Error('Each message needs a role of system, user, or assistant and text content.');
      }
      if (item.tool_calls || item.attachments || item.images || item.image) {
        throw new Error('This adapter does not send tool calls, images, or attachments.');
      }
      const content = item.content.slice(0, 8000);
      if (!content.trim() && item.role !== 'assistant') continue;
      out.push({ role: item.role, content });
    }
    return out;
  },

  mapHttpError(status, detail) {
    const hint = String(detail || '');
    if (status === 429) return 'The model server rate-limited the request. Wait, then retry. This run did not complete.';
    if (/context|too (?:long|large|many tokens)|exceed/i.test(hint)) {
      return 'This thread is longer than the model can read at once. Start a new thread, or shorten the prompt.';
    }
    if (/no_model/i.test(hint)) {
      return 'No chat model is loaded. In PocketPal, open Qwen (or another downloaded model), turn off Auto Offload/Load, and keep the app in front.';
    }
    if (status === 503) {
      return 'The model server is not ready (HTTP 503). A model may still be loading, or none is loaded. Wait a moment, then retry.';
    }
    if (status === 404) {
      return 'The model server did not recognize the request (HTTP 404). The model may have been unloaded or renamed. Open model setup and find it again.';
    }
    if (status === 403 && /web_apps_off/i.test(hint)) {
      return 'PocketPal is blocking web pages. Stop the local API server, enable Allow web apps, then start it again.';
    }
    if (status === 401 || status === 403) {
      return 'The model server denied the request. Check the API key, Allow web apps, and the browser’s local network permission.';
    }
    return 'The model server returned HTTP ' + status + '. Check its server logs.';
  },

  /* Errors from a hosted provider name the key, credit, or model instead of local server settings. */
  mapCloudHttpError(status, detail, provider) {
    const name = provider || 'The provider';
    const hint = String(detail || '');
    if (status === 401 || /invalid[_ ]api[_ ]key|authentication/i.test(hint)) {
      return name + ' rejected the API key. Check it in Settings under Cloud models.';
    }
    if (status === 402 || /insufficient_quota|credit|billing|balance/i.test(hint)) {
      return name + ' says this key is out of credit. Add credit with ' + name + ', then retry.';
    }
    if (status === 403) return name + ' refused this key for that model. Choose another model or check the key’s permissions.';
    if (status === 429) return name + ' rate-limited the request. Wait a moment, then retry.';
    if (status === 404) return name + ' does not offer that model to this key. Choose another model.';
    if (/context|too (?:long|large|many tokens)|exceed/i.test(hint)) {
      return 'This thread is longer than the model can read at once. Start a new thread, or shorten the prompt.';
    }
    if (status === 529 || status >= 500) return name + ' is overloaded or down (HTTP ' + status + '). Retry in a moment.';
    return name + ' returned HTTP ' + status + (hint ? ': ' + hint.slice(0, 200) : '.');
  },

  /* Anthropic Messages API stream: named SSE events with JSON payloads.
     With a calls collector, every content block is rebuilt so a tool turn can be sent back unchanged. */
  consumeAnthropic(buffer, chunk, calls) {
    const text = buffer + chunk;
    const parts = text.split('\n');
    const rest = parts.pop();
    const result = { rest, deltas: [], reasoning: [], done: false, error: null, usage: null };
    for (const part of parts) {
      const line = part.trim();
      if (!line.startsWith('data:')) continue;
      let data;
      try {
        data = JSON.parse(line.slice(5).trim());
      } catch {
        result.error = 'The model stream returned invalid JSON.';
        return result;
      }
      if (data.type === 'error') {
        result.error = data.error?.message || 'The provider returned an error.';
        return result;
      }
      if (data.type === 'message_start' && data.message?.usage) {
        result.usage = { promptTokens: Number(data.message.usage.input_tokens) || 0, completionTokens: 0 };
      }
      if (data.type === 'content_block_start' && calls && data.content_block) {
        const block = { ...data.content_block };
        if (block.type === 'tool_use') {
          block.input = {};
          block.partial = '';
        }
        calls.blocks[data.index] = block;
      }
      if (data.type === 'content_block_delta') {
        const block = calls?.blocks[data.index];
        const delta = data.delta || {};
        if (delta.type === 'text_delta' && delta.text) {
          result.deltas.push(delta.text);
          if (block) block.text = (block.text || '') + delta.text;
        } else if (delta.type === 'thinking_delta' && delta.thinking) {
          result.reasoning.push(delta.thinking);
          if (block) block.thinking = (block.thinking || '') + delta.thinking;
        } else if (delta.type === 'signature_delta' && block) {
          block.signature = (block.signature || '') + (delta.signature || '');
        } else if (delta.type === 'input_json_delta' && block) {
          block.partial += delta.partial_json || '';
        }
      }
      if (data.type === 'message_delta') {
        if (data.usage) {
          result.usage = {
            promptTokens: Number(data.usage.input_tokens) || result.usage?.promptTokens || 0,
            completionTokens: Number(data.usage.output_tokens) || 0
          };
        }
        const stop = data.delta?.stop_reason;
        if (stop) result.stop = stop;
        if (calls && stop) calls.stop = stop;
        if (stop === 'refusal') {
          result.error = 'Claude declined this request.';
          return result;
        }
        if (stop === 'tool_use' && !calls) {
          result.error = 'This adapter does not run tool calls. Use a chat model without tools.';
          return result;
        }
      }
      if (data.type === 'message_stop') result.done = true;
    }
    return result;
  },

  /* The tool calls in a finished Claude turn, with each input parsed strictly. */
  anthropicCalls(calls) {
    return calls.blocks.filter((block) => block && block.type === 'tool_use').map((block) => {
      let args = {};
      let invalid = '';
      try {
        args = block.partial.trim() ? JSON.parse(block.partial) : {};
        if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('not an object');
      } catch {
        invalid = block.partial;
        args = {};
      }
      return { id: block.id, name: block.name, args, invalid };
    });
  },

  /* The assistant turn to send back: every block as received, tool inputs as objects. */
  anthropicTurn(calls) {
    const content = [];
    for (const block of calls.blocks) {
      if (!block) continue;
      if (block.type === 'text' && !String(block.text || '').trim()) continue;
      if (block.type === 'tool_use') {
        const { partial, ...rest } = block;
        let input = {};
        try {
          input = partial.trim() ? JSON.parse(partial) : {};
        } catch {
          input = {};
        }
        content.push({ ...rest, input: input && typeof input === 'object' && !Array.isArray(input) ? input : {} });
      } else {
        content.push(block);
      }
    }
    return { role: 'assistant', content };
  },

  consumeOllama(buffer, chunk, calls) {
    return consumeJsonLines(buffer, chunk, (data, result) => {
      if (data.error) result.error = String(data.error);
      if (Array.isArray(data.message?.tool_calls) && data.message.tool_calls.length) {
        if (!calls) {
          result.error = 'This adapter does not run tool calls. Use a chat model without tools.';
        } else {
          for (const call of data.message.tool_calls) {
            let args = call?.function?.arguments;
            let invalid = '';
            if (typeof args === 'string') {
              try {
                args = JSON.parse(args);
              } catch {
                invalid = args;
                args = {};
              }
            }
            calls.list.push({ id: '', name: String(call?.function?.name || ''), args: args && typeof args === 'object' ? args : {}, invalid });
          }
        }
      }
      if (typeof data.message?.content === 'string' && data.message.content) result.deltas.push(data.message.content);
      else if (typeof data.message?.thinking === 'string' && data.message.thinking) result.reasoning.push(data.message.thinking);
      if (data.done) {
        result.stop = data.done_reason;
        result.done = true;
        if (data.prompt_eval_count != null || data.eval_count != null) {
          result.usage = {
            promptTokens: Number(data.prompt_eval_count) || 0,
            completionTokens: Number(data.eval_count) || 0
          };
        }
      }
    });
  },

  /* OpenAI-format tool calls with their argument text parsed strictly. */
  openaiCalls(calls) {
    return calls.list.filter(Boolean).map((call, index) => {
      let args = {};
      let invalid = '';
      try {
        args = call.partial.trim() ? JSON.parse(call.partial) : {};
        if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('not an object');
      } catch {
        invalid = call.partial;
        args = {};
      }
      return { id: call.id || 'call_' + index, name: call.name, args, invalid, partial: call.partial };
    });
  },

  consumeOpenAI(buffer, chunk, calls) {
    const text = buffer + chunk;
    const parts = text.split('\n');
    const rest = parts.pop();
    const result = { rest, deltas: [], reasoning: [], done: false, error: null, usage: null };
    for (const part of parts) {
      const line = part.trim();
      if (!line || line.startsWith(':')) continue;
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') {
        result.done = true;
        continue;
      }
      let data;
      try {
        data = JSON.parse(payload);
      } catch {
        result.error = 'The model stream returned invalid JSON.';
        return result;
      }
      if (data.error) {
        result.error = data.error.message || 'The model server returned an error.';
        continue;
      }
      const choice = data.choices?.[0];
      if (choice?.delta?.tool_calls) {
        if (!calls) {
          result.error = 'This adapter does not run tool calls. Use a chat model without tools.';
          continue;
        }
        /* Each call arrives in pieces keyed by index: the id and name first, then the arguments text. */
        for (const piece of choice.delta.tool_calls) {
          const index = Number.isInteger(piece?.index) ? piece.index : calls.list.length;
          const call = calls.list[index] || (calls.list[index] = { id: '', name: '', partial: '' });
          if (piece.id) call.id = piece.id;
          if (piece.function?.name) call.name += piece.function.name;
          if (typeof piece.function?.arguments === 'string') call.partial += piece.function.arguments;
          else if (piece.function?.arguments && typeof piece.function.arguments === 'object') call.partial = JSON.stringify(piece.function.arguments);
        }
      }
      const deltaText = choice?.delta?.content;
      const thinking = choice?.delta?.reasoning_content;
      if (typeof deltaText === 'string' && deltaText) result.deltas.push(deltaText);
      else if (typeof thinking === 'string' && thinking) result.reasoning.push(thinking);
      if (choice?.finish_reason) {
        result.done = true;
        result.stop = choice.finish_reason;
        if (calls) calls.stop = choice.finish_reason;
      }
      if (data.usage) {
        result.usage = {
          promptTokens: Number(data.usage.prompt_tokens) || 0,
          completionTokens: Number(data.usage.completion_tokens) || 0
        };
      }
    }
    return result;
  }
};

function consumeJsonLines(buffer, chunk, visit) {
  const text = buffer + chunk;
  const lines = text.split('\n');
  const rest = lines.pop();
  const result = { rest, deltas: [], reasoning: [], done: false, error: null, usage: null };
  for (const line of lines) {
    if (!line.trim()) continue;
    let data;
    try {
      data = JSON.parse(line);
    } catch {
      result.error = 'The model stream returned invalid JSON.';
      return result;
    }
    visit(data, result);
    if (result.error) return result;
  }
  return result;
}

/* MCP client for the servers saved in Settings (Streamable HTTP). Chat offers their tools to models that support tools. */
const goliathMcp = {
  storageKey: globalThis.profileKey?.('goliath.mcp') ?? 'goliath.mcp',
  version: '2025-06-18',
  sessions: new Map(),
  pending: new Map(),
  cache: null,
  seq: 0,

  servers() {
    try {
      const raw = JSON.parse(localStorage.getItem(goliathMcp.storageKey) || '[]');
      if (!Array.isArray(raw)) return [];
      return raw.filter((item) => item && typeof item.url === 'string' && typeof item.name === 'string').slice(0, 12);
    } catch {
      return [];
    }
  },

  /* Tools ask before they run unless this is turned on in Settings. */
  autoKey: globalThis.profileKey?.('goliath.mcp.auto') ?? 'goliath.mcp.auto',
  autoApprove(value) {
    try {
      if (value !== undefined) localStorage.setItem(goliathMcp.autoKey, value ? '1' : '0');
      return localStorage.getItem(goliathMcp.autoKey) === '1';
    } catch {
      return false;
    }
  },

  /* Drop sessions and the tool list, after a server is added or removed. */
  reset() {
    goliathMcp.sessions.clear();
    goliathMcp.pending.clear();
    goliathMcp.cache = null;
  },

  limit(signal, ms) {
    const timer = AbortSignal.timeout(ms);
    if (!signal) return timer;
    if (typeof AbortSignal.any !== 'function' || !(signal instanceof AbortSignal)) return signal;
    return AbortSignal.any([signal, timer]);
  },

  async post(server, body, signal, ms) {
    const state = goliathMcp.sessions.get(server.url);
    const headers = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' };
    if (state) {
      headers['MCP-Protocol-Version'] = state.version;
      if (state.id) headers['Mcp-Session-Id'] = state.id;
    }
    if (server.token) headers.Authorization = 'Bearer ' + server.token;
    try {
      return await fetch(server.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        signal: goliathMcp.limit(signal, ms)
      });
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      if (error?.name === 'TimeoutError') throw new Error(server.name + ' did not answer in time.');
      throw new Error('The browser could not reach ' + server.name + '. Check the address and that it allows this page.');
    }
  },

  /* A reply is plain JSON or an event stream that carries the JSON-RPC response. */
  async reply(response, id) {
    const text = await response.text();
    const type = response.headers.get('content-type') || '';
    const messages = [];
    if (!/event-stream/i.test(type) && /^\s*[[{]/.test(text)) {
      try {
        const parsed = JSON.parse(text);
        messages.push(...(Array.isArray(parsed) ? parsed : [parsed]));
      } catch {
        /* Fall through to the error below. */
      }
    } else {
      for (const event of text.split(/\r?\n\r?\n/)) {
        const data = event.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
        if (!data) continue;
        try {
          messages.push(JSON.parse(data));
        } catch {
          /* Skip an event that is not JSON. */
        }
      }
    }
    const match = messages.find((item) => item && item.id === id) || messages.find((item) => item && ('result' in item || 'error' in item));
    if (!match) throw new Error('The server answered, but not with an MCP result.');
    return match;
  },

  async connect(server, signal) {
    if (goliathMcp.pending.has(server.url)) return goliathMcp.pending.get(server.url);
    const task = (async () => {
      goliathMcp.sessions.delete(server.url);
      const id = ++goliathMcp.seq;
      const response = await goliathMcp.post(server, {
        jsonrpc: '2.0',
        id,
        method: 'initialize',
        params: { protocolVersion: goliathMcp.version, capabilities: {}, clientInfo: { name: 'Goliath', version: '1.4.4' } }
      }, signal, 15000);
      if (response.status === 401 || response.status === 403) throw new Error(server.name + ' refused the token (HTTP ' + response.status + ').');
      if (!response.ok) throw new Error(server.name + ' returned HTTP ' + response.status + '.');
      const data = await goliathMcp.reply(response, id);
      if (data.error) throw new Error(data.error.message || server.name + ' refused the connection.');
      const result = data.result || {};
      goliathMcp.sessions.set(server.url, {
        id: response.headers.get('mcp-session-id') || '',
        version: typeof result.protocolVersion === 'string' ? result.protocolVersion : goliathMcp.version
      });
      goliathMcp.post(server, { jsonrpc: '2.0', method: 'notifications/initialized' }, signal, 10000)
        .then((reply) => reply.body?.cancel())
        .catch(() => {});
      return result;
    })();
    goliathMcp.pending.set(server.url, task);
    try {
      return await task;
    } finally {
      goliathMcp.pending.delete(server.url);
    }
  },

  async rpc(server, method, params, signal, ms) {
    if (!goliathMcp.sessions.has(server.url)) await goliathMcp.connect(server, signal);
    const send = async () => {
      const id = ++goliathMcp.seq;
      const response = await goliathMcp.post(server, { jsonrpc: '2.0', id, method, params }, signal, ms);
      return { id, response };
    };
    let { id, response } = await send();
    /* An expired session answers 404; start a new one once. */
    if (response.status === 404 && goliathMcp.sessions.get(server.url)?.id) {
      await goliathMcp.connect(server, signal);
      ({ id, response } = await send());
    }
    if (!response.ok) throw new Error(server.name + ' returned HTTP ' + response.status + '.');
    const data = await goliathMcp.reply(response, id);
    if (data.error) throw new Error(data.error.message || server.name + ' returned an error.');
    return data.result || {};
  },

  async listTools(server, signal) {
    const tools = [];
    let cursor;
    for (let page = 0; page < 5; page += 1) {
      const result = await goliathMcp.rpc(server, 'tools/list', cursor ? { cursor } : {}, signal, 15000);
      if (Array.isArray(result.tools)) tools.push(...result.tools.filter((tool) => tool && typeof tool.name === 'string'));
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    return tools;
  },

  /* Connects afresh and lists tools. Settings shows the answer. */
  async check(server, signal) {
    goliathMcp.sessions.delete(server.url);
    goliathMcp.cache = null;
    const info = await goliathMcp.connect(server, signal);
    const name = typeof info.serverInfo?.name === 'string' ? info.serverInfo.name : server.name;
    if (!info.capabilities?.tools) return 'Connected · ' + name + ' · no tools';
    const tools = await goliathMcp.listTools(server, signal);
    return 'Connected · ' + name + ' · ' + tools.length + (tools.length === 1 ? ' tool' : ' tools');
  },

  /* Model-safe tool names: letters, digits, _ and -, at most 64 characters, unique. */
  toolName(serverName, toolName, used) {
    const clean = (text) => String(text).replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
    const base = ((clean(serverName).slice(0, 20) || 'mcp') + '__' + (clean(toolName) || 'tool')).slice(0, 64);
    let name = base;
    for (let n = 2; used.has(name); n += 1) name = base.slice(0, 60) + '_' + n;
    used.add(name);
    return name;
  },

  /* Scope discovery itself, so excluded servers cannot delay a run or use its tool slots. */
  async tools(signal, allowedIds) {
    const servers = goliathMcp.servers().filter((server) => !allowedIds || allowedIds.includes(server.id));
    const key = JSON.stringify(servers.map((server) => [server.id, server.name, server.url, server.token]));
    if (goliathMcp.cache && goliathMcp.cache.key === key && Date.now() - goliathMcp.cache.at < 300000) return goliathMcp.cache.value;
    const settled = await Promise.allSettled(servers.map((server) => goliathMcp.listTools(server, signal)));
    if (signal?.aborted) throw signal.reason;
    const used = new Set();
    const tools = [];
    const failed = [];
    settled.forEach((outcome, index) => {
      const server = servers[index];
      if (outcome.status !== 'fulfilled') {
        failed.push(server.name);
        return;
      }
      for (const tool of outcome.value) {
        if (tools.length >= 64) break;
        const schema = tool.inputSchema && typeof tool.inputSchema === 'object' ? { ...tool.inputSchema } : {};
        schema.type = 'object';
        if (!schema.properties || typeof schema.properties !== 'object') schema.properties = {};
        tools.push({
          name: goliathMcp.toolName(server.name, tool.name, used),
          label: server.name + ' › ' + (tool.title || tool.annotations?.title || tool.name),
          description: String(tool.description || tool.title || tool.name).slice(0, 1024),
          schema,
          server,
          tool: tool.name
        });
      }
    });
    const value = { tools, failed };
    if (!failed.length) goliathMcp.cache = { key, at: Date.now(), value };
    return value;
  },

  resultText(result) {
    const parts = [];
    for (const item of Array.isArray(result?.content) ? result.content : []) {
      if (item?.type === 'text' && typeof item.text === 'string') parts.push(item.text);
      else if (item?.type === 'resource' && item.resource) parts.push(typeof item.resource.text === 'string' ? item.resource.text : '[resource ' + (item.resource.uri || '') + ']');
      else if (item?.type === 'resource_link') parts.push('[resource ' + (item.uri || item.name || '') + ']');
      else if (item?.type) parts.push('[' + item.type + ' not shown to the model]');
    }
    if (!parts.length && result?.structuredContent !== undefined) parts.push(JSON.stringify(result.structuredContent));
    const text = parts.join('\n\n').trim() || (result?.isError ? 'The tool failed without a message.' : 'The tool finished with no output.');
    return text.length > 20000 ? text.slice(0, 20000) + '\n[output cut at 20,000 characters]' : text;
  },

  async call(entry, args, signal) {
    try {
      const result = await goliathMcp.rpc(entry.server, 'tools/call', { name: entry.tool, arguments: args || {} }, signal, 120000);
      return { text: goliathMcp.resultText(result), isError: Boolean(result.isError) };
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      return { text: error?.message || 'The tool call failed.', isError: true };
    }
  }
};

/* Voices that sound like people. Each engine turns a piece of a reply into a short audio clip. */
const goliathVoices = {
  storageKey: globalThis.profileKey?.('goliath.tts') ?? 'goliath.tts',

  /* How every cloud voice is asked to sound: a person talking, not an announcer reading. */
  style: 'Warm, relaxed and conversational, like a thoughtful person talking with a friend. Natural pacing and pauses, gentle emphasis, never an announcer or a robot.',

  engines: {
    device: {
      label: 'This device',
      note: 'Free and offline. Goliath picks the most natural voice your system has.'
    },
    elevenlabs: {
      label: 'ElevenLabs',
      note: 'The most human-sounding voices. Uses its own ElevenLabs API key.',
      voices: { steady: { id: 'nPczCjzI2devNBz1zQrb', name: 'Brian' }, bright: { id: 'cgSgspJ2msm6clMCkdW9', name: 'Jessica' } },
      models: ['eleven_v4_turbo', 'eleven_flash_v2_5'],
      limit: 1500
    },
    openai: {
      label: 'OpenAI',
      note: 'Uses your OpenAI key from Cloud models. OpenAI retires this voice model on 6 January 2027.',
      voices: { steady: { id: 'cedar', name: 'Cedar' }, bright: { id: 'marin', name: 'Marin' } },
      model: 'gpt-4o-mini-tts',
      limit: 1500
    },
    gemini: {
      label: 'Google Gemini',
      note: 'Uses your Gemini key from Cloud models.',
      voices: { steady: { id: 'Charon', name: 'Charon' }, bright: { id: 'Aoede', name: 'Aoede' } },
      model: 'gemini-3.8-flash-tts',
      limit: 1500
    },
    local: {
      label: 'Local voice server',
      note: 'Free and private. Runs a voice model such as Kokoro on your own computer.',
      voices: { steady: { id: 'am_michael', name: 'Michael' }, bright: { id: 'af_heart', name: 'Heart' } },
      url: 'http://localhost:8880/v1',
      model: 'kokoro',
      limit: 1200
    }
  },

  defaults() {
    return { engine: 'device', elevenKey: '', localUrl: '', localVoices: '', listen: 'device', listenUrl: '', listenModel: '' };
  },

  readSettings(storage) {
    const settings = goliathVoices.defaults();
    try {
      const raw = JSON.parse(storage?.getItem(goliathVoices.storageKey) || 'null');
      if (raw && typeof raw === 'object') {
        if (typeof raw.engine === 'string' && goliathVoices.engines[raw.engine]) settings.engine = raw.engine;
        if (typeof raw.listen === 'string' && goliathVoices.ears[raw.listen]) settings.listen = raw.listen;
        for (const key of ['elevenKey', 'localUrl', 'localVoices', 'listenUrl', 'listenModel']) {
          if (typeof raw[key] === 'string') settings[key] = raw[key].trim().slice(0, 512);
        }
      }
    } catch {
      /* Bad stored settings fall back to the device voice. */
    }
    return settings;
  },

  writeSettings(storage, settings) {
    storage?.setItem(goliathVoices.storageKey, JSON.stringify(settings));
  },

  /* The voice id an engine uses for Steady or Bright. A local server can be given its own two names. */
  voiceFor(engine, persona, settings) {
    const spec = goliathVoices.engines[engine];
    if (!spec?.voices) return null;
    const preset = spec.voices[persona] || spec.voices.steady;
    if (engine === 'local' && settings?.localVoices) {
      const names = settings.localVoices.split(',').map((name) => name.trim()).filter(Boolean);
      const name = persona === 'bright' ? (names[1] || names[0]) : names[0];
      if (name && /^[\w.+()\-]{1,80}$/.test(name)) return { id: name, name };
    }
    return preset;
  },

  localBase(address, fallback) {
    const raw = String(address || '').trim() || fallback || goliathVoices.engines.local.url;
    const url = new URL(raw);
    const ipv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(url.hostname);
    const ip = url.hostname.split('.').map(Number);
    const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' || (ipv4 && ip[0] === 127);
    const privateNetwork = ipv4 && (ip[0] === 10 || (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31) || (ip[0] === 192 && ip[1] === 168));
    if ((!loopback && !privateNetwork) || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error('Use a local server address such as ' + (fallback || goliathVoices.engines.local.url) + '.');
    }
    const path = url.pathname.replace(/\/+$/, '');
    return { base: url.origin + (/\/v1$/.test(path) ? path : path + '/v1'), addressSpace: loopback ? 'loopback' : 'local' };
  },

  /* Engines that listen: each turns a recorded WAV into text. "device" is the browser's or phone's own recognizer. */
  ears: {
    device: { label: 'This device', note: 'Free. Uses the browser’s or phone’s built-in recognition.' },
    openai: { label: 'OpenAI', note: 'Uses your OpenAI key from Cloud models. Very accurate, handles accents and noise well.', models: ['gpt-transcribe', 'gpt-4o-mini-transcribe'] },
    elevenlabs: { label: 'ElevenLabs Scribe', note: 'Uses the ElevenLabs key above. Very accurate.', models: ['scribe_v2', 'scribe_v1'] },
    gemini: { label: 'Google Gemini', note: 'Uses your Gemini key from Cloud models.', model: 'gemini-3.8-flash' },
    local: { label: 'Local Whisper server', note: 'Free and private. Runs Whisper on your own computer.', url: 'http://localhost:8000/v1', model: 'Systran/faster-whisper-small' }
  },

  /* Words that steer recognition toward this app's vocabulary. */
  hint: 'Goliath, an AI command center. Commands like run, stop, new thread, open settings, open models.',

  /* Builds the transcription requests for one recording, best first. */
  hearRequests(engine, wav, settings, keys) {
    const file = () => new Blob([wav], { type: 'audio/wav' });
    if (engine === 'openai') {
      if (!keys?.openai) throw new Error('Add an OpenAI key under Cloud models to use OpenAI listening.');
      return goliathVoices.ears.openai.models.map((model) => {
        const form = new FormData();
        form.append('file', file(), 'speech.wav');
        form.append('model', model);
        form.append('prompt', goliathVoices.hint);
        return { url: 'https://api.openai.com/v1/audio/transcriptions', init: { method: 'POST', headers: { Authorization: 'Bearer ' + keys.openai }, body: form }, kind: 'text-json', model };
      });
    }
    if (engine === 'elevenlabs') {
      if (!settings?.elevenKey) throw new Error('Add your ElevenLabs API key under Voice to use Scribe.');
      return goliathVoices.ears.elevenlabs.models.map((model) => {
        const form = new FormData();
        form.append('file', file(), 'speech.wav');
        form.append('model_id', model);
        form.append('tag_audio_events', 'false');
        return { url: 'https://api.elevenlabs.io/v1/speech-to-text', init: { method: 'POST', headers: { 'xi-api-key': settings.elevenKey }, body: form }, kind: 'text-json', model };
      });
    }
    if (engine === 'gemini') {
      if (!keys?.gemini) throw new Error('Add a Gemini key under Cloud models to use Gemini listening.');
      let binary = '';
      for (let i = 0; i < wav.length; i += 0x8000) binary += String.fromCharCode.apply(null, wav.subarray(i, i + 0x8000));
      const body = {
        contents: [{ role: 'user', parts: [
          { text: 'Transcribe the speech in this audio exactly as spoken. Reply with only the words, no labels, quotes or notes. If nobody speaks, reply with nothing. Context: ' + goliathVoices.hint },
          { inline_data: { mime_type: 'audio/wav', data: btoa(binary) } }
        ] }],
        generationConfig: { temperature: 0 }
      };
      return [{
        url: 'https://generativelanguage.googleapis.com/v1beta/models/' + goliathVoices.ears.gemini.model + ':generateContent',
        init: { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': keys.gemini }, body: JSON.stringify(body) },
        kind: 'gemini-text'
      }];
    }
    if (engine === 'local') {
      const spec = goliathVoices.ears.local;
      const local = goliathVoices.localBase(settings?.listenUrl, spec.url);
      const form = new FormData();
      form.append('file', file(), 'speech.wav');
      form.append('model', settings?.listenModel || spec.model);
      form.append('response_format', 'json');
      return [{ url: local.base + '/audio/transcriptions', init: { method: 'POST', body: form, targetAddressSpace: local.addressSpace }, kind: 'text-json', local: true }];
    }
    throw new Error('This listening engine does not transcribe recordings.');
  },

  /* Whisper-style models sometimes invent a phrase for near-silence; treat those as nothing heard. */
  cleanTranscript(text) {
    const words = String(text || '').replace(/\s+/g, ' ').trim().replace(/^["“]|["”]$/g, '');
    if (/^(?:\.+|thanks for watching[.!]?|\[[^\]]*\]|\([^)]*\))$/i.test(words)) return '';
    return words;
  },

  /* Sends one recording to a listening engine and returns the words, trying fallbacks on malformed-request answers. */
  async transcribe(engine, wav, settings, keys, signal, fetcher = fetch) {
    const label = goliathVoices.ears[engine]?.label || 'Listening';
    const attempts = goliathVoices.hearRequests(engine, wav, settings, keys);
    let failure = null;
    for (const attempt of attempts) {
      const init = { ...attempt.init, signal, mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' };
      let response;
      try {
        response = await fetcher(attempt.url, init);
      } catch (error) {
        if (signal?.aborted) throw signal.reason ?? error;
        if (attempt.local && init.targetAddressSpace) {
          delete init.targetAddressSpace;
          try {
            response = await fetcher(attempt.url, init);
          } catch {
            throw new Error('Could not reach the local Whisper server. Check that it is running and allows this page (CORS).');
          }
        } else {
          throw new Error(attempt.local ? 'Could not reach the local Whisper server.' : 'Could not reach ' + label + '. Check the internet connection.');
        }
      }
      if (response.ok) {
        const data = await response.json();
        if (attempt.kind === 'gemini-text') {
          const parts = data?.candidates?.[0]?.content?.parts || [];
          return goliathVoices.cleanTranscript(parts.map((part) => part?.text || '').join(' '));
        }
        return goliathVoices.cleanTranscript(typeof data?.text === 'string' ? data.text : '');
      }
      failure = await goliathVoices.errorText(response, label);
      if (![400, 404, 422].includes(response.status)) break;
    }
    throw new Error((failure || label + ' failed.').replace(' voice failed', ' failed'));
  },

  /* Decides when someone has started and finished speaking, from microphone levels, and keeps the audio. */
  speechGate(rate, { endSilence = 900, waitLimit = 15000, maxLength = 30000 } = {}) {
    const chunks = [];
    let total = 0;
    let floor = 0.004;
    let heard = 0;
    let quiet = 0;
    let started = -1;
    let elapsed = 0;
    let state = 'waiting';
    const preroll = rate * 0.4;
    return {
      get state() { return state; },
      get heard() { return started >= 0; },
      push(samples) {
        if (state === 'done' || state === 'timeout') return state;
        const copy = Float32Array.from(samples);
        chunks.push(copy);
        total += copy.length;
        let sum = 0;
        for (const value of copy) sum += value * value;
        const level = Math.sqrt(sum / Math.max(1, copy.length));
        const ms = (copy.length / rate) * 1000;
        elapsed += ms;
        const threshold = Math.max(0.012, floor * 3);
        if (state === 'waiting') {
          if (level > threshold) heard += ms;
          else {
            heard = Math.max(0, heard - ms / 2);
            floor = floor * 0.9 + level * 0.1;
          }
          if (heard >= 120) {
            state = 'speaking';
            started = Math.max(0, total - copy.length - heard / 1000 * rate - preroll);
          } else if (elapsed >= waitLimit) {
            state = 'timeout';
          } else {
            /* Only the last moment before speech is kept. */
            let kept = 0;
            for (let i = chunks.length - 1; i >= 0; i -= 1) {
              kept += chunks[i].length;
              if (kept > preroll + rate) {
                const drop = chunks.splice(0, i);
                for (const chunk of drop) total -= chunk.length;
                break;
              }
            }
          }
          return state;
        }
        if (level < threshold * 0.7) quiet += ms;
        else quiet = 0;
        if (quiet >= endSilence || (total - started) / rate * 1000 >= maxLength) state = 'done';
        return state;
      },
      level(samples) {
        let sum = 0;
        for (const value of samples) sum += value * value;
        return Math.sqrt(sum / Math.max(1, samples.length));
      },
      /* The speech as 16 kHz mono 16-bit WAV, which every engine accepts. */
      wav(target = 16000) {
        const all = new Float32Array(total);
        let at = 0;
        for (const chunk of chunks) {
          all.set(chunk, at);
          at += chunk.length;
        }
        const from = Math.max(0, Math.floor(started));
        const source = all.subarray(from);
        const step = rate / target;
        const count = Math.floor(source.length / step);
        const pcm = new Uint8Array(count * 2);
        const view = new DataView(pcm.buffer);
        for (let i = 0; i < count; i += 1) {
          const start = Math.floor(i * step);
          const end = Math.max(start + 1, Math.floor((i + 1) * step));
          let sum = 0;
          for (let j = start; j < end && j < source.length; j += 1) sum += source[j];
          const value = Math.max(-1, Math.min(1, sum / (end - start)));
          view.setInt16(i * 2, value < 0 ? value * 0x8000 : value * 0x7fff, true);
        }
        return goliathVoices.wav(pcm, target);
      }
    };
  },

  /* Builds the HTTP requests for one clip, best first. Later entries are fallbacks for older APIs. */
  requests(engine, text, persona, settings, keys) {
    const voice = goliathVoices.voiceFor(engine, persona, settings);
    const json = (body) => JSON.stringify(body);
    if (engine === 'elevenlabs') {
      if (!settings?.elevenKey) throw new Error('Add your ElevenLabs API key under Voice.');
      const url = 'https://api.elevenlabs.io/v1/text-to-speech/' + encodeURIComponent(voice.id) + '?output_format=mp3_44100_128';
      const headers = { 'Content-Type': 'application/json', Accept: 'audio/mpeg', 'xi-api-key': settings.elevenKey };
      return goliathVoices.engines.elevenlabs.models.map((model) => ({
        url,
        init: { method: 'POST', headers, body: json({ text, model_id: model, voice_settings: { stability: 0.4, similarity_boost: 0.8, style: 0.3, use_speaker_boost: true } }) },
        kind: 'audio'
      }));
    }
    if (engine === 'openai') {
      if (!keys?.openai) throw new Error('Add an OpenAI key under Cloud models to use OpenAI voices.');
      const spec = goliathVoices.engines.openai;
      return [{
        url: 'https://api.openai.com/v1/audio/speech',
        init: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + keys.openai },
          body: json({ model: spec.model, voice: voice.id, input: text, instructions: goliathVoices.style, response_format: 'mp3' })
        },
        kind: 'audio'
      }];
    }
    if (engine === 'gemini') {
      if (!keys?.gemini) throw new Error('Add a Gemini key under Cloud models to use Gemini voices.');
      const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + goliathVoices.engines.gemini.model + ':generateContent';
      const headers = { 'Content-Type': 'application/json', 'x-goog-api-key': keys.gemini };
      const body = (styled) => json({
        contents: [{ role: 'user', parts: [styled ? { text, speech_metadata: { style: 'warm, relaxed and conversational' } } : { text }] }],
        generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { voice: voice.id } } }
      });
      return [
        { url, init: { method: 'POST', headers, body: body(true) }, kind: 'gemini' },
        { url, init: { method: 'POST', headers, body: body(false) }, kind: 'gemini' }
      ];
    }
    if (engine === 'local') {
      const local = goliathVoices.localBase(settings?.localUrl);
      return [{
        url: local.base + '/audio/speech',
        init: {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: json({ model: goliathVoices.engines.local.model, voice: voice.id, input: text, response_format: 'mp3', speed: 1 }),
          targetAddressSpace: local.addressSpace
        },
        kind: 'audio',
        local: true
      }];
    }
    throw new Error('This voice engine has no audio clips.');
  },

  /* A WAV header around 16-bit mono PCM, so raw audio can play in an <audio> element. */
  wav(pcm, rate = 24000) {
    const bytes = pcm instanceof Uint8Array ? pcm : new Uint8Array(pcm);
    const out = new Uint8Array(44 + bytes.length);
    const view = new DataView(out.buffer);
    const text = (at, value) => { for (let i = 0; i < value.length; i += 1) out[at + i] = value.charCodeAt(i); };
    text(0, 'RIFF');
    view.setUint32(4, 36 + bytes.length, true);
    text(8, 'WAVE');
    text(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    text(36, 'data');
    view.setUint32(40, bytes.length, true);
    out.set(bytes, 44);
    return out;
  },

  /* Gemini answers with base64 audio inside JSON: WAV, or raw PCM that needs a header. */
  geminiClip(data) {
    const part = (data?.candidates?.[0]?.content?.parts || []).find((item) => item?.inlineData?.data || item?.inline_data?.data);
    const inline = part?.inlineData || part?.inline_data;
    if (!inline) throw new Error('Gemini returned no audio.');
    const binary = atob(inline.data);
    let bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const mime = String(inline.mimeType || inline.mime_type || '').toLowerCase();
    const isWav = binary.slice(0, 4) === 'RIFF';
    if (!isWav) {
      const rate = Number((/rate=(\d+)/.exec(mime) || [])[1]) || 24000;
      bytes = goliathVoices.wav(bytes, rate);
    }
    return new Blob([bytes], { type: 'audio/wav' });
  },

  async errorText(response, label) {
    let detail = '';
    try {
      const data = await response.json();
      const error = data?.error || data?.detail;
      detail = typeof error === 'string' ? error : error?.message || (typeof data?.detail?.message === 'string' ? data.detail.message : '');
    } catch {
      /* The status is enough. */
    }
    if (response.status === 401 || response.status === 403) return label + ' refused the key. Check it under Settings.';
    if (response.status === 429) return label + ' is rate-limiting or out of credit right now.';
    return label + ' voice failed (' + response.status + ')' + (detail ? ': ' + String(detail).slice(0, 160) : '.');
  },

  /* Fetches one spoken clip as a Blob, trying each fallback request when the first is refused as malformed. */
  async clip(engine, text, persona, settings, keys, signal, fetcher = fetch) {
    const label = goliathVoices.engines[engine]?.label || 'Voice';
    const attempts = goliathVoices.requests(engine, text, persona, settings, keys);
    let failure = null;
    for (const attempt of attempts) {
      const init = { ...attempt.init, signal, mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' };
      let response;
      try {
        response = await fetcher(attempt.url, init);
      } catch (error) {
        if (signal?.aborted) throw signal.reason ?? error;
        if (attempt.local && init.targetAddressSpace) {
          delete init.targetAddressSpace;
          try {
            response = await fetcher(attempt.url, init);
          } catch {
            throw new Error('Could not reach the local voice server. Check that it is running and allows this page (CORS).');
          }
        } else {
          throw new Error(attempt.local ? 'Could not reach the local voice server.' : 'Could not reach ' + label + '. Check the internet connection.');
        }
      }
      if (response.ok) {
        if (attempt.kind === 'gemini') return goliathVoices.geminiClip(await response.json());
        const blob = await response.blob();
        if (!blob.size) throw new Error(label + ' returned empty audio.');
        return blob;
      }
      failure = await goliathVoices.errorText(response, label);
      if (![400, 404, 422].includes(response.status)) break;
    }
    throw new Error(failure || label + ' voice failed.');
  },

  /* Splits text for one engine: whole sentences up to its limit, so the voice keeps its intonation. */
  pieces(text, limit = 220) {
    const parts = [];
    let rest = String(text || '').replace(/\s+/g, ' ').trim();
    while (rest.length > limit) {
      const head = rest.slice(0, limit + 1);
      let cut = -1;
      const ends = /[.!?…:;](?=\s)/g;
      let match;
      while ((match = ends.exec(head))) cut = match.index + 1;
      if (cut < limit * 0.4) cut = head.lastIndexOf(' ', limit);
      if (cut <= 0) cut = limit;
      parts.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) parts.push(rest);
    return parts;
  },

  /* Ranks a system voice by how human it tends to sound. Natural, neural and premium voices win. */
  deviceScore(voice, persona) {
    const name = String(voice?.name || '');
    const lang = String(voice?.lang || '');
    if (!/^en(-|_|$)/i.test(lang)) return -Infinity;
    let score = 0;
    if (/natural|neural/i.test(name)) score += 60;
    if (/premium|enhanced|siri/i.test(name)) score += 50;
    if (/online/i.test(name)) score += 15;
    if (/google/i.test(name)) score += 25;
    if (voice.localService === false) score += 5;
    if (/en[-_]US/i.test(lang)) score += 6;
    else if (/en[-_](GB|AU|CA|IE)/i.test(lang)) score += 3;
    if (/compact|espeak|novelty|albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|deranged|hysterical|pipe organ|ralph|fred|junior|kathy|grandma|grandpa|eddy|flo|reed|rocko|sandy|shelley/i.test(name)) score -= 80;
    const male = /\bmale\b|daniel|david|alex\b|aaron|arthur|andrew|brian|christopher|davis|eric|guy|george|james|jason|liam|mark|matthew|oliver|rishi|roger|ryan|steffan|thomas|tony|william/i;
    const female = /female|aria|ava|emma|jenny|joanna|karen|libby|michelle|moira|natasha|samantha|serena|sonia|susan|tessa|victoria|zira|allison|fiona|jane|nancy|sara|kate|ana\b/i;
    const wanted = persona === 'bright' ? female : male;
    const other = persona === 'bright' ? male : female;
    if (wanted.test(name)) score += 20;
    else if (other.test(name)) score -= 20;
    return score;
  },

  bestDeviceVoice(voices, persona) {
    let best = null;
    let top = -Infinity;
    for (const voice of voices || []) {
      const score = goliathVoices.deviceScore(voice, persona);
      if (score > top) {
        top = score;
        best = voice;
      }
    }
    return best;
  }
};
