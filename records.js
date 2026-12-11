const recordsKey = 'goliath.records.v1';
const activityLimit = 40;
const threadLimit = 20;
const messageLimit = 40;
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

function emptyRecords() {
  const thread = emptyThread();
  return {
    activity: [{ title: 'Dashboard ready', time: new Date() }],
    completed: 0,
    projectInstructions: '',
    threads: [thread],
    currentThreadId: thread.id
  };
}

function readString(value, max) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function readMessages(list) {
  const messages = [];
  if (!Array.isArray(list)) return messages;
  for (const item of list.slice(0, messageLimit)) {
    if (!item || (item.role !== 'user' && item.role !== 'assistant') || typeof item.content !== 'string') continue;
    const time = new Date(item.createdAt);
    messages.push({
      id: readString(item.id, 80) || newId(),
      role: item.role,
      content: item.content.slice(0, 8000),
      status: messageStatuses.has(item.status) ? item.status : 'complete',
      model: readString(item.model, 120) || null,
      meta: readString(item.meta, 80),
      createdAt: Number.isNaN(time.valueOf()) ? new Date().toISOString() : time.toISOString()
    });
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

function readRecords() {
  try {
    const raw = JSON.parse(localStorage.getItem(recordsKey) || '');
    if (!raw || (raw.version !== 1 && raw.version !== 2) || !Array.isArray(raw.activity)) return emptyRecords();
    const activity = [];
    for (const event of raw.activity.slice(0, activityLimit)) {
      if (!event || typeof event.title !== 'string') continue;
      const time = new Date(event.time);
      if (!event.title.trim() || Number.isNaN(time.valueOf())) continue;
      const item = { title: event.title.slice(0, 500), time };
      if (resultValues.has(event.result)) item.result = event.result;
      activity.push(item);
    }
    const base = emptyRecords();
    const threads = readThreads(raw.threads, base.threads);
    const currentThreadId = threads.some((thread) => thread.id === raw.currentThreadId)
      ? raw.currentThreadId
      : threads[0].id;
    const completed = Number.isInteger(raw.completed) && raw.completed >= 0 ? raw.completed : 0;
    return {
      activity: activity.length ? activity : base.activity,
      completed,
      projectInstructions: readString(raw.projectInstructions, 4000),
      threads,
      currentThreadId
    };
  } catch {
    return emptyRecords();
  }
}

function writeRecords(session) {
  try {
    localStorage.setItem(recordsKey, JSON.stringify({
      version: 2,
      workspace: 'local-operator',
      activity: session.activity.slice(0, activityLimit).map((event) => ({
        title: event.title,
        result: event.result,
        time: event.time.toISOString()
      })),
      completed: session.completed,
      projectInstructions: readString(session.projectInstructions, 4000),
      currentThreadId: session.currentThreadId,
      threads: session.threads.slice(0, threadLimit).map((thread) => ({
        id: thread.id,
        title: thread.title,
        parentId: thread.parentId,
        createdAt: thread.createdAt,
        messages: readMessages(thread.messages)
      }))
    }));
  } catch {
    /* Storage can be blocked; the session still works in memory. */
  }
}
