import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const context = {
  URL,
  location: { href: 'https://machine10101-vibes.github.io/Goliath/', origin: 'https://machine10101-vibes.github.io' },
  Request: class {
    constructor() {
      this.targetAddressSpace = 'loopback';
    }
  },
  modelAdapter: { mapHttpError: () => '' },
  fetch() {
    throw new Error('fetch should not run in this check');
  }
};
vm.runInNewContext(
  readFileSync('local-models.js', 'utf8') + '\nthis.readPhoneEndpoint = readPhoneEndpoint; this.modelProviders = modelProviders;',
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

console.log('Local model checks passed.');
