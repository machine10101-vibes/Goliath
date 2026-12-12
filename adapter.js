const modelAdapter = {
  capabilities: {
    ollama: {
      label: 'Ollama',
      stream: true,
      system: true,
      tools: false,
      images: false,
      attachments: false,
      unsupported: 'Tool calls, images, and file attachments are rejected. Local chat does not run apps or devices.'
    },
    openai: {
      label: 'OpenAI-compatible',
      stream: true,
      system: true,
      tools: false,
      images: false,
      attachments: false,
      unsupported: 'Tool calls, images, and file attachments are rejected. Local chat does not run apps or devices.'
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
      tools: false,
      images: false,
      attachments: false,
      unsupported: 'Prompts go to the provider you chose and use your API key. Tool calls, images, and file attachments are rejected.'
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

  /* Anthropic Messages API stream: named SSE events with JSON payloads. */
  consumeAnthropic(buffer, chunk) {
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
      if (data.type === 'content_block_delta') {
        if (data.delta?.type === 'text_delta' && data.delta.text) result.deltas.push(data.delta.text);
        else if (data.delta?.type === 'thinking_delta' && data.delta.thinking) result.reasoning.push(data.delta.thinking);
      }
      if (data.type === 'message_delta') {
        if (data.usage) {
          result.usage = {
            promptTokens: Number(data.usage.input_tokens) || result.usage?.promptTokens || 0,
            completionTokens: Number(data.usage.output_tokens) || 0
          };
        }
        if (data.delta?.stop_reason === 'refusal') {
          result.error = 'Claude declined this request.';
          return result;
        }
        if (data.delta?.stop_reason === 'tool_use') {
          result.error = 'This adapter does not run tool calls. Use a chat model without tools.';
          return result;
        }
      }
      if (data.type === 'message_stop') result.done = true;
    }
    return result;
  },

  consumeOllama(buffer, chunk) {
    return consumeJsonLines(buffer, chunk, (data, result) => {
      if (data.error) result.error = String(data.error);
      if (Array.isArray(data.message?.tool_calls) && data.message.tool_calls.length) {
        result.error = 'This adapter does not run tool calls. Use a chat model without tools.';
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

  consumeOpenAI(buffer, chunk) {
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
        result.error = 'This adapter does not run tool calls. Use a chat model without tools.';
        continue;
      }
      const deltaText = choice?.delta?.content;
      const thinking = choice?.delta?.reasoning_content;
      if (typeof deltaText === 'string' && deltaText) result.deltas.push(deltaText);
      else if (typeof thinking === 'string' && thinking) result.reasoning.push(thinking);
      if (choice?.finish_reason) result.done = true;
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
