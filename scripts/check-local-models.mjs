import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const context = {
  URL,
  navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Chrome)' },
  location: { href: 'https://machine10101-vibes.github.io/Goliath/', origin: 'https://machine10101-vibes.github.io' },
  Request: class {
    constructor(url, options = {}) {
      this.url = url;
      this.targetAddressSpace = options.targetAddressSpace || 'loopback';
    }
    toString() {
      return String(this.url);
    }
  },
  modelAdapter: { mapHttpError: () => '' },
  fetch() {
    throw new Error('fetch should not run in this check');
  }
};
vm.runInNewContext(
  readFileSync('local-models.js', 'utf8') + '\nthis.readPhoneEndpoint = readPhoneEndpoint; this.modelProviders = modelProviders; this.thisDeviceTargets = thisDeviceTargets; this.discoverThisDevice = discoverThisDevice; this.discoveryMessage = discoveryMessage; this.explainUnreachable = explainUnreachable; this.findSteps = findSteps;',
  context
);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const endpoint = context.readPhoneEndpoint('192.168.1.42', '8080', 'secret');
assert(endpoint.base === 'http://192.168.1.42:8080', 'IP and port should become a PocketPal /v1 base URL');
assert(endpoint.token === 'secret', 'API key should be kept for the phone request');
assert(endpoint.addressSpace === 'local', 'Phone addresses are private LAN, not loopback');
assert(endpoint.provider === context.modelProviders.pocketpal, 'Phone pairing uses the PocketPal adapter');

const fromUrl = context.readPhoneEndpoint('http://10.0.0.8:8080/v1', '9999', '');
assert(fromUrl.base === 'http://10.0.0.8:8080', 'A PocketPal URL should ignore the separate port field');

let failed = false;
try {
  context.readPhoneEndpoint('8.8.8.8', '8080', '');
} catch {
  failed = true;
}
assert(failed, 'Public IPv4 addresses must be rejected');

failed = false;
try {
  context.readPhoneEndpoint('192.168.1.42', '80', '');
} catch {
  failed = true;
}
assert(failed, 'Privileged ports must be rejected');

const targets = context.thisDeviceTargets();
assert(targets.some((target) => target.url.includes('127.0.0.1:11434')), 'Desktop scan should include Ollama on this device.');
assert(targets.some((target) => target.url.includes('127.0.0.1:1234')), 'Desktop scan should include LM Studio on this device.');
assert(targets.some((target) => target.url.includes('127.0.0.1:8080')), 'Scan should include PocketPal on this device.');
assert(targets[0].key === 'ollama', 'On a computer, Ollama should be probed first.');

context.navigator.userAgent = 'Mozilla/5.0 (Linux; Android 14; NX769J)';
assert(context.thisDeviceTargets()[0].key === 'pocketpal', 'On a phone, PocketPal on this device should be probed first.');

context.fetch = async (url) => {
  const href = typeof url === 'string' ? url : String(url.url || url);
  if (href.includes(':11434/api/tags')) {
    return { ok: true, status: 200, json: async () => ({ models: [{ name: 'llama3.2' }] }) };
  }
  if (href.includes(':8080/v1/models')) {
    return { ok: true, status: 200, json: async () => ({ data: [{ id: 'qwen3.5:4b' }] }) };
  }
  if (href.includes(':1234/v1/models')) {
    return { ok: true, status: 200, json: async () => ({ data: [] }) };
  }
  throw new Error('unexpected ' + href);
};

const found = await context.discoverThisDevice('', { aborted: false });
assert(found.choices.some((choice) => choice.id === 'llama3.2' && choice.source === 'Ollama'), 'Scan should list Ollama models on this device.');
assert(found.choices.some((choice) => choice.id === 'qwen3.5:4b' && choice.source === 'PocketPal'), 'Scan should list PocketPal models on this device.');
assert(context.discoveryMessage(found).includes('2 models'), 'Several hits should ask the operator to choose.');

