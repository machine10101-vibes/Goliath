// Each tab has one identity. Freeze its namespace until reload so a late write
// from the previous dashboard cannot land in another account.
const accountSessionKey = 'goliath.session.v1';
const accountSession = (() => {
  try {
    const value = JSON.parse(sessionStorage.getItem(accountSessionKey));
    if (/^[a-f0-9-]{36}$/i.test(value?.user?.id) && value.access_token && value.refresh_token) return value;
  } catch { /* Guest mode remains usable without storage. */ }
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

function setupAccount() {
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
    if (!activeRun && !connecting) return true;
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

  async function refresh() {
    try {
      session = credentials(await request('/auth/v1/token?grant_type=refresh_token', 'POST',
        { refresh_token: session.refresh_token }));
      if (id) sessionStorage.setItem(accountSessionKey, JSON.stringify(session));
    } catch (error) {
      if ([400, 401, 403].includes(error.code)) expired = true;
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
  dialog.addEventListener('cancel', event => { if (busy && !id) event.preventDefault(); });
  el('logout').onclick = async () => {
    if (!canReload()) return;
    setBusy(true);
    sessionStorage.removeItem(accountSessionKey);
    if (configured) {
      fetch(url + '/auth/v1/logout?scope=local', { method: 'POST', keepalive: true,
        headers: { apikey, Authorization: 'Bearer ' + session.access_token },
        redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer' }).catch(() => {});
    }
    location.reload();
  };
  if (!configured) {
    status('Account sync isn’t configured yet. You can keep working as a guest.');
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
      const data = await request('/auth/v1/' + (signup ? 'signup' : 'token?grant_type=password'),
        'POST', { email: el('email').value.trim(), password: el('password').value });
      if (signup && data?.id && !data.access_token) {
        const saved = rememberImport(email, copy ? data.id : null);
        toggle();
        restoreChoice();
        status('Check your email to confirm your address. ' + (!copy ? 'Then sign in here.'
          : saved ? 'Return to this app on this device and sign in with the same email to copy your guest settings.'
            : 'Return here and select the guest settings checkbox again before signing in.'));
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
      if (!previous || same(deviceSetup(uid), previous.setup)) applySetup(uid, row);
      sessionStorage.setItem(accountSessionKey, JSON.stringify(session));
      rememberImport(email, null);
      location.reload();
    } catch (error) {
      if (session) status('Could not load your setup. Check the connection and sign in again.', true);
      else if (signup && error.code >= 500) status('The account service could not complete signup. Confirmation email delivery may be unavailable. Your guest data is still here. Try again later.', true);
      else if (error.reason === 'email_not_confirmed') status('Confirm your email before signing in.', true);
      else if (error.reason === 'email_address_not_authorized') status('Public registration is waiting for email delivery setup. You can continue as a guest.', true);
      else if (error.code === 429) status('Too many attempts. Please try again later.', true);
      else if (!error.code) status('Could not reach the account service. Your guest data is still here. Check your connection and retry.', true);
      else status(signup ? 'Could not create account. Check your email and password or try signing in.'
        : 'Sign-in failed. Check your connection, email and password.', true);
    } finally {
      el('email').readOnly = el('copy').disabled = false;
      el('password').value = '';
      setBusy(false);
    }
  };
  if (!id) return;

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
    button.onclick = () => {
      if (busy || expired || !canReload()) return;
      if (pending) return status('Resolve the settings update before copying connections.', true);
      try { run(); } catch { status('Could not save the connection. Check device storage.', true); }
    };
    el(parent).append(button);
  }

  function connections() {
    const guest = guestStore('cloud');
    const current = readCloudStore();
    el('restore').replaceChildren();
    el('send').replaceChildren();
    for (const [name, provider] of Object.entries(cloudProviders)) {
      const label = name === 'anthropic' ? 'Claude' : provider.label;
      if (current.keys[name]) {
        action('send', 'Create ' + label + ' code', () => transfer('send', name));
      } else if (guest.keys?.[name]) {
        action('restore', 'Copy ' + label + ' key and reload', () => {
          const source = guestStore('cloud');
          if (addCloudKey(name, source.keys?.[name], source.models?.[name], source.active)) location.reload();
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
    if (!goliathGitHub.connected() && (github.token || github.accounts?.length)) {
      action('restore', 'Copy GitHub accounts and reload', () => {
        const source = guestStore('github');
        if (goliathGitHub.connected()) return;
        const accounts = (source.accounts || [source]).map(goliathGitHub.cleanAccount).filter(Boolean);
        if (!accounts.length) throw new Error();
        localStorage.removeItem(goliathGitHub.askKey);
        goliathGitHub.write({ accounts, repo: source.repo, branch: source.branch });
        location.reload();
      });
    }
    el('guest').hidden = !el('restore').childElementCount;
  }

  // The server receives only a sealed package. The random AES key is shown
  // once on the sending device and entered manually on the receiving device.
  const encode = value => new TextEncoder().encode(value);
  const additionalData = encode('goliath/transfer/v1/' + id);
  const base64 = bytes => btoa(String.fromCharCode(...bytes));
  let ticket = null;
  let hideCode;
  function clearCode() {
    clearTimeout(hideCode);
    el('issued').hidden = true;
    el('code').value = el('receive').value = '';
    ticket = null;
  }
  async function transfer(mode, name) {
    if (busy || expired || (mode === 'receive' && !canReload())) return;
    const report = message => { el('transfer-status').textContent = message; };
    const rpc = (operation, body) => request('/rest/v1/rpc/goliath_' + operation + '_connections',
      'POST', body, session.access_token);
    setBusy(true);
    report('Working…');
    try {
      if (session.expires_at <= Date.now() / 1000 + 60) await refresh();
      if (mode === 'cancel') {
        await rpc('finish', { expected: ticket });
        clearCode();
        report('Transfer canceled.');
        return;
      }
      if (mode === 'send') {
        const key = readCloudStore().keys[name];
        if (!key) throw new Error();
        const secret = crypto.getRandomValues(new Uint8Array(16));
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const aes = await crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt']);
        const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, aes,
          encode(JSON.stringify({ provider: name, key })));
        const next = await rpc('send', { payload: base64(iv) + base64(new Uint8Array(data)) });
        if (!next || !dialog.open) return;
        clearCode();
        ticket = next;
        el('code').value = Array.from(secret, b => b.toString(16).padStart(2, '0')).join('').match(/.{4}/g).join('-');
        el('issued').hidden = false;
        hideCode = setTimeout(clearCode, 600000);
        report('Enter this code on your other device. Closing Account hides it.');
        return;
      }
      const code = el('receive').value.replace(/[\s-]/g, '');
      if (!/^[0-9a-f]{32}$/i.test(code)) return report('Enter all 32 characters of the transfer code.');
      const [item] = await rpc('get', {});
      if (!item) return report('No active transfer. Create a new code on the first device.');
      const secret = Uint8Array.from(code.match(/../g), b => parseInt(b, 16));
      const aes = await crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['decrypt']);
      const bytes = Uint8Array.from(atob(item.ciphertext), c => c.charCodeAt(0));
      const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData }, aes, bytes.slice(12));
      const { provider, key } = JSON.parse(new TextDecoder().decode(data));
      if (!Object.hasOwn(cloudProviders, provider) || typeof key !== 'string' || !key) throw new Error();
      if (readCloudStore().keys[provider]) return report('Already connected. Your existing key was kept.');
      report('Checking the key with ' + cloudProviders[provider].label + '…');
      const models = await listCloudModels(cloudProviders[provider], key, AbortSignal.timeout(20000));
      if (!models.length || !dialog.open || !canReload()) return report('No models available. Try again.');
      if (!await rpc('finish', { expected: item.ticket })) return report('Code expired or already used.');
      if (!addCloudKey(provider, key, models)) return report('Already connected. Your existing key was kept.');
      clearCode();
      location.reload();
    } catch {
      report('Transfer failed. Check the code, provider access and connection, then retry.');
    } finally { setBusy(false); }
  }
  el('code').onclick = () => el('code').select();
  el('cancel-transfer').onclick = () => transfer('cancel');
  el('import').onclick = () => transfer('receive');
  dialog.addEventListener('close', () => {
    clearCode();
    el('transfer-status').textContent = '';
  });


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
  el('sync').onclick = () => sync();
  window.addEventListener('online', () => sync());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
  setInterval(() => {
    if (busy || expired || document.hidden || Date.now() < retryAfter) return;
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
