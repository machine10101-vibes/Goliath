import { readFileSync } from 'node:fs';
import vm from 'node:vm';

/* Runs the agent harness against a stubbed MCP server and a stubbed OpenAI-format model. */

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
  DOMException,
  setTimeout,
  clearTimeout,
  console,
  navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Chrome)' },
  location: { href: 'https://machine10101-vibes.github.io/Goliath/', origin: 'https://machine10101-vibes.github.io' },
  localStorage: {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key)
  },
  fetch: async () => { throw new Error('fetch was not stubbed'); }
};
vm.runInNewContext(readFileSync('adapter.js', 'utf8') + '\nthis.modelAdapter = modelAdapter; this.goliathMcp = goliathMcp;', context);
vm.runInNewContext(
  readFileSync('local-models.js', 'utf8') + '\nthis.generateLocalReply = generateLocalReply; this.cloudProviders = cloudProviders; this.cloudChoice = cloudChoice; this.goliathAgents = goliathAgents;',
  context
);
const { goliathMcp, goliathAgents } = context;

/* Profiles are cleaned when saved and read back. */
const saved = goliathAgents.save([
  { id: 'a1', name: '  Researcher ', instructions: 'Find facts.', tools: 'pick', servers: ['s1'], steps: 99, autoRun: true },
  { id: 'a2', name: '', instructions: 'no name' },
  { id: 'a3', name: 'Writer', tools: 'weird', steps: 'x', model: 'cloud:anthropic:claude-opus-5-5' }
]);
assert(saved.length === 2, 'An agent without a name should be dropped.');
assert(saved[0].name === 'Researcher' && saved[0].steps === 30, 'Names are trimmed and steps are capped at 30.');
assert(saved[1].tools === 'all' && saved[1].steps === 12, 'Unknown tools fall back to all, and bad steps to 12.');
assert(goliathAgents.active() === null, 'No agent is active at first.');
goliathAgents.active('a1');
assert(goliathAgents.active().id === 'a1', 'The chosen agent becomes active.');
goliathAgents.active('');
assert(goliathAgents.active() === null, 'Choosing no agent clears it.');
assert(goliathAgents.model(saved[1]) === null, 'A pinned cloud model needs its key.');
store.set('goliath.cloud', JSON.stringify({ keys: { anthropic: 'sk-ant' }, models: { anthropic: ['claude-opus-5-5'] } }));
const pinned = goliathAgents.model(saved[1]);
assert(pinned && pinned.id === 'claude-opus-5-5' && pinned.endpoint.token === 'sk-ant', 'A pinned cloud model is built from the saved key.');

/* Two MCP servers; the agent may use only the first. */
store.set('goliath.mcp', JSON.stringify([
  { id: 's1', name: 'Notes', url: 'https://notes.example/mcp', token: '', detail: '' },
  { id: 's2', name: 'Shell', url: 'https://shell.example/mcp', token: '', detail: '' }
]));
store.set('goliath.mcp.auto', '0');
const toolCalls = [];
const probed = new Set();
function mcpServer(url, options) {
  probed.add(url);
  const body = JSON.parse(options.body);
  const name = url.includes('notes') ? 'read note' : 'run command';
  if (body.method === 'initialize') {
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name } } }), { headers: { 'Content-Type': 'application/json' } });
  }
  if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
  if (body.method === 'tools/list') {
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name, description: name, inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }] } }), { headers: { 'Content-Type': 'application/json' } });
  }
  if (body.method === 'tools/call') {
    toolCalls.push(body.params.name);
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'milk, eggs' }] } }), { headers: { 'Content-Type': 'application/json' } });
  }
  throw new Error('Unexpected MCP method ' + body.method);
}
function sse(lines) {
  return new Response(lines.join(''), { headers: { 'Content-Type': 'text/event-stream' } });
}
function toolCall(id, name, args) {
  return sse([
    'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }] }) + '\n',
    'data: [DONE]\n'
  ]);
}

const model = context.cloudChoice(context.cloudProviders.openai, 'sk-test', 'gpt-5');
const agent = goliathAgents.get('a1');
const requests = [];
context.fetch = async (url, options) => {
  const target = String(url);
  if (target.includes('.example/mcp')) return mcpServer(target, options);
  const body = JSON.parse(options.body);
  requests.push(body);
  if (requests.length === 1) return toolCall('c1', 'update_plan', { steps: [{ title: 'Read the note', status: 'running' }, { title: 'Report', status: 'pending' }] });
  if (requests.length === 2) return toolCall('c2', 'Notes__read_note', { q: 'groceries' });
  if (requests.length === 3) return toolCall('c3', 'update_plan', { steps: [{ title: 'Read the note', status: 'done' }, { title: 'Report', status: 'done' }] });
  return sse(['data: {"choices":[{"delta":{"content":"You need milk and eggs."},"finish_reason":"stop"}]}\n', 'data: [DONE]\n']);
};
const steps = [];
const plans = [];
const info = {
  agent,
  onStep: (progress) => steps.push(progress),
  onPlan: (plan) => plans.push(plan),
  approve: async () => { throw new Error('An agent with autoRun should not ask.'); }
};
const reply = await context.generateLocalReply(model, [{ role: 'system', content: 'Project rules.' }, { role: 'user', content: 'What is on my grocery note?' }], new AbortController().signal, () => {}, info);

