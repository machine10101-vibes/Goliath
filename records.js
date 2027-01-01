// Each tab has one identity. Freeze its namespace until reload so a late write
// from the previous dashboard cannot land in another account.
const accountSessionKey = 'goliath.session.v1';
const accountSession = (() => {
  try {
    const value = JSON.parse(sessionStorage.getItem(accountSessionKey));
    if (/^[a-f0-9-]{36}$/i.test(value?.user?.id) && (value.offline === true || (value.access_token && value.refresh_token))) return value;
  } catch { /* Fail closed if session storage is unavailable. */ }
  return null;
})();
function profileKey(key, id = accountSession?.user.id) {
  return id ? 'goliath.user.' + id + '.' + key : key;
}
const recordsKey = profileKey('goliath.records.v1');
const activityLimit = 40;
const threadLimit = 20;
const messageLimit = 40;
const replyLimit = 5;
const resultValues = new Set(['queued', 'complete', 'stopped', 'error']);
const messageStatuses = new Set(['complete', 'partial', 'error', 'stopped']);

function newId() {
  return globalThis.crypto?.randomUUID?.() || ('id-' + Math.random().toString(36).slice(2) + Date.now().toString(36));
}

function emptyThread(parentId = null) {
  return {
    id: newId(),
    title: parentId ? 'Branch' : 'New thread',
    parentId,
    createdAt: new Date().toISOString(),
    messages: []
  };
}

function emptyProject(name) {
  const thread = emptyThread();
  return {
    id: newId(),
    name: readString(name, 80) || 'Untitled',
    instructions: '',
    threads: [thread],
    currentThreadId: thread.id
  };
}

function emptyRecords() {
  const project = emptyProject('Untitled');
  return {
    mode: 'chat',
    activity: [{ title: 'Dashboard ready', time: new Date() }],
    completed: 0,
    projects: [project],
    currentProjectId: project.id
  };
}

function readString(value, max) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function readGitHubEdit(edit) {
  if (!edit || typeof edit !== 'object' || typeof edit.message !== 'string' || !Array.isArray(edit.files)) return null;
  const files = [];
  for (const file of edit.files.slice(0, 6)) {
    if (!file || typeof file.path !== 'string' || !file.path || file.path.length > 240) continue;
    const path = file.path.replace(/\\/g, '/');
    if (path.split('/').some((part) => !part || part === '..' || part === '.' || /[\u0000-\u001f:]/.test(part))) continue;
    // Match the proposal limits in splitGitHubEdit. Never restore part of an edit sequence.
    if (Array.isArray(file.edits)) {
      if (!file.edits.length || file.edits.length > 60) return null;
      const edits = [];
      let length = 0;
      for (const change of file.edits) {
        if (!change || typeof change.find !== 'string' || !change.find || typeof change.replace !== 'string') return null;
        length += change.find.length + change.replace.length;
        if (length > 200000 || (change.find + change.replace).includes('\0')) return null;
        edits.push({ find: change.find, replace: change.replace });
      }
      files.push({ path, edits });
    } else if (typeof file.content === 'string' && file.content.trim() && file.content.length <= 200000 && !file.content.includes('\0')) {
      files.push({ path, content: file.content });
    }
  }
  if (!files.length) return null;
  const github = (url) => typeof url === 'string' && /^https:\/\/github\.com\//.test(url) ? url.slice(0, 300) : '';
  const kept = {
    message: edit.message.trim().slice(0, 120) || 'Update from Goliath',
    repo: typeof edit.repo === 'string' ? edit.repo.slice(0, 200) : '',
    branch: typeof edit.branch === 'string' ? edit.branch.slice(0, 100) : '',
    files,
    /* A step cut off by closing the app is shown again as the step before it. */
    status: ['committed', 'pr-open', 'merged'].includes(edit.status) ? edit.status : edit.status === 'merging' ? 'pr-open' : 'ready',
    detail: typeof edit.detail === 'string' ? edit.detail.slice(0, 300) : ''
  };
  if (typeof edit.head === 'string' && edit.head) kept.head = edit.head.slice(0, 200);
  if (edit.pr && Number.isInteger(edit.pr.number) && edit.pr.number > 0 && github(edit.pr.url)) {
    kept.pr = { number: edit.pr.number, url: github(edit.pr.url) };
  }
  if (kept.status === 'pr-open' && !kept.pr) kept.status = 'ready';
  if (Array.isArray(edit.links)) {
    kept.links = edit.links
      .filter((link) => link && typeof link.text === 'string' && github(link.url))
      .slice(0, 4)
      .map((link) => ({ text: link.text.slice(0, 80), url: github(link.url) }));
  }
  return kept;
}

function readMessages(list, nested = false) {
  const messages = [];
  if (!Array.isArray(list)) return messages;
  for (const item of list.slice(-messageLimit)) {
    if (!item || (item.role !== 'user' && item.role !== 'assistant') || typeof item.content !== 'string') continue;
    const time = new Date(item.createdAt);
    const message = {
      id: readString(item.id, 80) || newId(),
      role: item.role,
      content: item.content,
      status: messageStatuses.has(item.status) ? item.status : 'complete',
      model: readString(item.model, 120) || null,
      meta: readString(item.meta, 80),
      createdAt: Number.isNaN(time.valueOf()) ? new Date().toISOString() : time.toISOString()
    };
    if (message.role === 'assistant') {
      // A persisted stream can only be reopened as an interrupted reply.
      if (message.status === 'partial') message.status = 'stopped';
      if (item.usedTools === true) message.usedTools = true;
      if (!nested && Array.isArray(item.versions)) {
        message.versions = readMessages(item.versions.slice(1 - replyLimit), true).filter((v) => v.role === 'assistant');
        message.selected = Number.isInteger(item.selected) && item.selected >= 0 && item.selected <= message.versions.length
          ? item.selected : message.versions.length;
      }
    }
    const edit = readGitHubEdit(item.edit);
    if (edit) message.edit = edit;
    messages.push(message);
  }
  return messages;
}

