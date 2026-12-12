import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const context = { URL, Blob, FormData, atob, btoa, TextEncoder, DataView, Uint8Array, navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Chrome)' }, location: { origin: 'https://machine10101-vibes.github.io' } };
vm.runInNewContext(readFileSync('adapter.js', 'utf8') + '\nthis.goliathVoices = goliathVoices;', context);
const { goliathVoices } = context;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const base = goliathVoices.defaults();
assert(base.engine === 'device', 'The device voice must be the default engine.');

const memory = new Map();
const storage = { getItem: (key) => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, String(value)) };
goliathVoices.writeSettings(storage, { engine: 'elevenlabs', elevenKey: ' sk_test ', localUrl: '', localVoices: '' });
assert(goliathVoices.readSettings(storage).engine === 'elevenlabs' && goliathVoices.readSettings(storage).elevenKey === 'sk_test', 'Settings must round-trip.');
memory.set(goliathVoices.storageKey, '{"engine":"nope"}');
assert(goliathVoices.readSettings(storage).engine === 'device', 'An unknown engine must fall back to the device voice.');
memory.set(goliathVoices.storageKey, 'not json');
assert(goliathVoices.readSettings(storage).engine === 'device', 'Broken settings must fall back to the device voice.');

/* ElevenLabs: the default voices, the most human model first and a cheaper one as the fallback. */
const eleven = goliathVoices.requests('elevenlabs', 'Hello there.', 'steady', { elevenKey: 'sk_x' }, {});
assert(eleven.length === 2 && eleven[0].url.includes('/text-to-speech/nPczCjzI2devNBz1zQrb'), 'Steady must be Brian on ElevenLabs.');
assert(eleven[0].init.headers['xi-api-key'] === 'sk_x', 'ElevenLabs needs its key header.');
assert(JSON.parse(eleven[0].init.body).model_id === 'eleven_v4_turbo' && JSON.parse(eleven[1].init.body).model_id === 'eleven_flash_v2_5', 'ElevenLabs models are in the wrong order.');
assert(goliathVoices.requests('elevenlabs', 'Hi', 'bright', { elevenKey: 'k' }, {})[0].url.includes('cgSgspJ2msm6clMCkdW9'), 'Bright must be Jessica on ElevenLabs.');
let threw = false;
try { goliathVoices.requests('elevenlabs', 'Hi', 'steady', {}, {}); } catch { threw = true; }
assert(threw, 'ElevenLabs without a key must refuse.');

/* OpenAI: the speech endpoint, the natural voices and a style instruction. */
const openai = goliathVoices.requests('openai', 'Hello.', 'bright', base, { openai: 'sk-o' })[0];
const openaiBody = JSON.parse(openai.init.body);
assert(openai.url === 'https://api.openai.com/v1/audio/speech' && openai.init.headers.Authorization === 'Bearer sk-o', 'OpenAI speech request is wrong.');
assert(openaiBody.voice === 'marin' && openaiBody.model === 'gpt-4o-mini-tts' && /conversational/.test(openaiBody.instructions), 'OpenAI must use Marin with a natural style.');

/* Gemini: the voice in voiceConfig, a styled request first and a plain one as the fallback. */
const gemini = goliathVoices.requests('gemini', 'Hello.', 'steady', base, { gemini: 'g-key' });
const styled = JSON.parse(gemini[0].init.body);
assert(gemini[0].url.endsWith('/models/gemini-3.8-flash-tts:generateContent') && gemini[0].init.headers['x-goog-api-key'] === 'g-key', 'Gemini request is wrong.');
assert(styled.generationConfig.responseModalities[0] === 'AUDIO' && styled.generationConfig.speechConfig.voiceConfig.voice === 'Charon', 'Gemini must ask for Charon audio.');
assert(styled.contents[0].parts[0].speech_metadata && !JSON.parse(gemini[1].init.body).contents[0].parts[0].speech_metadata, 'Gemini fallback must drop the style.');

/* Local server: OpenAI-compatible path, Kokoro voices, custom names, and only local addresses. */
const local = goliathVoices.requests('local', 'Hello.', 'bright', { localUrl: 'http://127.0.0.1:8880' }, {})[0];
assert(local.url === 'http://127.0.0.1:8880/v1/audio/speech' && local.init.targetAddressSpace === 'loopback', 'Local server URL is wrong.');
assert(JSON.parse(local.init.body).voice === 'af_heart' && JSON.parse(local.init.body).model === 'kokoro', 'Local Bright must be af_heart on Kokoro.');
assert(goliathVoices.requests('local', 'x', 'steady', {}, {})[0].url === 'http://localhost:8880/v1/audio/speech', 'Local server must default to Kokoro on 8880.');
assert(goliathVoices.voiceFor('local', 'bright', { localVoices: 'en_US-ryan-high, en_US-amy-medium' }).id === 'en_US-amy-medium', 'Custom local voices must be used.');
assert(goliathVoices.voiceFor('local', 'bright', { localVoices: 'bad"name' }).id === 'af_heart', 'Unsafe voice names must be ignored.');
for (const address of ['https://example.com/v1', 'http://user:pw@localhost:8880', 'ftp://localhost']) {
  threw = false;
  try { goliathVoices.localBase(address); } catch { threw = true; }
  assert(threw, address + ' must be refused as a local voice server.');
}
assert(goliathVoices.localBase('http://192.168.1.20:8880/v1/').addressSpace === 'local', 'Private addresses are local.');

