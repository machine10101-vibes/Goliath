import { readFileSync } from 'node:fs';
import vm from 'node:vm';

/* Runs chat with MCP tools against stubbed servers: one MCP server, then a model in each wire format. */

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const store = new Map();
const context = {
  URL,
  Response,
  Headers,
  TextDecoder,
  TextEncoder,
  AbortSignal,
  setTimeout,
  clearTimeout,
  console,
  navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Chrome)' },
  location: { href: 'https://machine10101-vibes.github.io/Goliath/', origin: 'https://machine10101-vibes.github.io' },
  localStorage: {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value))
  },
  fetch: async () => { throw new Error('fetch was not stubbed'); }
};
vm.runInNewContext(readFileSync('adapter.js', 'utf8') + '\nthis.modelAdapter = modelAdapter; this.goliathMcp = goliathMcp;', context);
vm.runInNewContext(
  readFileSync('local-models.js', 'utf8') + '\nthis.generateLocalReply = generateLocalReply; this.modelProviders = modelProviders; this.cloudProviders = cloudProviders; this.cloudChoice = cloudChoice;',
  context
);
const { goliathMcp } = context;

store.set('goliath.mcp', JSON.stringify([{ id: '1', name: 'Notes', url: 'https://mcp.example/mcp', token: 'secret', detail: '' }]));

const mcpLog = [];
function mcpServer(url, options) {
  const body = JSON.parse(options.body);
  mcpLog.push({ method: body.method, headers: options.headers, body });
  assert(options.headers.Authorization === 'Bearer secret', 'The saved MCP token should be sent.');
  if (body.method === 'initialize') {
    return new Response(JSON.stringify({
      jsonrpc: '2.0',
      id: body.id,
      result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'notes-server' } }
    }), { headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'abc' } });
  }
  assert(options.headers['Mcp-Session-Id'] === 'abc', 'Calls after initialize should carry the session id.');
  assert(options.headers['MCP-Protocol-Version'] === '2025-06-18', 'Calls after initialize should carry the protocol version.');
  if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
  if (body.method === 'tools/list') {
    return new Response(JSON.stringify({
      jsonrpc: '2.0',
      id: body.id,
      result: { tools: [{ name: 'read note', description: 'Read a note by title', inputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] } }] }
    }), { headers: { 'Content-Type': 'application/json' } });
  }
  if (body.method === 'tools/call') {
    assert(body.params.name === 'read note' && body.params.arguments.title === 'groceries', 'tools/call should get the original tool name and arguments.');
    /* Answer as an event stream, as many servers do. */
    const event = 'event: message\ndata: ' + JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'milk, eggs' }] } }) + '\n\n';
    return new Response(event, { headers: { 'Content-Type': 'text/event-stream' } });
  }
  throw new Error('Unexpected MCP method ' + body.method);
}

function sse(lines) {
  return new Response(lines.join(''), { headers: { 'Content-Type': 'text/event-stream' } });
}

store.set('goliath.mcp.auto', '1');
context.fetch = async (url, options) => mcpServer(String(url), options);
const checkText = await goliathMcp.check(goliathMcp.servers()[0]).catch((error) => error.message);
assert(checkText === 'Connected · notes-server · 1 tool', 'Check should list the server tools. Got: ' + checkText);

async function run(label, model, answerFor) {
  goliathMcp.reset();
  const requests = [];
  context.fetch = async (url, options) => {
    const target = String(url);
    if (target.startsWith('https://mcp.example')) return mcpServer(target, options);
    const body = JSON.parse(options.body);
    requests.push(body);
    return answerFor(requests.length, body);
  };
  let last = '';
  const reply = await context.generateLocalReply(model, [{ role: 'user', content: 'What is on my grocery note?' }], new AbortController().signal, (partial) => {
    last = partial;
  }, {});
  assert(requests.length === 2, label + ': the model should be asked twice, before and after the tool.');
  assert(/Used \*\*Notes › read note\*\*/.test(reply), label + ': the reply should show the tool that ran. Got: ' + reply);
  assert(/milk and eggs/.test(reply) && last.includes('milk and eggs'), label + ': the final answer should follow the tool result.');
  return requests;
}

