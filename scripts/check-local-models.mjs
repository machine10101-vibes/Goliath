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
assert(context.discoveryMessage(empty, 'denied').includes('three steps'), 'A blocked loopback permission should point at the steps on the page.');
assert(context.findSteps().length === 3, 'Find should show three concrete steps.');
assert(context.findSteps()[0].includes('Site settings'), 'The first step should open Chrome site settings.');
assert(context.findSteps()[1].includes('Allow web apps'), 'The phone step should name Allow web apps.');
assert(context.findSteps()[1].includes('GitHub'), 'The phone step should use the PocketPal GitHub build instead of Plus.');
assert(context.findSteps()[2].includes('OLLAMA_ORIGINS'), 'The computer step should name the Ollama origin setting.');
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
assert(context.findSteps()[1].includes('GGUF'), 'The in-app steps should point at a GGUF download.');
assert(context.findSteps()[2].includes('on the phone'), 'The in-app steps should say the model runs on the phone.');

console.log('Local model checks passed.');