const empty = { hits: found.hits.map((hit) => ({ ...hit, ids: [], error: 'No answer from Ollama at 127.0.0.1:11434. Start Ollama on this computer.' })), choices: [] };
assert(context.discoveryMessage(empty, 'denied').includes('Find again'), 'A blocked loopback permission should tell the operator to try Find again.');
assert(context.findSteps().length === 1, 'Find on the web should stay to one step.');
assert(context.findSteps()[0].includes('Ollama'), 'The web step should name Ollama.');
assert(context.discoveryMessage(empty, 'granted').includes('11434'), 'A miss should name the server that did not answer.');

const pocketpal = context.thisDeviceTargets().find((target) => target.key === 'pocketpal');
assert(context.explainUnreachable(pocketpal, true).includes('Allow web apps'), 'A live PocketPal that blocks the page should name Allow web apps.');
assert(context.explainUnreachable(pocketpal, false).includes('127.0.0.1:8080'), 'A silent PocketPal port should say the server did not answer.');

context.fetch = async (url, options) => {
  const href = typeof url === 'string' ? url : String(url.url || url);
  if (href.includes(':8080') && options?.mode === 'no-cors') return { ok: false, type: 'opaque' };
  if (href.includes(':8080')) throw new TypeError('Failed to fetch');
  if (href.includes(':11434') || href.includes(':1234')) throw new TypeError('Failed to fetch');
  throw new Error('unexpected ' + href);
};
const blocked = await context.discoverThisDevice('', { aborted: false });
const pocketpalHit = blocked.hits.find((hit) => hit.label === 'PocketPal');
assert(pocketpalHit && pocketpalHit.error.includes('Allow web apps'), 'A server that answers without CORS should be reported as blocked, not missing.');

context.navigator.userAgent = 'Mozilla/5.0 (Linux; Android 14; NX769J) GoliathApp';
const appTargets = context.thisDeviceTargets();
assert(appTargets[0].key === 'goliath', 'Inside the Goliath app, the on-device engine should be probed first.');
assert(!appTargets.some((target) => target.key === 'pocketpal'), 'The Goliath app should not also probe PocketPal on the same port.');
assert(context.findSteps()[0].includes('GGUF'), 'The in-app steps should point at a GGUF download.');
assert(context.findSteps()[1].includes('command'), 'The in-app steps should send the command to the loaded model.');

console.log('Local model checks passed.');

const replyContext = {
  URL,
  TextDecoder,
  navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 14) GoliathApp' },
  location: { href: 'https://machine10101-vibes.github.io/Goliath/', origin: 'https://machine10101-vibes.github.io' },
  Request: context.Request,
  fetch: async () => { throw new Error('fetch was not stubbed'); }
};
vm.runInNewContext(readFileSync('adapter.js', 'utf8') + '\nthis.modelAdapter = modelAdapter;', replyContext);
vm.runInNewContext(
  readFileSync('local-models.js', 'utf8') + '\nthis.generateLocalReply = generateLocalReply; this.modelProviders = modelProviders; this.modelLabel = modelLabel; this.chatRequestBody = chatRequestBody;',
  replyContext
);

function streamOf(chunks) {
  const encoded = chunks.map((chunk) => new TextEncoder().encode(chunk));
  let index = 0;
  return {
    ok: true,
    status: 200,
    body: {
      getReader() {
        return {
          async read() {
            if (index >= encoded.length) return { done: true, value: undefined };
            return { done: false, value: encoded[index++] };
          },
          cancel() { return Promise.resolve(); }
        };
      }
    }
  };
}

const goliathModel = {
  id: 'qwen3.5-4b-q4.gguf',
  endpoint: {
    token: '',
    addressSpace: 'loopback',
    base: 'http://127.0.0.1:8080',
    provider: replyContext.modelProviders.goliath
  }
};