function readThreads(list, fallback) {
  const threads = [];
  if (Array.isArray(list)) {
    for (const item of list.slice(0, threadLimit)) {
      if (!item || typeof item.id !== 'string') continue;
      threads.push({
        id: item.id.slice(0, 80),
        title: readString(item.title, 80) || 'Thread',
        parentId: typeof item.parentId === 'string' ? item.parentId.slice(0, 80) : null,
        createdAt: readString(item.createdAt, 40) || new Date().toISOString(),
        messages: readMessages(item.messages)
      });
    }
  }
  return threads.length ? threads : fallback;
}

function readActivity(raw) {
  const activity = [];
  if (!raw || !Array.isArray(raw.activity)) return activity;
  for (const event of raw.activity.slice(0, activityLimit)) {
    if (!event || typeof event.title !== 'string') continue;
    const time = new Date(event.time);
    if (!event.title.trim() || Number.isNaN(time.valueOf())) continue;
    const item = { title: event.title.slice(0, 500), time };
    if (resultValues.has(event.result)) item.result = event.result;
    activity.push(item);
  }
  return activity;
}

function readProject(item) {
  if (!item || typeof item !== 'object') return null;
  const threads = readThreads(item.threads, [emptyThread()]);
  return {
    id: readString(item.id, 80) || newId(),
    name: readString(item.name, 80) || 'Untitled',
    instructions: readString(item.instructions, 4000),
    threads,
    currentThreadId: threads.some((thread) => thread.id === item.currentThreadId) ? item.currentThreadId : threads[0].id
  };
}

function readRecords() {
  try {
    const raw = JSON.parse(localStorage.getItem(recordsKey) || '');
    if (!raw || (raw.version !== 1 && raw.version !== 2 && raw.version !== 3)) return emptyRecords();
    const base = emptyRecords();
    const activity = readActivity(raw);
    const completed = Number.isInteger(raw.completed) && raw.completed >= 0 ? raw.completed : 0;
    let projects = [];
    if (raw.version === 3 && Array.isArray(raw.projects)) {
      projects = raw.projects.map(readProject).filter(Boolean).slice(0, threadLimit);
    } else if (Array.isArray(raw.activity)) {
      const threads = readThreads(raw.threads, base.projects[0].threads);
      const project = emptyProject(threads.some((thread) => thread.messages.length) ? 'Saved' : 'Untitled');
      project.instructions = readString(raw.projectInstructions, 4000);
      project.threads = threads;
      project.currentThreadId = threads.some((thread) => thread.id === raw.currentThreadId) ? raw.currentThreadId : threads[0].id;
      projects = [project];
    }
    if (!projects.length) return emptyRecords();
    const currentProjectId = projects.some((project) => project.id === raw.currentProjectId)
      ? raw.currentProjectId
      : projects[0].id;
    return {
      mode: raw.mode === 'project' ? 'project' : 'chat',
      activity: activity.length ? activity : base.activity,
      completed,
      projects,
      currentProjectId
    };
  } catch {
    return emptyRecords();
  }
}

function writeProject(project) {
  return {
    id: project.id,
    name: readString(project.name, 80) || 'Untitled',
    instructions: readString(project.instructions, 4000),
    currentThreadId: project.currentThreadId,
    threads: project.threads.slice(0, threadLimit).map((thread) => ({
      id: thread.id,
      title: thread.title,
      parentId: thread.parentId,
      createdAt: thread.createdAt,
      messages: readMessages(thread.messages)
    }))
  };
}

function writeRecords(session) {
  try {
    const projects = (Array.isArray(session.projects) ? session.projects : []).slice(0, threadLimit).map(writeProject);
    localStorage.setItem(recordsKey, JSON.stringify({
      version: 3,
      workspace: 'local-operator',
      mode: session.mode === 'project' ? 'project' : 'chat',
      activity: session.activity.slice(0, activityLimit).map((event) => ({
        title: event.title,
        result: event.result,
        time: event.time.toISOString()
      })),
      completed: session.completed,
      currentProjectId: session.currentProjectId,
      projects
    }));
    return true;
  } catch {
    return false;
  }
}

// Project only portable fields in both directions. Never serialize a credential
// store, approval, tool list, conversation or arbitrary server-supplied property.
function portableSetup(raw) {
  const list = (items) => Array.isArray(items) ? items : [];
  const prompts = list(raw.prompts).filter(p => typeof p?.id === 'string' &&
    typeof p.name === 'string' && typeof p.text === 'string').slice(0, 100)
    .map(p => ({ id: p.id.slice(0, 80), name: p.name.slice(0, 64), text: p.text.slice(0, 4000) }));
  const agents = list(raw.agents).filter(a => typeof a?.id === 'string' && a.id)
    .map(goliathAgents.normalize).filter(Boolean).slice(0, 24)
    .map(({ id, name, instructions, model, steps }) => ({ id, name, instructions, model, steps }));
  const model = raw.model;
  return {
    prompts, agents, agent: agents.some(a => a.id === raw.agent) ? raw.agent : '',
    voice: raw.voice === 'bright' ? 'bright' : 'steady', speak: raw.speak !== false,
    model: typeof model?.provider === 'string' && Object.hasOwn(cloudProviders, model.provider)
      && typeof model.id === 'string' && model.id.length <= 300
      ? { provider: model.provider, id: model.id } : null
  };
}

