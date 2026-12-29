import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const context = { URL, navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Chrome)' }, location: { origin: 'https://machine10101-vibes.github.io' } };
vm.runInNewContext(
  readFileSync('adapter.js', 'utf8') + '\n' + readFileSync('local-models.js', 'utf8') +
    '\nthis.modelAdapter = modelAdapter; this.cloudProviders = cloudProviders; this.cloudChoice = cloudChoice;' +
    ' this.anthropicRequestBody = anthropicRequestBody; this.chatRequestBody = chatRequestBody; this.providerName = providerName;' +
    ' this.sortCloudModels = sortCloudModels; this.anthropicHeaders = anthropicHeaders;',
  context
);
const { modelAdapter, cloudProviders, cloudChoice, anthropicRequestBody, chatRequestBody, providerName, sortCloudModels, anthropicHeaders } = context;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const claude = cloudChoice(cloudProviders.anthropic, 'sk-ant-test', 'claude-opus-5-5');
assert(claude.endpoint.cloud && providerName(claude) === 'anthropic', 'Anthropic choices must use the Anthropic format.');
const body = anthropicRequestBody(claude, [
  { role: 'system', content: 'Be brief.' },
  { role: 'assistant', content: 'stray' },
  { role: 'user', content: 'Hi' }
]);
assert(body.system === 'Be brief.', 'System text must move to the system field.');
assert(body.messages.length === 1 && body.messages[0].role === 'user', 'Claude turns must start with the user.');
assert(body.stream && body.max_tokens >= 4096, 'Claude requests must stream with room to answer.');
assert(body.temperature === undefined, 'Claude requests must not send sampling parameters.');
assert(body.fallbacks === 'default', 'Opus 5.5 requests should allow server-side fallbacks.');
assert(anthropicRequestBody(cloudChoice(cloudProviders.anthropic, 'k', 'claude-haiku-4-5'), [{ role: 'user', content: 'x' }]).fallbacks === undefined,
  'Older models must not get the fallbacks field.');
const headers = anthropicHeaders('sk-ant-test');
assert(headers['x-api-key'] === 'sk-ant-test' && headers['anthropic-dangerous-direct-browser-access'] === 'true', 'Browser calls to Claude need the key and the direct-access header.');

const gpt = cloudChoice(cloudProviders.openai, 'sk-test', 'gpt-5');
const gptBody = chatRequestBody(gpt, [{ role: 'user', content: 'Hi' }]);
assert(providerName(gpt) === 'cloud' && gptBody.max_completion_tokens && gptBody.max_tokens === undefined, 'OpenAI requests use max_completion_tokens.');
assert(gptBody.chat_template_kwargs === undefined && gptBody.top_k === undefined, 'Cloud requests must not send the local Qwen sampler.');
const routerBody = chatRequestBody(cloudChoice(cloudProviders.openrouter, 'k', 'anthropic/claude-opus-5-5'), [{ role: 'user', content: 'Hi' }]);
assert(routerBody.max_tokens && routerBody.stream_options?.include_usage, 'OpenRouter requests use max_tokens and report usage.');

const openaiIds = cloudProviders.openai.models({ data: [{ id: 'gpt-5' }, { id: 'text-embedding-3-small' }, { id: 'gpt-4o-realtime-preview' }, { id: 'o3' }, { id: 'dall-e-3' }] });
assert(openaiIds.join() === 'gpt-5,o3', 'OpenAI list should keep chat models only: ' + openaiIds.join());
const geminiIds = cloudProviders.gemini.models({ data: [{ id: 'models/gemini-2.5-flash' }, { id: 'models/text-embedding-004' }, { id: 'models/gemini-embedding-001' }] });
assert(geminiIds.join() === 'gemini-2.5-flash', 'Gemini list should drop the models/ prefix and embeddings.');
const sorted = sortCloudModels(cloudProviders.anthropic, ['claude-haiku-4-5', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5']);
assert(sorted[0] === 'claude-opus-5-5' && sorted.length === 3, 'Preferred Claude models come first, without duplicates.');
const pages = [];
context.fetch = async (url) => {
  pages.push(url);
  return { ok: true, json: async () => pages.length === 1
    ? { data: [{ id: 'claude-opus-5-5' }], has_more: true, last_id: 'cursor&a' }
    : { data: [{ id: 'claude-opus-5-6' }, { id: 'claude-opus-5-5' }], has_more: false } };
};
const catalog = await context.listCloudModels(cloudProviders.anthropic, 'fixture');
assert(catalog.join() === 'claude-opus-5-6,claude-opus-5-5', 'Opus 5.6 should lead only when returned by the API.');
assert(new URL(pages[1]).searchParams.get('after_id') === 'cursor&a', 'The cursor must be encoded as one parameter.');
context.fetch = async () => ({ ok: true, json: async () => ({ data: [], has_more: true, last_id: 'stuck' }) });
let incomplete = false;
try { await context.listCloudModels(cloudProviders.anthropic, 'fixture'); }
catch (error) { incomplete = /incomplete/.test(error.message); }
assert(incomplete, 'A looping cursor should fail without publishing a partial catalog.');

const stream = [
  'event: message_start',
  'data: {"type":"message_start","message":{"usage":{"input_tokens":9,"output_tokens":1}}}',
  'event: content_block_delta',
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"hmm"}}',
  'data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hel"}}',
  'data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"lo"}}',
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":5}}',
  'data: {"type":"message_stop"}',
  ''
].join('\n');
const parsed = modelAdapter.consumeAnthropic('', stream);
assert(parsed.deltas.join('') === 'Hello' && parsed.reasoning.join('') === 'hmm', 'Claude stream text and thinking must stay apart.');
assert(parsed.done && parsed.usage?.completionTokens === 5, 'Claude stream must finish with usage.');
const split = modelAdapter.consumeAnthropic('', 'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"A"}}\ndata: {"type":"con');
assert(split.deltas.join('') === 'A' && split.rest.startsWith('data:'), 'A partial SSE line waits for the next chunk.');
const refused = modelAdapter.consumeAnthropic('', 'data: {"type":"message_delta","delta":{"stop_reason":"refusal"}}\n');
assert(refused.error && refused.error.includes('declined'), 'A refusal must be reported.');
const failed = modelAdapter.consumeAnthropic('', 'data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n');
assert(failed.error === 'Overloaded', 'Stream errors must surface.');

assert(modelAdapter.mapCloudHttpError(401, '', 'OpenAI').includes('rejected the API key'), '401 names the key.');
assert(modelAdapter.mapCloudHttpError(429, 'insufficient_quota', 'OpenAI').includes('out of credit'), 'Quota errors name credit.');
assert(modelAdapter.mapCloudHttpError(429, 'rate_limit_exceeded', 'OpenAI').includes('rate-limited'), '429 is a rate limit.');
assert(modelAdapter.mapCloudHttpError(529, 'overloaded_error', 'Anthropic').includes('overloaded'), '529 is overloaded.');
assert(modelAdapter.mapCloudHttpError(400, 'invalid_request_error · bad thing', 'Anthropic').includes('bad thing'), '400 shows the provider detail.');

console.log('Cloud model checks passed.');
