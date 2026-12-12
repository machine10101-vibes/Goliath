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
  storageKey: 'goliath.mcp',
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
  autoKey: 'goliath.mcp.auto',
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

  /* Every tool from every saved server, listed at most every five minutes. */
  async tools(signal) {
    const servers = goliathMcp.servers();
    const key = JSON.stringify(servers.map((server) => [server.url, server.token]));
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