/* OpenAI format (cloud providers, LM Studio). */
context.fetch = mcpServer;
const openaiModel = context.cloudChoice(context.cloudProviders.openai, 'sk-test', 'gpt-5');
const openaiRequests = await run('OpenAI', openaiModel, (n) => n === 1
  ? sse([
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"Notes__read_note","arguments":""}}]}}]}\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"title\\":"}}]}}]}\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"groceries\\"}"}}]}}]}\n',
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n',
    'data: [DONE]\n'
  ])
  : sse(['data: {"choices":[{"delta":{"content":"You need milk and eggs."}}]}\n', 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n', 'data: [DONE]\n']));
assert(openaiRequests[0].tools[0].function.name === 'Notes__read_note', 'OpenAI: tools should be offered with safe names.');
const toolMessage = openaiRequests[1].messages.at(-1);
assert(toolMessage.role === 'tool' && toolMessage.tool_call_id === 'call_1' && toolMessage.content === 'milk, eggs', 'OpenAI: the tool result should go back as a tool message.');
assert(openaiRequests[1].messages.at(-2).tool_calls[0].function.arguments === '{"title":"groceries"}', 'OpenAI: the assistant tool call should be sent back.');

/* Anthropic Messages format, with a thinking block that must be sent back unchanged. */
const claude = context.cloudChoice(context.cloudProviders.anthropic, 'sk-ant-test', 'claude-opus-5-5');
// The server may ignore stream:true and return plain JSON, including a full tool turn.
const noteCall = { id: 'call_json', function: { name: 'Notes__read_note', arguments: '{"title":"groceries"}' } };
const full = await run('OpenAI JSON', openaiModel, (n) => Response.json({ choices: [n === 1
  ? { message: { tool_calls: [noteCall] }, finish_reason: 'tool_calls' }
  : { message: { content: '<think>private</think>You need milk and eggs.' }, finish_reason: 'stop' }] }));
assert(full[1].messages.at(-1).tool_call_id === noteCall.id, 'The complete JSON reply should retain the tool id.');
const blocks = await run('Claude JSON', claude, (n) => Response.json(n === 1
  ? { content: [{ type: 'tool_use', id: 'block_1', name: 'Notes__read_note', input: { title: 'groceries' } }], stop_reason: 'tool_use' }
  : { content: [{ type: 'text', text: 'You need milk and eggs.' }], stop_reason: 'end_turn' }));
assert(blocks[1].messages.at(-2).content[0].input.title === 'groceries', 'Claude JSON tool inputs must round-trip.');

// Even valid arguments must never run if the stream ends early or the output limit was hit.
for (const reason of [null, 'length', 'content_filter']) {
  const count = mcpLog.filter((entry) => entry.method === 'tools/call').length;
  goliathMcp.reset();
  context.fetch = async (url, options) => String(url).startsWith('https://mcp.example') ? mcpServer(String(url), options)
    : sse(['data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [noteCall] }, finish_reason: reason }] }) + '\n']);
  let failure;
  try {
    await context.generateLocalReply(openaiModel, [{ role: 'user', content: 'check' }], new AbortController().signal, () => {}, {});
  } catch (error) { failure = error; }
  assert(/before the reply finished|ran out of room|content filter/.test(failure?.message), 'An interrupted call should fail explicitly.');
  assert(count === mcpLog.filter((entry) => entry.method === 'tools/call').length, 'An interrupted call must not execute.');
}

const claudeRequests = await run('Anthropic', claude, (n) => n === 1
  ? sse([
    'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":20}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig-1"}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Checking the note."}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"toolu_1","name":"Notes__read_note","input":{}}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"title\\": \\"gro"}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"ceries\\"}"}}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":30}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n'
  ])
  : sse([
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"You need milk and eggs."}}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":8}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n'
  ]));
assert(claudeRequests[0].tools[0].input_schema.type === 'object' && claudeRequests[0].tools[0].eager_input_streaming === true, 'Anthropic: tools should use input_schema.');
const sentBack = claudeRequests[1].messages[1];
assert(sentBack.role === 'assistant' && sentBack.content[0].type === 'thinking' && sentBack.content[0].signature === 'sig-1', 'Anthropic: the thinking block should be sent back unchanged.');
assert(sentBack.content[2].type === 'tool_use' && sentBack.content[2].input.title === 'groceries' && !('partial' in sentBack.content[2]), 'Anthropic: the tool_use block should carry parsed input.');
const result = claudeRequests[1].messages[2].content[0];
assert(result.type === 'tool_result' && result.tool_use_id === 'toolu_1' && result.content === 'milk, eggs', 'Anthropic: the tool result should follow in a user turn.');

/* Ollama: whole tool calls in NDJSON; a model without tool support is retried without tools. */
const ollamaModel = { id: 'qwen3', endpoint: { token: '', addressSpace: 'loopback', base: 'http://127.0.0.1:11434', provider: context.modelProviders.ollama } };
const ollamaRequests = await run('Ollama', ollamaModel, (n) => n === 1
  ? new Response('{"message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"Notes__read_note","arguments":{"title":"groceries"}}}]},"done":false}\n{"message":{"content":""},"done":true}\n')
  : new Response('{"message":{"content":"You need milk and eggs."},"done":false}\n{"message":{"content":""},"done":true,"eval_count":5}\n'));
assert(ollamaRequests[1].messages.at(-1).role === 'tool' && ollamaRequests[1].messages.at(-1).tool_name === 'Notes__read_note', 'Ollama: the tool result should name the tool.');

goliathMcp.reset();
let attempts = 0;
context.fetch = async (url, options) => {
  if (String(url).startsWith('https://mcp.example')) return mcpServer(String(url), options);
  attempts += 1;
  const body = JSON.parse(options.body);
  if (body.tools) return new Response('{"error":"llama3 does not support tools"}', { status: 400 });
  return new Response('{"message":{"content":"Hello."},"done":true}\n');
};
const info = {};
const plain = await context.generateLocalReply(ollamaModel, [{ role: 'user', content: 'hi' }], new AbortController().signal, () => {}, info);
assert(plain === 'Hello.' && attempts === 2 && /does not support tools/.test(info.toolNote), 'A model without tools should still answer, with a note.');

/* Phone engines are never offered tools. */
goliathMcp.reset();
context.fetch = async (url, options) => {
  assert(!String(url).startsWith('https://mcp.example'), 'The phone engine should not list MCP tools.');
  assert(!JSON.parse(options.body).tools, 'The phone engine should not be sent tools.');
  return sse(['data: {"choices":[{"delta":{"content":"Hi"}}]}\n', 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n', 'data: [DONE]\n']);
};
const phone = { id: 'qwen.gguf', endpoint: { token: '', addressSpace: 'loopback', base: 'http://127.0.0.1:8080', provider: context.modelProviders.goliath } };
assert(await context.generateLocalReply(phone, [{ role: 'user', content: 'hi' }], new AbortController().signal, () => {}, {}) === 'Hi', 'The phone engine should answer without tools.');

/* With auto-approve off, a tool runs only after the user allows it, and a denial is sent back to the model. */
store.set('goliath.mcp.auto', '0');
for (const allow of [true, false]) {
  goliathMcp.reset();
  const asked = [];
  const sent = [];
  let called = false;
  context.fetch = async (url, options) => {
    if (String(url).startsWith('https://mcp.example')) {
      if (JSON.parse(options.body).method === 'tools/call') called = true;
      return mcpServer(String(url), options);
    }
    const body = JSON.parse(options.body);
    sent.push(body);
    return sent.length === 1
      ? sse(['data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"Notes__read_note","arguments":"{\\"title\\":\\"groceries\\"}"}}]},"finish_reason":"tool_calls"}]}\n', 'data: [DONE]\n'])
      : sse(['data: {"choices":[{"delta":{"content":"Done."},"finish_reason":"stop"}]}\n', 'data: [DONE]\n']);
  };
  const reply = await context.generateLocalReply(openaiModel, [{ role: 'user', content: 'note?' }], new AbortController().signal, () => {}, {
    approve: async (request) => {
      asked.push(request);
      return allow;
    }
  });
  assert(asked.length === 1 && asked[0].label === 'Notes › read note' && asked[0].args.title === 'groceries', 'The user should be asked once, with the tool and its input.');
  assert(called === allow, allow ? 'An allowed tool should run.' : 'A denied tool must not run.');
  if (!allow) {
    assert(/^> Declined \*\*Notes › read note\*\*/.test(reply), 'A denied tool should show as declined. Got: ' + reply);
    assert(/declined/.test(sent[1].messages.at(-1).content), 'The model should be told the user declined.');
  }
}

/* Without a way to ask, a tool never runs on its own. */
goliathMcp.reset();
let ranUnasked = false;
context.fetch = async (url, options) => {
  if (String(url).startsWith('https://mcp.example')) {
    if (JSON.parse(options.body).method === 'tools/call') ranUnasked = true;
    return mcpServer(String(url), options);
  }
  const first = !JSON.parse(options.body).messages.some((item) => item.role === 'tool');
  return first
    ? sse(['data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c","function":{"name":"Notes__read_note","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n'])
    : sse(['data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n']);
};
await context.generateLocalReply(openaiModel, [{ role: 'user', content: 'x' }], new AbortController().signal, () => {}, {});
assert(!ranUnasked, 'A tool must not run without approval.');

assert(goliathMcp.toolName('My Files!', 'read/file', new Set()) === 'My_Files__read_file', 'Tool names should be made safe for every provider.');

console.log('MCP tool checks passed.');