assert(probed.size === 1 && probed.has('https://notes.example/mcp'), 'Discovery must skip excluded servers.');
const offered = requests[0].tools.map((tool) => tool.function.name);
assert(offered.includes('update_plan') && offered.includes('Notes__read_note'), 'The agent gets the plan tool and its own server. Got: ' + offered);
assert(!offered.some((name) => name.startsWith('Shell')), 'Servers the agent was not given are left out.');
const system = requests[0].messages[0];
assert(system.role === 'system' && system.content.startsWith('You are Researcher') && system.content.includes('Find facts.') && system.content.endsWith('Project rules.'), 'The harness prompt, agent instructions and project rules make one system message.');
assert(system.content.includes('at most 30 steps'), 'The prompt names the step budget.');
assert(toolCalls.length === 1 && toolCalls[0] === 'read note', 'Only the allowed MCP tool ran, without asking.');
assert(steps.length === 4 && steps[3].step === 4 && info.steps === 4, 'Each round is reported as a step.');
assert(plans.length === 2 && plans[1].every((step) => step.status === 'done'), 'Plan updates are reported.');
assert(reply.startsWith('**Plan**') && reply.includes('✓ Read the note') && /Used \*\*Notes › read note\*\*/.test(reply) && reply.endsWith('You need milk and eggs.'), 'The reply shows the plan, the tool that ran and the answer. Got: ' + reply);
assert(!/Used \*\*Plan\*\*/.test(reply), 'Plan updates do not show as tool calls.');

/* The step budget ends the loop: on the last step the model must answer in words. */
goliathAgents.save([{ id: 'b1', name: 'Looper', tools: 'none', steps: 2 }]);
let rounds = 0;
context.fetch = async (url, options) => {
  assert(!String(url).includes('.example/mcp'), 'An agent with no MCP tools does not list servers.');
  const body = JSON.parse(options.body);
  rounds += 1;
  assert(body.tools.length === 1 && body.tools[0].function.name === 'update_plan', 'An agent with no MCP tools still gets the plan tool.');
  if (body.tool_choice === 'none') return sse(['data: {"choices":[{"delta":{"content":"Stopped at the step limit."},"finish_reason":"stop"}]}\n', 'data: [DONE]\n']);
  return toolCall('p' + rounds, 'update_plan', { steps: [{ title: 'Loop', status: 'running' }] });
};
goliathMcp.reset();
const capped = await context.generateLocalReply(model, [{ role: 'user', content: 'loop' }], new AbortController().signal, () => {}, { agent: goliathAgents.get('b1') });
assert(rounds === 3 && capped.endsWith('Stopped at the step limit.'), 'Two steps, then a final answer. Rounds: ' + rounds);

/* Plain chat is unchanged: no plan tool, no agent prompt. */
context.fetch = async (url, options) => {
  if (String(url).includes('.example/mcp')) return mcpServer(String(url), options);
  const body = JSON.parse(options.body);
  assert(!body.tools.some((tool) => tool.function.name === 'update_plan'), 'Plain chat does not get the plan tool.');
  assert(body.messages[0].role === 'user', 'Plain chat gets no agent prompt.');
  return sse(['data: {"choices":[{"delta":{"content":"Hi."},"finish_reason":"stop"}]}\n', 'data: [DONE]\n']);
};
goliathMcp.reset();
assert(await context.generateLocalReply(model, [{ role: 'user', content: 'hi' }], new AbortController().signal, () => {}, {}) === 'Hi.', 'Plain chat answers.');

/* A connected account must not send repository files through the no-tools fallback. */
let reads = 0;
context.goliathGitHub = {
  connected: () => true,
  tools: () => [],
  editContext: async () => { reads++; return 'private repository text'; },
  note: () => 'GitHub fallback'
};
context.fetch = async (url, options) => {
  if (String(url).includes('.example/mcp')) return mcpServer(String(url), options);
  assert(!options.body.includes('GitHub fallback'), 'Excluded GitHub context reached a model.');
  return sse(['data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n', 'data: [DONE]\n']);
};
for (const profile of [agent, goliathAgents.get('b1')]) {
  await context.generateLocalReply(model, [{ role: 'user', content: 'Review the project.' }], new AbortController().signal, () => {}, { agent: profile });
}
assert(reads === 0, 'GitHub should never be contacted when the agent excludes it.');
console.log('Agent harness checks passed.');