function deviceSetup(id) {
  const read = name => localStorage.getItem(profileKey('goliath.' + name, id));
  return portableSetup({
    prompts: JSON.parse(read('prompts.v1')), agents: JSON.parse(read('agents')),
    agent: read('agent'), voice: read('voice'), speak: read('speak') !== '0',
    model: JSON.parse(read('cloud'))?.active || JSON.parse(read('preferred'))
  });
}

function applySetup(id, row) {
  const key = name => profileKey('goliath.' + name, id);
  const setup = portableSetup(row.setup);
  const old = JSON.parse(localStorage.getItem(key('agents')) || '[]');
  const agents = setup.agents.map(agent => {
    const existing = old.find(a => a.id === agent.id);
    // Editing an agent remotely must not inherit this device's authorizations.
    if (existing && Object.keys(agent).every(k => agent[k] === existing[k])) return existing;
    return { ...agent, tools: 'none', servers: [], autoRun: false };
  });
  const cloud = JSON.parse(localStorage.getItem(key('cloud')));
  if (cloud) {
    const m = setup.model;
    cloud.active = m && cloud.keys?.[m.provider] && cloud.models?.[m.provider]?.includes(m.id) ? m : null;
    localStorage.setItem(key('cloud'), JSON.stringify(cloud));
  }
  localStorage.setItem(key('preferred'), JSON.stringify(setup.model));
  localStorage.setItem(key('prompts.v1'), JSON.stringify(setup.prompts));
  localStorage.setItem(key('agents'), JSON.stringify(agents));
  localStorage.setItem(key('agent'), setup.agent);
  localStorage.setItem(key('voice'), setup.voice);
  localStorage.setItem(key('speak'), setup.speak ? '1' : '0');
  localStorage.setItem(key('sync'), JSON.stringify({ revision: row.revision, setup }));
}

