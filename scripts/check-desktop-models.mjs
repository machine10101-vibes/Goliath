import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const calls = [];
const lines = [
  { status: 'pulling manifest' },
  { status: 'pulling aaa', digest: 'aaa', total: 300, completed: 0 },
  { status: 'pulling bbb', digest: 'bbb', total: 100, completed: 100 },
  { status: 'pulling aaa', digest: 'aaa', total: 300, completed: 300 },
  { status: 'verifying sha256 digest' },
  { status: 'success' }
].map((line) => JSON.stringify(line)).join('\n');

const context = {
  URL, TextDecoder, Uint8Array,
  navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Chrome)' },
  location: { href: 'https://machine10101-vibes.github.io/Goliath/', origin: 'https://machine10101-vibes.github.io' },
  modelAdapter: { visibleAnswer: (text) => text },
  async fetch(url, options) {
    calls.push({ url, options });
    const bytes = new TextEncoder().encode(lines);
    let at = 0;
    const read = async () => {
      if (at >= bytes.length) return { done: true };
      const value = bytes.slice(at, at + 40);
      at += 40;
      return { value, done: false };
    };
    return { ok: true, body: { getReader: () => ({ read }) } };
  }
};
vm.runInNewContext(
  readFileSync('local-models.js', 'utf8') +
    '\nthis.DESKTOP_MODELS = DESKTOP_MODELS; this.desktopModelGroups = desktopModelGroups; this.desktopModelNeed = desktopModelNeed;' +
    ' this.pullProgress = pullProgress; this.pullOllamaModel = pullOllamaModel; this.readModelEndpoint = readModelEndpoint; this.modelProviders = modelProviders;' +
    ' this.desktopPullTarget = desktopPullTarget; this.pullNote = pullNote;',
  context
);
const { DESKTOP_MODELS, desktopModelGroups, desktopModelNeed, pullProgress, pullOllamaModel, readModelEndpoint, modelProviders, desktopPullTarget, pullNote } = context;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const groups0 = () => desktopModelGroups(DESKTOP_MODELS.filter((model) => model.tools));
const tags = DESKTOP_MODELS.map((model) => model.tag);
assert(new Set(tags).size === tags.length, 'Desktop model tags must be unique.');
assert(DESKTOP_MODELS.every((model) => /^[a-z0-9._-]+:[a-z0-9._-]+$/i.test(model.tag) && model.gb > 0 && model.kinds.length), 'Every desktop model needs an Ollama tag, a size and kinds.');
assert(DESKTOP_MODELS.every((model) => typeof model.tools === 'boolean' && !model.kinds.includes('tools')), 'Every desktop model says whether it can call tools, apart from its kinds.');
assert(DESKTOP_MODELS.filter((model) => model.tools).length >= 6, 'Several desktop models must offer tools.');
assert(groups0().every((group) => group.models.every((model) => model.tools)), 'The tools-only filter keeps only tool models.');
assert(DESKTOP_MODELS.every((model) => desktopModelNeed(model.gb) <= 96), 'Every desktop model must fit in 96 GB.');
const groups = desktopModelGroups();
assert(groups.map((group) => group.key).join() === 'laptop,gaming,workstation,heavy', 'Tiers run from laptop to heavy.');
assert(groups.reduce((sum, group) => sum + group.models.length, 0) === DESKTOP_MODELS.length, 'Every model lands in a tier.');
assert(groups[0].models.length >= 6, 'Laptops need several choices.');
assert(groups.every((group) => group.models.every((model) => model.need <= group.max)), 'Models must fit their tier.');
assert(desktopModelNeed(6.1) === 8 && desktopModelNeed(87) === 96, 'Memory estimate: weights plus ~10%, at least 1.5 GB.');

let state = pullProgress(null, { status: 'pulling manifest' });
assert(state.percent === -1, 'No percent before any layer reports a size.');
state = pullProgress(state, { status: 'pulling a', digest: 'a', total: 100, completed: 50 });
state = pullProgress(state, { status: 'pulling b', digest: 'b', total: 100, completed: 0 });
assert(state.percent === 25, 'Progress adds up every layer: ' + state.percent);
assert(state.done === 50 && state.total === 200, 'Progress keeps the bytes it has and needs.');
assert(pullNote(pullProgress(null, { status: 'pulling manifest' })) === 'Pulling manifest…', 'Before sizes arrive the note shows what Ollama is doing.');
assert(pullNote({ status: 'pulling a', percent: 42, done: 2.1e9, total: 5e9 }) === '42% · 2.1 GB of 5.0 GB', 'The note shows percent and gigabytes.');
assert(pullNote({ status: 'pulling a', percent: 5, done: 250e6, total: 5e9 }) === '5% · 250 MB of 5.0 GB', 'Small amounts show in megabytes.');
assert(pullNote({ status: 'verifying sha256 digest', percent: 100, done: 5e9, total: 5e9 }) === 'Verifying…', 'After the bytes arrive the note says it is verifying.');
let threw = false;
try { pullProgress(state, { error: 'pull model manifest: file does not exist' }); } catch (error) { threw = /Ollama: pull model/.test(error.message); }
assert(threw, 'Ollama errors must surface.');

const endpoint = readModelEndpoint('http://127.0.0.1:11434', modelProviders.ollama);
const seen = [];
const done = await pullOllamaModel(endpoint, 'qwen3.5:4b-q4_K_M', new AbortController().signal, (next) => seen.push(next.percent));
assert(done.status === 'success' && done.percent === 100, 'Pull finishes at 100%.');
assert(seen.includes(25), 'Pull reports progress along the way: ' + seen.join());
assert(calls[0].url === 'http://127.0.0.1:11434/api/pull', 'Pull goes to Ollama /api/pull.');
assert(JSON.parse(calls[0].options.body).model === 'qwen3.5:4b-q4_K_M', 'Pull sends the tag.');

assert(desktopPullTarget(null)?.base === 'http://127.0.0.1:11434', 'A desktop browser pulls into local Ollama by default.');
const lan = { endpoint: readModelEndpoint('http://192.168.1.20:11434', modelProviders.ollama), id: 'x' };
assert(desktopPullTarget(lan).base === 'http://192.168.1.20:11434', 'A connected Ollama on the network is the target.');
console.log('Desktop model checks passed: ' + DESKTOP_MODELS.length + ' models.');
