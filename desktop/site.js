'use strict';
/*
 * Serves the dashboard to the window, the way the Android app does: the newest
 * copy from the published site (GitHub Pages, built from main), saved to disk
 * as it arrives, with the saved copy and then the copy built into the app as
 * fallbacks when the network is down. Page and script changes therefore reach
 * the Windows app without a new install.
 */
const fs = require('node:fs/promises');
const path = require('node:path');

const SITE = 'https://machine10101-vibes.github.io/Goliath/';
const OFFLINE_PAUSE_MS = 30_000;
const TIMEOUT_MS = 8_000;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm'
};

function typeOf(name) {
  return TYPES[path.extname(name).toLowerCase()] || 'application/octet-stream';
}

/* Turns goliath://app/some/file.js?v=1 into "some/file.js", or null when it would leave the folder. */
function relativePath(requestUrl) {
  const url = new URL(requestUrl);
  let rel;
  try {
    rel = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  rel = rel.replace(/^\/+/, '');
  if (!rel || rel.endsWith('/')) rel += 'index.html';
  const normal = path.posix.normalize(rel);
  if (normal.startsWith('..') || path.posix.isAbsolute(normal) || normal.includes('\0') || normal.includes('\\') || /^[a-z]:/i.test(normal)) return null;
  return normal;
}

function createSiteHandler({ fetch, cacheDir, seedDir, site = SITE, now = Date.now }) {
  let offlineUntil = 0;

  async function readLocal(rel) {
    for (const dir of [cacheDir, seedDir]) {
      try {
        return await fs.readFile(path.join(dir, ...rel.split('/')));
      } catch {
        /* Try the next copy. */
      }
    }
    return null;
  }

  async function save(rel, body) {
    const file = path.join(cacheDir, ...rel.split('/'));
    const temp = file + '.part';
    try {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(temp, body);
      await fs.rename(temp, file);
    } catch {
      /* A copy that could not be saved is still shown; only offline use loses it. */
    }
  }

  return async function handle(request) {
    const rel = relativePath(request.url);
    if (!rel) return new Response('Not found', { status: 404 });
    const search = new URL(request.url).search;

    if (now() >= offlineUntil) {
      try {
        const response = await fetch(site + rel.split('/').map(encodeURIComponent).join('/') + search, {
          cache: 'no-cache',
          signal: AbortSignal.timeout(TIMEOUT_MS)
        });
        if (response.ok) {
          const body = Buffer.from(await response.arrayBuffer());
          await save(rel, body);
          return new Response(body, { status: 200, headers: { 'content-type': typeOf(rel) } });
        }
        if (response.status === 404) {
          const local = await readLocal(rel);
          if (local) return new Response(local, { status: 200, headers: { 'content-type': typeOf(rel) } });
          return new Response('Not found', { status: 404 });
        }
      } catch {
        offlineUntil = now() + OFFLINE_PAUSE_MS;
      }
    }

    const local = await readLocal(rel);
    if (local) return new Response(local, { status: 200, headers: { 'content-type': typeOf(rel) } });
    return new Response('Goliath could not load ' + rel + '. Check the connection and reload.', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8' }
    });
  };
}

/*
 * Ollama (and other local servers) refuse any request whose Origin is not on their list, and goliath://
 * is not on Ollama's default list, so every POST from the app came back 403. Requests to this PC or the
 * local network go out without an Origin, the way a terminal's would; cloud requests keep theirs.
 */
function isLocalAddress(address) {
  let url;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return true;
  const ip = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!ip) return false;
  const [a, b] = [Number(ip[1]), Number(ip[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || a === 0;
}

function dropLocalOrigin(details) {
  if (!isLocalAddress(details.url)) return { requestHeaders: details.requestHeaders };
  const requestHeaders = {};
  for (const [name, value] of Object.entries(details.requestHeaders || {})) {
    if (name.toLowerCase() !== 'origin') requestHeaders[name] = value;
  }
  return { requestHeaders };
}

module.exports = { SITE, createSiteHandler, relativePath, typeOf, isLocalAddress, dropLocalOrigin };
