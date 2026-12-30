// Checks how the Windows app serves the dashboard: newest from the site, saved copy offline, built-in copy last.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { createSiteHandler, relativePath, typeOf, isLocalAddress, localRequestHeaders, localResponseHeaders } = require('../desktop/site.js');

assert.equal(relativePath('goliath://app/'), 'index.html');
assert.equal(relativePath('goliath://app/index.html'), 'index.html');
assert.equal(relativePath('goliath://app/dashboard.js?v=1'), 'dashboard.js');
assert.equal(relativePath('goliath://app/a/b/'), 'a/b/index.html');
assert.equal(relativePath('goliath://app/%2e%2e/%2e%2e/secret'), 'secret', 'the URL parser keeps dot segments inside');
assert.equal(relativePath('goliath://app/..%2fsecret'), null);
assert.equal(relativePath('goliath://app/%E0%A4%A'), null);
assert.equal(relativePath('goliath://app/..%5c..%5csecret'), null, 'Windows treats a backslash as a folder separator');
assert.equal(typeOf('x.js'), 'text/javascript; charset=utf-8');
assert.equal(typeOf('x.bin'), 'application/octet-stream');

const root = mkdtempSync(join(tmpdir(), 'goliath-desktop-'));
const cacheDir = join(root, 'cache');
const seedDir = join(root, 'seed');
mkdirSync(seedDir);
writeFileSync(join(seedDir, 'index.html'), 'seed index');
writeFileSync(join(seedDir, 'style.css'), 'seed css');

let clock = 1_000;
let mode = 'online';
const asked = [];
const fetch = async (url) => {
  asked.push(url);
  if (mode === 'offline') throw new TypeError('net::ERR_INTERNET_DISCONNECTED');
  if (url.includes('missing')) return new Response('nope', { status: 404 });
  if (url.includes('broken')) return new Response('oops', { status: 502 });
  return new Response('live ' + url.split('/Goliath/')[1]);
};
const handle = createSiteHandler({ fetch, cacheDir, seedDir, now: () => clock });
const get = async (path) => {
  const response = await handle(new Request('goliath://app/' + path));
  return { status: response.status, type: response.headers.get('content-type'), text: await response.text() };
};

// Online: the site copy wins, keeps the query string, and is saved.
let page = await get('index.html?v=7');
assert.equal(page.status, 200);
assert.equal(page.text, 'live index.html?v=7');
assert.equal(page.type, 'text/html; charset=utf-8');
assert.equal(asked.at(-1), 'https://machine10101-vibes.github.io/Goliath/index.html?v=7');
assert.equal(readFileSync(join(cacheDir, 'index.html'), 'utf8'), 'live index.html?v=7');

// A file the site no longer has falls back to a local copy, else 404.
assert.equal((await get('missing.js')).status, 404);
// A server error falls back to the saved copy.
writeFileSync(join(cacheDir, 'broken.js'), 'saved broken');
assert.equal((await get('broken.js')).text, 'saved broken');

// Offline: saved copy first, then the built-in one, and no new request for 30 seconds.
mode = 'offline';
page = await get('index.html');
assert.equal(page.text, 'live index.html?v=7');
const count = asked.length;
assert.equal((await get('style.css')).text, 'seed css');
assert.equal(asked.length, count, 'no network request while paused');
assert.equal((await get('nothing.js')).status, 503);

// After the pause it tries the network again.
clock += 31_000;
mode = 'online';
assert.equal((await get('style.css')).text, 'live style.css');
assert.equal(readFileSync(join(cacheDir, 'style.css'), 'utf8'), 'live style.css');

// Paths that would leave the folder are refused before any request.
const before = asked.length;
assert.equal((await get('..%2f..%2fetc/passwd')).status, 404);
assert.equal(asked.length, before);

const pkg = JSON.parse(readFileSync(new URL('../desktop/package.json', import.meta.url), 'utf8'));
assert.equal(pkg.build.nsis.artifactName, 'Goliath-Setup.exe', 'the Settings link needs a fixed installer name');
assert.equal(pkg.build.publish[0].url, 'https://github.com/machine10101-vibes/Goliath/releases/download/windows');

const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
assert.match(index, /id="settings-apps"/);
assert.match(index, /releases\/download\/windows\/Goliath-Setup\.exe/);
assert.ok(index.includes('id="download-apk" href="https://machine10101-vibes.github.io/Goliath/goliath.apk"'));
assert.doesNotMatch(index.split('<main')[0], /download-apk/, 'the APK link lives in Settings, not the header');

console.log('Desktop app checks passed.');

// Local servers see Origin http://localhost (Ollama refuses goliath://), and their answers are readable.
for (const url of ['http://127.0.0.1:11434/api/pull', 'http://localhost:1234/v1/models', 'http://192.168.1.20:11434/api/tags', 'http://10.0.0.5:8080/', 'http://[::1]:11434/']) {
  if (!isLocalAddress(url)) throw new Error('Should count as local: ' + url);
}
for (const url of ['https://api.anthropic.com/v1/messages', 'goliath://app/index.html', 'http://172.32.0.1/', 'https://8.8.8.8/']) {
  if (isLocalAddress(url)) throw new Error('Should not count as local: ' + url);
}
const sent = localRequestHeaders({ url: 'http://127.0.0.1:11434/api/pull', requestHeaders: { origin: 'goliath://app', 'Content-Type': 'application/json' } });
if (sent.requestHeaders.Origin !== 'http://localhost' || 'origin' in sent.requestHeaders || sent.requestHeaders['Content-Type'] !== 'application/json') throw new Error('Local Origin becomes http://localhost, other headers stay.');
const cloud = localRequestHeaders({ url: 'https://api.openai.com/v1/chat/completions', requestHeaders: { Origin: 'goliath://app' } });
if (cloud.requestHeaders.Origin !== 'goliath://app') throw new Error('Cloud requests keep their Origin.');
const answer = localResponseHeaders({ url: 'http://127.0.0.1:11434/api/pull', method: 'POST', statusCode: 200, responseHeaders: { 'Access-Control-Allow-Origin': ['http://localhost'] } });
if (answer.responseHeaders['Access-Control-Allow-Origin'][0] !== '*' || answer.statusLine) throw new Error('Local answers are readable by the app.');
const preflight = localResponseHeaders({ url: 'http://127.0.0.1:11434/api/pull', method: 'OPTIONS', statusCode: 403, responseHeaders: {} });
if (!/204/.test(preflight.statusLine)) throw new Error('A refused local preflight is let through.');
if (Object.keys(localResponseHeaders({ url: 'https://api.openai.com/x', method: 'POST', statusCode: 200, responseHeaders: {} })).length) throw new Error('Cloud answers are untouched.');
console.log('Local requests reach Ollama from the app.');