/* Gemini audio: raw PCM gets a WAV header, WAV passes through. */
const pcm = new Uint8Array([1, 0, 2, 0]);
const wav = goliathVoices.wav(pcm, 24000);
assert(wav.length === 48 && String.fromCharCode(...wav.slice(0, 4)) === 'RIFF' && new DataView(wav.buffer).getUint32(24, true) === 24000, 'WAV header is wrong.');
const rawClip = goliathVoices.geminiClip({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: btoa(String.fromCharCode(...pcm)) } }] } }] });
assert(rawClip.type === 'audio/wav' && rawClip.size === 48, 'Raw Gemini PCM must become WAV.');
const wavClip = goliathVoices.geminiClip({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/wav', data: btoa(String.fromCharCode(...wav)) } }] } }] });
assert(wavClip.size === 48, 'Gemini WAV must not be wrapped twice.');

/* Fetching: a malformed-request answer moves on to the fallback; a refused key stops with a clear message. */
const calls = [];
const blob = await goliathVoices.clip('elevenlabs', 'Hi', 'steady', { elevenKey: 'k' }, {}, undefined, async (url, init) => {
  calls.push(JSON.parse(init.body).model_id);
  if (calls.length === 1) return new Response(JSON.stringify({ detail: { message: 'model not found' } }), { status: 400 });
  return new Response(new Uint8Array([9, 9, 9]), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
});
assert(blob.size === 3 && calls.join() === 'eleven_v4_turbo,eleven_flash_v2_5', 'ElevenLabs must fall back to Flash.');
let message = '';
try {
  await goliathVoices.clip('openai', 'Hi', 'steady', base, { openai: 'bad' }, undefined, async () => new Response('{}', { status: 401 }));
} catch (error) {
  message = error.message;
}
assert(/refused the key/.test(message), 'A refused key must say so.');
message = '';
try {
  await goliathVoices.clip('local', 'Hi', 'steady', base, {}, undefined, async () => { throw new TypeError('Failed to fetch'); });
} catch (error) {
  message = error.message;
}
assert(/local voice server/.test(message), 'An unreachable local server must say so.');

/* Splitting keeps whole sentences together. */
const parts = goliathVoices.pieces('First sentence is right here, okay. ' + 'word '.repeat(30) + 'end. Third one.', 60);
assert(parts.every((part) => part.length <= 61) && parts[0] === 'First sentence is right here, okay.', 'Pieces must break at sentence ends: ' + JSON.stringify(parts));
assert(goliathVoices.pieces('Short.', 220).length === 1, 'Short text stays whole.');

/* Device voices: natural and premium voices beat robotic ones, and Steady and Bright pick different people. */
const voices = [
  { name: 'Fred', lang: 'en-US', localService: true },
  { name: 'Microsoft David - English (United States)', lang: 'en-US', localService: true },
  { name: 'Microsoft Andrew Online (Natural) - English (United States)', lang: 'en-US', localService: false },
  { name: 'Microsoft Ava Online (Natural) - English (United States)', lang: 'en-US', localService: false },
  { name: 'Google US English', lang: 'en-US', localService: false },
  { name: 'Thomas', lang: 'fr-FR', localService: true }
];
assert(/Andrew/.test(goliathVoices.bestDeviceVoice(voices, 'steady').name), 'Steady must pick the natural male voice.');
assert(/Ava/.test(goliathVoices.bestDeviceVoice(voices, 'bright').name), 'Bright must pick the natural female voice.');
assert(goliathVoices.bestDeviceVoice([{ name: 'Thomas', lang: 'fr-FR' }], 'steady') === null, 'Non-English voices must not be chosen.');
const apple = [{ name: 'Samantha', lang: 'en-US' }, { name: 'Ava (Premium)', lang: 'en-US' }, { name: 'Zarvox', lang: 'en-US' }];
assert(goliathVoices.bestDeviceVoice(apple, 'bright').name === 'Ava (Premium)', 'Premium voices must win on Apple devices.');

/* Listening engines: request shapes, parsing and fallbacks. */
const listenDefaults = goliathVoices.readSettings(storage);
assert(listenDefaults.listen === 'device', 'Built-in recognition must be the default listening engine.');
memory.set(goliathVoices.storageKey, JSON.stringify({ listen: 'local', listenUrl: 'http://localhost:9000/v1', listenModel: 'tiny.en' }));
const listenSaved = goliathVoices.readSettings(storage);
assert(listenSaved.listen === 'local' && listenSaved.listenUrl === 'http://localhost:9000/v1' && listenSaved.listenModel === 'tiny.en', 'Listening settings must round-trip.');
const clipWav = goliathVoices.wav(new Uint8Array(3200), 16000);
const heardOpenai = goliathVoices.hearRequests('openai', clipWav, base, { openai: 'sk-o' });
assert(heardOpenai.length === 2 && heardOpenai[0].url === 'https://api.openai.com/v1/audio/transcriptions', 'OpenAI transcription URL is wrong.');
assert(heardOpenai[0].init.body.get('model') === 'gpt-transcribe' && heardOpenai[1].init.body.get('model') === 'gpt-4o-mini-transcribe', 'OpenAI transcription models are in the wrong order.');
assert(heardOpenai[0].init.body.get('file').type === 'audio/wav' && /Goliath/.test(heardOpenai[0].init.body.get('prompt')), 'OpenAI must get a WAV and a vocabulary hint.');
assert(!('Content-Type' in heardOpenai[0].init.headers), 'Multipart requests must let the browser set the boundary.');
const heardEleven = goliathVoices.hearRequests('elevenlabs', clipWav, { elevenKey: 'xi' }, {});
assert(heardEleven[0].url === 'https://api.elevenlabs.io/v1/speech-to-text' && heardEleven[0].init.body.get('model_id') === 'scribe_v2' && heardEleven[0].init.headers['xi-api-key'] === 'xi', 'Scribe request is wrong.');
const heardGemini = goliathVoices.hearRequests('gemini', clipWav, base, { gemini: 'g' })[0];
const heardGeminiBody = JSON.parse(heardGemini.init.body);
assert(heardGemini.url.endsWith('/models/gemini-3.8-flash:generateContent') && heardGeminiBody.contents[0].parts[1].inline_data.mime_type === 'audio/wav', 'Gemini transcription request is wrong.');
assert(atob(heardGeminiBody.contents[0].parts[1].inline_data.data).length === clipWav.length, 'Gemini must get the whole recording.');
const heardLocal = goliathVoices.hearRequests('local', clipWav, listenSaved, {})[0];
assert(heardLocal.url === 'http://localhost:9000/v1/audio/transcriptions' && heardLocal.init.body.get('model') === 'tiny.en', 'Local Whisper request is wrong.');
assert(goliathVoices.hearRequests('local', clipWav, base, {})[0].url === 'http://localhost:8000/v1/audio/transcriptions', 'Local Whisper must default to port 8000.');
threw = false;
try { goliathVoices.hearRequests('openai', clipWav, base, {}); } catch { threw = true; }
assert(threw, 'OpenAI listening without a key must refuse.');

const tried = [];
const said = await goliathVoices.transcribe('openai', clipWav, base, { openai: 'k' }, undefined, async (url, init) => {
  tried.push(init.body.get('model'));
  if (tried.length === 1) return new Response('{"error":{"message":"model_not_found"}}', { status: 404 });
  return new Response('{"text":"  Run   the tests. "}', { status: 200 });
});
assert(said === 'Run the tests.' && tried.join() === 'gpt-transcribe,gpt-4o-mini-transcribe', 'OpenAI transcription must fall back and tidy the text.');
const geminiSaid = await goliathVoices.transcribe('gemini', clipWav, base, { gemini: 'g' }, undefined, async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Open settings\n' }] } }] }), { status: 200 }));
assert(geminiSaid === 'Open settings', 'Gemini transcript must be read from the parts.');
assert(goliathVoices.cleanTranscript('Thanks for watching!') === '' && goliathVoices.cleanTranscript('[silence]') === '' && goliathVoices.cleanTranscript('Thank you.') === 'Thank you.', 'Transcript cleanup is wrong.');

/* The speech gate: waits through quiet, starts on a voice, ends after a pause, and keeps a little audio before the first word. */
const rate = 48000;
const block = (amp) => Float32Array.from({ length: 4096 }, (_, i) => amp * Math.sin(i / 5));
const gate = goliathVoices.speechGate(rate, { endSilence: 900, waitLimit: 15000 });
for (let i = 0; i < 30; i += 1) assert(gate.push(block(0.002)) === 'waiting', 'Quiet must not count as speech.');
let state = '';
for (let i = 0; i < 15; i += 1) state = gate.push(block(0.2));
assert(state === 'speaking' && gate.heard, 'A voice must start the turn.');
for (let i = 0; i < 12 && state !== 'done'; i += 1) state = gate.push(block(0.001));
assert(state === 'done', 'A pause must end the turn.');
const out = gate.wav(16000);
const seconds = (out.length - 44) / 2 / 16000;
assert(seconds > 1.2 && seconds < 3.5, 'The recording must hold the speech plus a short lead-in, got ' + seconds + ' s.');
const idle = goliathVoices.speechGate(rate, { waitLimit: 2000 });
let idleState = '';
for (let i = 0; i < 40 && idleState !== 'timeout'; i += 1) idleState = idle.push(block(0.001));
assert(idleState === 'timeout' && !idle.heard, 'Silence must time out.');

console.log('Voice checks passed.');