// Bind the wrapped secret to the user and keep it in tab storage. The device key
// stays non-exportable in IndexedDB. The wrapped secret lives only in this tab.
const connectionVault = (() => {
  const slot = 'goliath.vault.v1';
  const bytes = text => new TextEncoder().encode(text);
  const decode = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
  function encode(buffer) {
    const data = new Uint8Array(buffer);
    let text = '';
    for (let i = 0; i < data.length; i += 8192) text += String.fromCharCode(...data.subarray(i, i + 8192));
    return btoa(text);
  }
  const aes = raw => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  async function seal(key, purpose, data) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: bytes(purpose) }, key, data);
    return { nonce: encode(iv), ciphertext: encode(encrypted) };
  }
  function unseal(key, purpose, box) {
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(box.nonce), additionalData: bytes(purpose) },
      key, decode(box.ciphertext));
  }
  async function deviceKey() {
    const candidate = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('goliath-device-v1', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('keys');
      open.onerror = open.onblocked = () => reject(new Error('Device storage unavailable'));
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('keys', 'readwrite');
        const store = tx.objectStore('keys');
        const read = store.get('wrap');
        read.onsuccess = () => { if (!read.result) store.add(candidate, 'wrap'); };
        tx.oncomplete = () => resolve(read.result || candidate);
        tx.onabort = () => reject(tx.error);
        db.close();
      };
    });
  }
  const purpose = uid => 'goliath/connections/v1/' + uid;
  const wrap = uid => 'goliath/session/v1/' + uid;
  const pack = async (key, uid, value) => seal(key, purpose(uid), bytes(JSON.stringify(value)));
  const unpack = async (key, uid, row) => row
    ? JSON.parse(new TextDecoder().decode(await unseal(key, purpose(uid), row))) : {};
  let key, cache, save, uid, state = {}, saving, dirty = false, conflict = false;
  function report(text, error = false) {
    document.getElementById('account-vault').textContent = text;
    document.getElementById('open-account').toggleAttribute('data-vault-error', error);
  }
  // Local unlock uses a password proof bound to this browser's device key.
  // No password, bearer token or reusable cloud session is saved to disk here.
  async function offlineSlot(email) {
    return 'goliath.offline.v1.' + encode(await crypto.subtle.digest('SHA-256', bytes(email.toLowerCase())));
  }
  const snapshot = id => profileKey('goliath.encrypted.v1', id);
  function rememberRow(id, row) {
    try { localStorage.setItem(snapshot(id), JSON.stringify(row)); } catch { /* Online access still works. */ }
  }
  async function derive(id, password) {
    const material = await crypto.subtle.importKey('raw', bytes(password), 'PBKDF2', false, ['deriveBits']);
    // The account UUID supplies 122 random salt bits, scoped to this purpose.
    return new Uint8Array(await crypto.subtle.deriveBits({
      name: 'PBKDF2', salt: bytes(purpose(id)), iterations: 600000, hash: 'SHA-256'
    }, material, 256));
  }
  async function forget(email, id) {
    localStorage.removeItem(await offlineSlot(email));
    localStorage.removeItem(snapshot(id));
  }
  async function verifyLocal(email, id, secret) {
    const record = JSON.parse(localStorage.getItem(await offlineSlot(email)));
    if (!record || record.id !== id) throw new Error();
    const label = 'goliath/offline/v1/' + id + '/' + email.toLowerCase();
    const proof = await unseal(await deviceKey(), label, record.box);
    await unseal(secret, label, JSON.parse(new TextDecoder().decode(proof)));
  }
  async function offline(email, password) {
    const record = JSON.parse(localStorage.getItem(await offlineSlot(email)));
    if (!record) throw new Error();
    const id = record.id;
    const raw = await derive(id, password);
    try {
      const secret = await aes(raw);
      await verifyLocal(email, id, secret);
      const wrapped = await seal(await deviceKey(), wrap(id), raw);
      const row = JSON.parse(localStorage.getItem(snapshot(id)));
      await unpack(secret, id, row);
      sessionStorage.setItem(slot, JSON.stringify({ wrapped, row }));
      return { user: { id, email }, offline: true };
    } finally { raw.fill(0); }
  }
  async function login(id, password, remote, email) {
    sessionStorage.removeItem(slot);
    const raw = await derive(id, password);
    try {
      const secret = await aes(raw);
      const wrapped = await seal(await deviceKey(), wrap(id), raw);
      let row = await remote();
      const value = await unpack(secret, id, row);
      const cloudKey = profileKey('goliath.cloud', id);
      const githubKey = profileKey('goliath.github', id);
      const cloud = JSON.parse(localStorage.getItem(cloudKey)) || {};
      const github = JSON.parse(localStorage.getItem(githubKey));
      // An explicit null is a remote disconnect. Never resurrect it on login.
      let changed = false;
      if (!Object.hasOwn(value, 'claude') && cloud.keys?.anthropic) {
        value.claude = { token: cloud.keys.anthropic, models: cloud.models?.anthropic || [] };
        changed = true;
      }
      if (!Object.hasOwn(value, 'github') && github) {
        const accounts = (github.accounts || [github]).map(goliathGitHub.cleanAccount).filter(Boolean).slice(0, 8);
        if (!accounts.length) throw new Error('Unreadable GitHub connection');
        value.github = { accounts, repo: github.repo || '', branch: github.branch || '' };
        changed = true;
      }
      if (changed) row = await remote(await pack(secret, id, value), row?.revision);
      sessionStorage.setItem(slot, JSON.stringify({ wrapped, row }));
      if (cloud.keys?.anthropic) {
        delete cloud.keys.anthropic;
        localStorage.setItem(cloudKey, JSON.stringify(cloud));
      }
      if (github) localStorage.removeItem(githubKey);
      try {
        const label = 'goliath/offline/v1/' + id + '/' + email.toLowerCase();
        const proof = await seal(secret, label, bytes(id));
        const box = await seal(await deviceKey(), label, bytes(JSON.stringify(proof)));
        localStorage.setItem(await offlineSlot(email), JSON.stringify({ id, box }));
        rememberRow(id, row);
      } catch { /* Private or full storage can prevent offline access. */ }
    } finally { raw.fill(0); }
  }
  async function resume(id, remote, offlineEmail) {
    uid = id;
    save = remote;
    try {
      cache = JSON.parse(sessionStorage.getItem(slot));
      if (!cache) throw new Error();
      const raw = new Uint8Array(await unseal(await deviceKey(), wrap(uid), cache.wrapped));
      try { key = await aes(raw); } finally { raw.fill(0); }
      if (offlineEmail) await verifyLocal(offlineEmail, id, key);
      state = await unpack(key, uid, cache.row);
      dirty = !!cache.pending;
      if (dirty) await flush();
      else describe();
    } catch {
      key = null;
      report('Connections locked. Sign out and sign in again. A password change may require your previous password.', true);
    }
  }
  function describe() {
    const names = [];
    if (state.claude?.token) names.push('Claude');
    if (state.github?.accounts?.length) names.push('GitHub');
    report(names.length ? 'Encrypted sync · ' + names.join(' and ') + ' connected.'
      : 'No saved connections yet. Sign in on your original device and import any previous device data here, then choose Sync now on this device.');
  }
  async function pull() {
    if (!key || !await flush() || conflict) return false;
    const previous = cache.row?.revision;
    try {
      const row = await save();
      if (!row && previous) throw new Error();
      if (row?.revision === previous) return false;
      const next = await unpack(key, uid, row);
      // Never replace a connection edited while the request was in flight.
      if (!key || dirty || cache.row?.revision !== previous) return false;
      sessionStorage.setItem(slot, JSON.stringify({ ...cache, row }));
      cache.row = row;
      rememberRow(uid, row);
      state = next;
      githubFiles = [];
      describe();
      return true;
    } catch {
      report('Could not refresh connections. Your existing connections are unchanged. Retry Sync now.', true);
      return false;
    }
  }
  function flush() {
    if (saving) return saving;
    if (!dirty || conflict || !key) return Promise.resolve(!dirty);
    saving = (async () => {
      try {
        while (dirty && key) {
          const snapshot = state;
          const box = await pack(key, uid, snapshot);
          if (!key) return false;
          const revision = cache.row?.revision;
          cache.row = { ...box, revision };
          cache.pending = true;
          sessionStorage.setItem(slot, JSON.stringify(cache));
          const row = await save(box, revision);
          if (!key) return false;
          cache.row = row;
          rememberRow(uid, row);
          cache.pending = false;
          sessionStorage.setItem(slot, JSON.stringify(cache));
          dirty = state !== snapshot;
        }
        report('Encrypted connections saved. Sign in on another device to load them.');
        return true;
      } catch (error) {
        conflict = error.code === 409;
        report(conflict ? 'Connections changed elsewhere. Sign in again to load them. Your changes here were not uploaded.'
          : 'Connections not synced. Keep this tab open and retry Sync now.', true);
        return false;
      } finally { saving = null; }
    })();
    return saving;
  }
  function change(field, value) {
    if (!key || conflict || accountSession?.offline) throw new Error('Sign in online to change connections.');
    if (JSON.stringify(state[field]) === JSON.stringify(value)) return;
    state = { ...state, [field]: value };
    dirty = true;
    report('Encrypting connections…');
    flush();
  }
  function clear() {
    key = null;
    state = {};
    sessionStorage.removeItem(slot);
  }
  return { login, offline, forget, resume, flush, pull, change, clear, get current() { return state; }, get unlocked() { return !!key && !conflict; } };
})();


