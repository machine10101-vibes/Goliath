const recordsKey = 'goliath.records.v1';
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