replyContext.fetch = async () => streamOf([
  'data: {"choices":[{"delta":{"reasoning_content":"Please continue the conversation. 10 + 10 is not ready."}}]}\n',
  'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n',
  'data: [DONE]\n'
]);
const shown = [];
let thoughtOnly = false;
try {
  await replyContext.generateLocalReply(goliathModel, [{ role: 'user', content: 'what is 10 + 10' }], { aborted: false }, (partial) => {
    shown.push(partial);
  });
} catch (error) {
  thoughtOnly = /did not answer/.test(error.message);
}
assert(thoughtOnly, 'A reasoning-only stream should not be presented as the answer.');
assert(!shown.some((part) => /continue the conversation/.test(part)), 'Thinking text should never be shown as the reply.');

replyContext.fetch = async () => streamOf([
  'data: {"choices":[{"delta":{"content":"<think>The user wants me to continue the conversation.</think>\\n20"}}]}\n',
  'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n',
  'data: [DONE]\n'
]);
const answer = await replyContext.generateLocalReply(
  goliathModel,
  [{ role: 'user', content: 'what is 10 + 10' }],
  { aborted: false },
  () => {}
);
assert(answer === '20', 'The reply should be the text after the think block.');

assert(replyContext.modelLabel('/storage/emulated/0/Android/data/com.goliath.commandcenter/files/models/qwen3.5-4b-q4.gguf') === 'qwen3.5-4b-q4', 'A phone model path should show as the file name.');
const request = replyContext.chatRequestBody(goliathModel, [{ role: 'user', content: 'what is 10 + 10' }]);
assert(request.chat_template_kwargs.enable_thinking === false, 'On-device requests should turn thinking off.');
assert(request.temperature === 0.7 && request.presence_penalty === 1.5, 'On-device requests should use Qwen’s non-thinking sampler.');

const jsonReply = JSON.stringify({ choices: [{ message: { content: '<think>hidden</think>Result' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 7, completion_tokens: 3 } }, null, 2);
replyContext.fetch = async () => streamOf(['  ', jsonReply.slice(0, 36), jsonReply.slice(36)]);
const stats = {};
const visible = [];
const plain = await replyContext.generateLocalReply(goliathModel, [{ role: 'user', content: 'check' }], { aborted: false },
  (value) => visible.push(value), stats);
assert(plain === 'Result' && visible.join('') === 'Result' && stats.usage.completionTokens === 3, 'Handle JSON split across network chunks, including hidden reasoning and usage.');

const interrupted = [];
replyContext.fetch = async () => streamOf(['data: {"choices":[{"delta":{"content":"Partial"}}]}']);
let stopped;
try {
  await replyContext.generateLocalReply(goliathModel, [{ role: 'user', content: 'check' }], { aborted: false },
    (value) => interrupted.push(value));
} catch (error) { stopped = error; }
assert(interrupted.join('') === 'Partial' && stopped?.message.includes('before the reply finished'), 'Keep partial text but never report success on premature EOF.');
console.log('Reply stream checks passed.');

/* The app refuses any download that is not a plain single-file GGUF on Hugging Face main (Engine.allowedModelUrl, safeGgufName). */
const catalogSource = readFileSync('dashboard.js', 'utf8').match(/const MODEL_CATALOG = (\[[\s\S]*?\n\]);/);
assert(catalogSource, 'The phone catalog should be in dashboard.js.');
const phoneCatalog = vm.runInNewContext(catalogSource[1]);
assert(new Set(phoneCatalog.map((model) => model.file)).size === phoneCatalog.length, 'Phone models need distinct file names.');
for (const model of phoneCatalog) {
  assert(/^https:\/\/huggingface\.co\/[^?#\\]+\/resolve\/main\/[^?#\\]+\.gguf$/.test(model.url) && !model.url.includes('..') && model.url.length <= 400, model.name + ' has an address the app will refuse.');
  assert(!/-\d{5}-of-\d{5}\.gguf$/.test(model.url), model.name + ' is a split GGUF, which the app cannot download.');
  assert(/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.gguf$/.test(model.file) && !model.file.includes('..'), model.name + ' has a file name the app will refuse.');
  assert(Number.isInteger(model.bytes) && model.bytes > 0, model.name + ' needs its size in bytes.');
}