// Route only signed-in GitHub credentials through the encrypted store.
let githubFiles = [];
function githubStorage() {
  if (!accountSession) return localStorage;
  return {
    getItem: () => JSON.stringify(connectionVault.current.github ? { ...connectionVault.current.github, files: githubFiles } : null),
    removeItem: () => { connectionVault.change('github', null); githubFiles = []; },
    setItem: (_, text) => {
      const { accounts, repo, branch, files } = JSON.parse(text);
      connectionVault.change('github', { accounts, repo, branch });
      githubFiles = files || [];
    }
  };
}

async function setupAccount() {
  const app = document.getElementById('app');
  const boot = document.getElementById('boot');
  function lock() {
    app.inert = app.hidden = true;
    document.body.classList.add('locked');
    boot.hidden = false;
    boot.textContent = 'Checking your session…';
  }
  function notifyAndroid(unlocked) {
    try { window.GoliathNative?.dashboardUnlocked?.(unlocked); }
    catch { /* Older Android shells have no session bridge. */ }
  }
  function resetSession() {
    lock();
    notifyAndroid(false);
    connectionVault.clear();
    sessionStorage.removeItem(accountSessionKey);
    location.reload();
  }
  window.addEventListener('pageshow', event => {
    if (event.persisted) { lock(); location.reload(); }
  });
  const url = document.querySelector('meta[name="goliath-supabase-url"]').content;
  const apikey = document.querySelector('meta[name="goliath-supabase-key"]').content;
  const configured = /^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(url) && /^sb_publishable_[\w-]+$/.test(apikey);
  const el = name => document.getElementById('account-' + name);
  const dialog = document.getElementById('account');
  const open = document.getElementById('open-account');
  const id = accountSession?.user.id;
  const label = id ? 'Account' : 'Sign in';
  let session = accountSession;
  let signup = false;
  let probe = 0;
  function network(state) {
    for (const light of document.querySelectorAll('.net-state')) {
      light.dataset.state = light.textContent = state;
      light.title = state === 'Limited' ? 'Unable to reach Goliath sync' : state;
      light.setAttribute('aria-label', light.title);
      light.tabIndex = 0;
    }
  }
  async function checkNetwork() {
    const current = ++probe;
    if (!navigator.onLine) return network('Offline');
    if (!configured) return network('Limited');
    try {
      const response = await fetch(url + '/auth/v1/settings', { headers: { apikey }, cache: 'no-store',
        credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(6000) });
      const settings = await response.json();
      if (current === probe) network(response.ok && settings.external ? 'Online' : 'Limited');
    } catch { if (current === probe) network(navigator.onLine ? 'Limited' : 'Offline'); }
  }
  window.addEventListener('online', checkNetwork);
  window.addEventListener('offline', checkNetwork);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkNetwork(); });
  setInterval(() => { if (!document.hidden) checkNetwork(); }, 60000);
  checkNetwork();
  let busy = false;
  let pending = null;
  let expired = false;
  let lastCheck = 0;
  let retryAfter = 0;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const baseline = uid => JSON.parse(localStorage.getItem(profileKey('goliath.sync', uid)));

  function status(message, alert = false) {
    el('status').textContent = message;
    el('status').toggleAttribute('data-alert', alert);
    open.dataset.account = alert ? 'attention' : id ? 'on' : '';
    open.title = alert ? message : label;
    open.querySelector('span').textContent = alert && id ? 'Check sync' : label;
  }

  function setBusy(value) {
    busy = value;
    for (const button of dialog.querySelectorAll('button:not([data-close])')) button.disabled = value;
  }

  function canReload() {
    if (!id || (!activeRun && !connecting)) return true;
    status('Finish or stop the current command first.', true);
    return false;
  }

  async function request(path, method, body, token) {
    const headers = { apikey, 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (path.startsWith('/rest/') && method !== 'GET') headers.Prefer = 'return=representation';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url + path, {
        method, headers, body: JSON.stringify(body), signal: controller.signal,
        redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store'
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw Object.assign(new Error('Account request failed'), {
        code: response.status, reason: data?.error_code
      });
      return data;
    } finally { clearTimeout(timeout); }
  }

  function credentials(data) {
    if (!data?.access_token || !data.refresh_token || !/^[a-f0-9-]{36}$/i.test(data.user?.id) ||
        (session && data.user.id !== session.user.id)) throw new Error('Unexpected session');
    return { access_token: data.access_token, refresh_token: data.refresh_token,
      expires_at: data.expires_at || Date.now() / 1000 + data.expires_in,
      user: { id: data.user.id, email: data.user.email } };
  }

  let refreshing;
  function refresh() {
    return refreshing ||= renew().finally(() => { refreshing = null; });
  }
  async function renew() {
    try {
      session = credentials(await request('/auth/v1/token?grant_type=refresh_token', 'POST',
        { refresh_token: session.refresh_token }));
      if (id) sessionStorage.setItem(accountSessionKey, JSON.stringify(session));
    } catch (error) {
      if ([400, 401, 403].includes(error.code)) {
        expired = true;
        resetSession();
      }
      throw error;
    }
  }

  async function remote(method, setup, revision, checkOnly = false) {
    const uid = session.user.id;
    let path = '/rest/v1/goliath_setups?select=revision' + (checkOnly ? '' : ',setup');
    if (method !== 'POST') path += '&user_id=eq.' + uid;
    if (method === 'PATCH') path += '&revision=eq.' + encodeURIComponent(revision);
    if (session.expires_at <= Date.now() / 1000 + 60) await refresh();
    const send = () => request(path, method, setup && { setup }, session.access_token);
    const rows = await send().catch(async error => {
      if (error.code !== 401) throw error;
      await refresh();
      return send();
    });
    if (!Array.isArray(rows)) throw new Error('Missing setup response');
    return rows[0];
  }

  async function vaultRemote(box, revision) {
    const method = !box ? 'GET' : revision ? 'PATCH' : 'POST';
    let path = '/rest/v1/goliath_connections?select=revision,nonce,ciphertext';
    if (method !== 'POST') path += '&user_id=eq.' + session.user.id;
    if (revision) path += '&revision=eq.' + encodeURIComponent(revision);
    if (expired || !session || session.offline || !navigator.onLine) throw new Error();
    if (session.expires_at <= Date.now() / 1000 + 60) await refresh();
    const rows = await request(path, method, box, session.access_token);
    if (!Array.isArray(rows)) throw new Error();
    if (box && !rows[0]?.revision) throw Object.assign(new Error('Connection conflict'), { code: 409 });
    return rows[0] || null;
  }

  open.setAttribute('aria-label', label);
  el('title').textContent = label;
  el('form').hidden = !!id || !configured;
  el('controls').hidden = !id;
  el('user').textContent = session?.user.email || '';
  open.onclick = () => {
    showSheet(dialog);
    if (!el('form').hidden) el('email').focus();
    if (id && configured) {
      connections();
      if (!pending) sync();
    }
  };
  dialog.addEventListener('close', () => { el('password').value = ''; });
  dialog.addEventListener('cancel', event => { if (!id) event.preventDefault(); });
  el('forget').onclick = async () => {
    if (!canReload() || !confirm('Remove offline sign-in for this account on this device and sign out?')) return;
    if (!await connectionVault.flush()) return status('Save pending connections before forgetting this device.', true);
    await connectionVault.forget(session.user.email, id);
    el('logout').click();
  };
  el('logout').onclick = async () => {
    if (!canReload()) return;
    setBusy(true);
    if (!await connectionVault.flush() && !confirm('Unsynced connection changes will be lost. Sign out anyway?')) {
      setBusy(false);
      return;
    }
    lock();
    notifyAndroid(false);
    dialog.close();
    connectionVault.clear();
    sessionStorage.removeItem(accountSessionKey);
    if (configured && session.access_token && navigator.onLine) {
      fetch(url + '/auth/v1/logout?scope=local', { method: 'POST', keepalive: true,
        headers: { apikey, Authorization: 'Bearer ' + session.access_token },
        redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer' }).catch(() => {});
    }
    location.reload();
  };
  if (!configured) {
    boot.textContent = 'Sign-in is unavailable. Check the app configuration.';
    el('sync').hidden = true;
    return;
  }

  // Only remember the import choice on this device. Confirmation may open
  // in another browser or cause Android to restart the original WebView.
  const pendingKey = 'goliath.pendingGuestImport.v1';
  const address = () => el('email').value.trim().toLowerCase();
  function pendingImport() {
    try {
      const value = JSON.parse(localStorage.getItem(pendingKey));
      if (value?.expires > Date.now() && value.uid && value.email) return value;
      if (value) localStorage.removeItem(pendingKey);
    } catch { /* Manual import remains available. */ }
    return null;
  }
  function rememberImport(email, uid) {
    try {
      if (uid) localStorage.setItem(pendingKey, JSON.stringify({ email, uid, expires: Date.now() + 86400000 }));
      else if (pendingImport()?.email === email) localStorage.removeItem(pendingKey);
      return true;
    } catch { return false; }
  }
  let restored = null;
  function restoreChoice() {
    const pending = pendingImport();
    const match = pending && address() === pending.email ? pending : null;
    if (match || restored) el('copy').checked = !!match;
    restored = match;
  }
  el('email').addEventListener('input', restoreChoice);
  el('copy').addEventListener('change', () => {
    if (!el('copy').checked) rememberImport(address(), null);
    restored = null;
  });

  function toggle() {
    signup = !signup;
    el('password').value = '';
    el('password').autocomplete = signup ? 'new-password' : 'current-password';
    el('password').minLength = signup ? 8 : 1;
    el('title').textContent = el('submit').textContent = signup ? 'Create account' : 'Sign in';
    el('toggle').textContent = signup ? 'Sign in instead' : 'Create account';
    status(signup ? 'Choose a password with at least 8 characters.' : '');
  }
  el('toggle').onclick = toggle;
  el('form').onsubmit = async event => {
    event.preventDefault();
    if (busy || id || !canReload()) return;
    setBusy(true);
    const email = address();
    const copy = el('copy').checked;
    const expected = restored;
    el('email').readOnly = el('copy').disabled = true;
    status('Connecting…');
    session = null;
    try {
      const password = el('password').value;
      let data;
      try {
        if (!navigator.onLine) throw new TypeError('Offline');
        data = await request('/auth/v1/' + (signup ? 'signup' : 'token?grant_type=password'),
          'POST', { email, password });
      } catch (error) {
        // Never fall back after a rejected password or any server response.
        if (error.code || signup) throw error;
        try {
          const local = await connectionVault.offline(email, password);
          sessionStorage.setItem(accountSessionKey, JSON.stringify(local));
          location.reload();
        } catch {
          status('Offline sign-in failed. Use your saved email and password or connect for the first sign-in on this device.', true);
        }
        return;
      }
      if (signup && data?.id && !data.access_token) {
        const saved = rememberImport(email, copy ? data.id : null);
        toggle();
        restoreChoice();
        status('Check your email to confirm your address. ' + (!copy ? 'Then sign in here.'
          : saved ? 'Return to this app on this device and sign in with the same email to import your saved settings.'
            : 'Return here and select the import checkbox again before signing in.'));
        return;
      }
      session = credentials(data);
      const uid = session.user.id;
      const previous = baseline(uid);
      let row = await remote('GET');
      if (!row) {
        const importGuest = copy && !previous && (!expected || (expected.uid === uid && expected.email === email));
        const initial = deviceSetup(importGuest ? null : uid);
        row = await remote('POST', initial);
      }
      if (!dialog.open || !canReload()) return;
      // A damaged or inaccessible vault must never be replaced with an empty one.
      try { await connectionVault.login(uid, password, vaultRemote, session.user.email); }
      catch { connectionVault.clear(); await connectionVault.forget(email, uid).catch(() => {}); }
      if (!dialog.open || !canReload()) { connectionVault.clear(); return; }
      if (!previous || same(deviceSetup(uid), previous.setup)) applySetup(uid, row);
      sessionStorage.setItem(accountSessionKey, JSON.stringify(session));
      rememberImport(email, null);
      location.reload();
    } catch (error) {
      if (session) connectionVault.clear();
      if (session) status('Could not load your setup. Check the connection and sign in again.', true);
      else if (signup && error.code >= 500) status('The account service could not complete signup. Confirmation email delivery may be unavailable. Try again later.', true);
      else if (error.reason === 'email_not_confirmed') status('Confirm your email before signing in.', true);
      else if (error.reason === 'email_address_not_authorized') status('Public registration is waiting for email delivery setup.', true);
      else if (error.code === 429) status('Too many attempts. Please try again later.', true);
      else if (!error.code) status('Connect to the internet to create an account.', true);
      else status(signup ? 'Could not create account. Check your email and password or try signing in.'
        : 'Sign-in failed. Check your connection, email and password.', true);
    } finally {
      el('email').readOnly = el('copy').disabled = false;
      el('password').value = '';
      setBusy(false);
    }
  };
  if (!id) {
    notifyAndroid(false);
    boot.hidden = true;
    try {
      el('copy').parentElement.hidden = !pendingImport() && !['cloud', 'agents', 'prompts.v1', 'voice', 'speak']
        .some(name => localStorage.getItem('goliath.' + name));
    } catch { /* Sign-in reports storage errors. */ }
    dialog.showModal();
    return;
  }

  // Never start commands, model discovery or device integrations based on a
  // locally supplied user ID. Verify the bearer token and match the identity.
  lock();
  try {
    let localOnly = session.offline || !navigator.onLine;
    if (!localOnly) {
      try {
        if (!Number.isFinite(session.expires_at) || session.expires_at <= Date.now() / 1000 + 60) await refresh();
        const user = await request('/auth/v1/user', 'GET', undefined, session.access_token);
        if (user?.id !== id || user.is_anonymous || !user.email) return resetSession();
        el('user').textContent = user.email;
      } catch (error) {
        if (error.code || expired) throw error;
        localOnly = true;
      }
    }
    await connectionVault.resume(id, vaultRemote, localOnly ? session.user.email : null);
    if (localOnly && (!session.user.email || !connectionVault.unlocked)) return resetSession();
    if (!localOnly) await connectionVault.pull();
    await Promise.all(['devices', 'chat', 'command-display', 'dashboard'].map(name => new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.async = false;
      script.onload = resolve;
      script.onerror = reject;
      script.src = name + '.js?v=20270101c';
      document.head.append(script);
    })));
    boot.hidden = true;
    document.body.classList.remove('locked');
    app.hidden = app.inert = false;
    notifyAndroid(true);
    window.dispatchEvent(new Event('dashboard-unlocked'));
    window.dispatchEvent(new Event('resize'));
  } catch (error) {
    if (expired) return;
    if ([401, 403].includes(error.code)) return resetSession();
    boot.textContent = 'Could not open Goliath. Check your connection and retry.';
    const retry = document.createElement('button');
    retry.textContent = 'Retry';
    retry.onclick = () => location.reload();
    const again = document.createElement('button');
    again.textContent = 'Sign out';
    again.onclick = resetSession;
    boot.append(document.createElement('br'), retry, again);
    return;
  }

  // Credentials are never part of the settings snapshot. Import only a
  // user-selected connection and never replace an existing account key.
  function guestStore(name) {
    try { return JSON.parse(localStorage.getItem('goliath.' + name)) || {}; }
    catch { return {}; }
  }

  function addCloudKey(provider, key, models, active) {
    if (!Object.hasOwn(cloudProviders, provider) || typeof key !== 'string' || !key) throw new Error();
    const store = readCloudStore();
    if (store.keys[provider]) return false;
    store.keys[provider] = key;
    store.models[provider] = Array.isArray(models) ? models.filter(item => typeof item === 'string') : [];
    const preferred = deviceSetup(id).model || active;
    if (!store.active && preferred?.provider === provider && store.models[provider].includes(preferred.id)) {
      store.active = { provider, id: preferred.id };
    }
    if (!writeCloudStore(store)) throw new Error();
    return true;
  }

  function action(parent, label, run) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.onclick = async () => {
      if (busy || expired || !canReload()) return;
      if (pending) return status('Resolve the settings update before copying connections.', true);
      try {
        if (await run() && await connectionVault.flush()) location.reload();
      } catch { status('Could not save the connection. Check storage and sign in again.', true); }
    };
    el(parent).append(button);
  }

  function connections() {
    const guest = guestStore('cloud');
    const current = readCloudStore();
    el('restore').replaceChildren();
    for (const [name, provider] of Object.entries(cloudProviders)) {
      const label = name === 'anthropic' ? 'Claude' : provider.label;
      if (name === 'anthropic' && !connectionVault.unlocked) continue;
      if (!current.keys[name] && guest.keys?.[name]) {
        action('restore', 'Copy ' + label + ' key and reload', () => {
          const source = guestStore('cloud');
          if (addCloudKey(name, source.keys?.[name], source.models?.[name], source.active)) return true;
          else status('This provider is already connected.', true);
        });
      }
    }
    // A user can confirm in a different browser and accidentally initialize
    // an empty account there. Recover only items missing from this profile.
    const missing = (source, target) => source.filter(item => !target.some(entry => entry.id === item.id));
    for (const [field, name, limit] of [['prompts', 'prompts.v1', 100], ['agents', 'agents', 24]]) {
      const guestItems = guestStore(name);
      if (!Array.isArray(guestItems) || !guestItems.length) continue;
      const source = portableSetup({ [field]: guestItems })[field];
      const count = missing(source, deviceSetup(id)[field]).length;
      if (!count) continue;
      action('restore', 'Copy missing ' + field + ' and reload', () => {
        const storage = profileKey('goliath.' + name);
        const items = JSON.parse(localStorage.getItem(storage) || '[]');
        const incoming = missing(source, items);
        if (items.length + incoming.length > limit) {
          status('Make space first. The limit is ' + limit + ' ' + field + '.', true);
          return;
        }
        const safe = field === 'agents' ? incoming.map(a => ({ ...a, tools: 'none', servers: [], autoRun: false })) : incoming;
        localStorage.setItem(storage, JSON.stringify(items.concat(safe)));
        location.reload();
      });
    }
    const github = guestStore('github');
    if (connectionVault.unlocked && !goliathGitHub.connected() && (github.token || github.accounts?.length)) {
      action('restore', 'Copy GitHub accounts and reload', () => {
        const source = guestStore('github');
        if (goliathGitHub.connected()) return;
        const accounts = (source.accounts || [source]).map(goliathGitHub.cleanAccount).filter(Boolean);
        if (!accounts.length) throw new Error();
        localStorage.removeItem(goliathGitHub.askKey);
        goliathGitHub.write({ accounts, repo: source.repo, branch: source.branch });
        return true;
      });
    }
    el('legacy').hidden = !el('restore').childElementCount;
  }

  function offer(row, dirty) {
    pending = row;
    el('pull').hidden = false;
    el('push').hidden = !dirty;
    el('sync').hidden = true;
    status(dirty ? 'Both copies changed. Choose which setup to keep. The other copy will be replaced.'
      : 'New settings are available. Save any drafts before reloading.', true);
  }

  async function sync(replace = false) {
    if (busy || expired || (!replace && pending)) return;
    if (session.offline || !navigator.onLine) {
      status(session.offline ? 'Local session. Sign in online to resume cloud sync.' : 'Offline · working locally.');
      return;
    }
    setBusy(true);
    lastCheck = Date.now();
    try {
      const local = deviceSetup(id);
      const saved = baseline(id);
      const dirty = !same(local, saved?.setup);
      let row;
      if (replace || (dirty && saved)) row = await remote('PATCH', local, replace ? pending.revision : saved.revision);
      if (!dirty && saved && !replace) {
        const head = await remote('GET', undefined, undefined, true);
        if (head?.revision === saved.revision) row = saved;
      }
      if (!row) row = await remote('GET');
      if (!row) row = await remote('POST', local);
      const setup = portableSetup(row.setup);
      if (!same(setup, local)) {
        offer(row, !same(deviceSetup(id), saved?.setup));
        return;
      }
      localStorage.setItem(profileKey('goliath.sync'), JSON.stringify({ revision: row.revision, setup }));
      pending = null;
      retryAfter = 0;
      el('sync').hidden = false;
      el('pull').hidden = el('push').hidden = true;
      const m = setup.model;
      status('Synced · ' + new Date().toLocaleTimeString() +
        (m && !readCloudStore().active ? '. Connect ' + cloudProviders[m.provider].label + ' here to use ' + m.id + '.' : ''));
    } catch {
      retryAfter = Date.now() + 30000;
      status(expired ? 'Session expired. Sign out and sign back in to resume sync.'
        : 'Could not sync. Changes stay on this device. Retry when connected.', true);
    } finally { setBusy(false); }
  }

  el('pull').onclick = () => {
    if (!pending || !canReload()) return;
    try {
      applySetup(id, pending);
      location.reload();
    } catch { status('Could not store settings. Check available device space.', true); }
  };
  el('push').onclick = () => sync(true);
  async function refreshAll() {
    if (session.offline || !navigator.onLine) return sync();
    if (busy || expired || activeRun || connecting) {
      if (activeRun || connecting) status('Finish your command before refreshing connections.', true);
      return;
    }
    setBusy(true);
    try {
      if (await connectionVault.pull()) {
        window.dispatchEvent(new Event('goliath-vault'));
        goliathGitHub.repos.clear();
        goliathGitHub.changed();
        if (dialog.open) connections();
      }
    } finally { setBusy(false); }
    sync();
  }
  el('sync').onclick = refreshAll;
  window.addEventListener('online', refreshAll);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
  setInterval(() => {
    if (session.offline || !navigator.onLine || busy || expired || document.hidden || Date.now() < retryAfter) return;
    try {
      const dirty = !same(deviceSetup(id), baseline(id)?.setup);
      if (pending) {
        if (dirty && el('push').hidden) offer(pending, true);
      } else if (Date.now() - lastCheck >= (dirty ? 2000 : 60000)) sync();
    } catch { status('Cannot read settings. Check device storage.', true); }
  }, 2000);
  status('Checking for changes…');
  sync();
}

if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', setupAccount, { once: true });

// Installed Android and Windows shells already provide their own offline files.
if (typeof document !== 'undefined' && 'serviceWorker' in navigator &&
    (location.hostname === 'machine10101-vibes.github.io' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('./offline.js', { updateViaCache: 'none' }).catch(() => {
    document.getElementById('account-vault').title = 'Offline page storage is unavailable in this browser.';
  });
}
