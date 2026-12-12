import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const context = {};
vm.runInNewContext(readFileSync('adapter.js', 'utf8') + '\nthis.modelAdapter = modelAdapter;', context);
const { modelAdapter } = context;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

assert(modelAdapter.capabilities.ollama.stream && modelAdapter.capabilities.ollama.tools, 'Ollama must stream and offer MCP tools.');
assert(modelAdapter.capabilities.openai.unsupported.includes('attachments'), 'OpenAI adapter must document unsupported attachments.');

const messages = modelAdapter.normalizeMessages([
  { role: 'system', content: 'Be brief.' },
  { role: 'user', content: 'Hello' },
  { role: 'assistant', content: 'Hi' },
  { role: 'user', content: '   ' }
]);
assert(messages.length === 3 && messages[0].role === 'system', 'Normalize should keep system/user/assistant text and drop empty users.');

let failed = false;
try {
  modelAdapter.normalizeMessages([{ role: 'user', content: 'x', tool_calls: [{}] }]);
} catch {
  failed = true;
}
assert(failed, 'Tool calls must be rejected before execution.');

failed = false;
try {
  modelAdapter.normalizeMessages([{ role: 'user', content: 'x', images: ['data'] }]);
} catch {
  failed = true;
}
assert(failed, 'Images must be rejected before execution.');

failed = false;
try {
  modelAdapter.normalizeMessages([{ role: 'user', content: 'x', attachments: [{}] }]);
} catch {
  failed = true;
}
assert(failed, 'Attachments must be rejected before execution.');

assert(modelAdapter.capabilities.pocketpal.stream && !modelAdapter.capabilities.pocketpal.tools, 'PocketPal must stream text and reject tools.');
assert(modelAdapter.capabilities.goliath.stream && !modelAdapter.capabilities.goliath.tools, 'The on-device Goliath adapter must stream text and reject tools.');
assert(modelAdapter.mapHttpError(429).includes('rate-limited'), '429 should be an explicit rate-limit error.');
assert(modelAdapter.mapHttpError(503, 'no_model').includes('loaded'), '503 no_model should tell the operator to load a chat model.');
assert(modelAdapter.mapHttpError(403, 'web_apps_off').includes('Allow web apps'), '403 web_apps_off should name the PocketPal switch.');

const ollama = modelAdapter.consumeOllama('', '{"message":{"content":"Hel"},"done":false}\n{"message":{"content":"lo"},"done":true,"prompt_eval_count":12,"eval_count":4}\n');
assert(ollama.deltas.join('') === 'Hello' && ollama.done, 'Ollama NDJSON should concatenate deltas.');
assert(ollama.usage?.promptTokens === 12 && ollama.usage?.completionTokens === 4, 'Ollama done payload should normalize usage.');

const tools = modelAdapter.consumeOllama('', '{"message":{"content":"","tool_calls":[{"function":{"name":"x"}}]},"done":false}\n');
assert(tools.error && tools.error.includes('tool calls'), 'Ollama tool_calls without a collector must be an explicit unsupported error.');
const ollamaCalls = { list: [] };
const collected = modelAdapter.consumeOllama('', '{"message":{"content":"","tool_calls":[{"function":{"name":"x","arguments":{"a":1}}}]},"done":false}\n', ollamaCalls);
assert(!collected.error && ollamaCalls.list[0].name === 'x' && ollamaCalls.list[0].args.a === 1, 'Ollama tool_calls should be collected when tools were offered.');

const openai = modelAdapter.consumeOpenAI('', 'data: {"choices":[{"delta":{"content":"Hi"}}]}\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":8,"completion_tokens":2}}\ndata: [DONE]\n');
assert(openai.deltas.join('') === 'Hi' && openai.done, 'OpenAI SSE should read delta content and [DONE].');
assert(openai.usage?.promptTokens === 8 && openai.usage?.completionTokens === 2, 'OpenAI usage should be normalized.');

const openaiTools = modelAdapter.consumeOpenAI('', 'data: {"choices":[{"delta":{"tool_calls":[{"index":0}]}}]}\n');
assert(openaiTools.error && openaiTools.error.includes('tool calls'), 'OpenAI tool_calls without a collector must be rejected.');
const openaiCalls = { list: [] };
modelAdapter.consumeOpenAI('', 'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"x","arguments":"{\\"a\\":"}}]}}]}\ndata: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"1}"}}]},"finish_reason":"tool_calls"}]}\n', openaiCalls);
const parsedCalls = modelAdapter.openaiCalls(openaiCalls);
assert(parsedCalls[0].id === 'c1' && parsedCalls[0].args.a === 1 && openaiCalls.stop === 'tool_calls', 'OpenAI tool call pieces should be joined and parsed.');
const broken = modelAdapter.openaiCalls({ list: [{ id: 'c2', name: 'x', partial: '{"a":' }] });
assert(broken[0].invalid === '{"a":', 'Unparseable tool input should be flagged, not run.');

const reasoning = modelAdapter.consumeOpenAI('', 'data: {"choices":[{"delta":{"reasoning_content":"plan"}}]}\ndata: [DONE]\n');
assert(reasoning.reasoning.join('') === 'plan' && !reasoning.deltas.length, 'OpenAI streams should keep reasoning_content apart from the answer.');

assert(modelAdapter.visibleAnswer('<think>The user wants me to continue the conversation.</think>\n20') === '\n20', 'A closed think block should leave the answer.');
assert(modelAdapter.visibleAnswer('20<think>still thinking') === '20', 'An unclosed think block should not be shown.');
assert(modelAdapter.visibleAnswer('10 + 10 = 20') === '10 + 10 = 20', 'A plain answer should stay intact.');
assert(modelAdapter.mapHttpError(400, 'the request exceeds the available context size').includes('new thread'), 'A context overflow should tell the operator to start a new thread.');
assert(!modelAdapter.mapHttpError(503).includes('PocketPal'), 'A plain 503 should not blame PocketPal.');

console.log('Adapter checks passed.');
