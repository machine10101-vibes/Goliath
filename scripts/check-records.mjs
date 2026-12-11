import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const store = new Map();
let ids = 0;
const context = {
  localStorage: {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    }
  },
  Date,
  crypto: { randomUUID: () => 'id-' + (++ids) }
};
vm.runInNewContext(readFileSync('records.js', 'utf8') + '\nthis.readRecords = readRecords; this.writeRecords = writeRecords; this.emptyProject = emptyProject;', context);

store.set('goliath.records.v1', JSON.stringify({
  version: 1,
  activity: [{ title: 'Dashboard ready', time: new Date().toISOString(), result: 'complete' }],
  completed: 2
}));
const migrated = context.readRecords();
if (migrated.completed !== 2) throw new Error('v1 completed count should survive.');
if (migrated.mode !== 'chat') throw new Error('Older records should open in chat.');
if (migrated.projects.length !== 1 || migrated.projects[0].name !== 'Untitled') throw new Error('v1 records should gain an empty project.');
if (migrated.projects[0].instructions !== '') throw new Error('Missing instructions should be empty.');
context.writeRecords(migrated);
const written = JSON.parse(store.get('goliath.records.v1'));
if (written.version !== 3) throw new Error('writeRecords should persist records v3.');
if (written.chatThread || written.threads) throw new Error('Saved records should not keep a chat log.');

store.set('goliath.records.v1', JSON.stringify({
  version: 2,
  activity: [{ title: 'Dashboard ready', time: new Date().toISOString(), result: 'complete' }],
  completed: 1,
  projectInstructions: 'Be concise.',
  currentThreadId: 'thread-1',
  threads: [{
    id: 'thread-1',
    title: 'Hello',
    parentId: null,
    createdAt: new Date().toISOString(),
    messages: [{
      id: 'm1',
      role: 'user',
      content: 'Hi',
      status: 'complete',
      model: null,
      createdAt: new Date().toISOString()
    }]
  }]
}));
const loaded = context.readRecords();
if (loaded.projects[0].name !== 'Saved' || loaded.projects[0].instructions !== 'Be concise.') {
  throw new Error('A saved v2 conversation should become a project named Saved.');
}
if (loaded.projects[0].threads[0].messages[0].content !== 'Hi') throw new Error('v2 messages should move into the project.');

loaded.projects[0].threads[0].messages.push({
  id: 'm2',
  role: 'assistant',
  content: 'Ready to commit 1 file.',
  status: 'complete',
  model: 'test',
  createdAt: new Date().toISOString(),
  edit: {
    message: 'Explain the app',
    repo: 'ada/tools',
    branch: 'main',
    files: [{ path: 'README.md', content: '# Tools\n' }, { path: '../secret', content: 'no' }],
    status: 'ready',
    detail: ''
  }
});
loaded.projects[0].name = 'Alpha';
loaded.chatThread = { messages: [{ content: 'what is 10 + 10' }] };
context.writeRecords(loaded);
const saved = JSON.parse(store.get('goliath.records.v1'));
if (saved.projects[0].name !== 'Alpha') throw new Error('A project name should round-trip.');
if (JSON.stringify(saved).includes('10 + 10')) throw new Error('Chat text must not be written to storage.');

const again = context.readRecords();
if (again.projects[0].name !== 'Alpha' || again.mode !== 'chat') throw new Error('v3 projects should round-trip and keep chat as the default mode.');
const kept = again.projects[0].threads[0].messages.find((message) => message.edit);
if (!kept || kept.edit.files.length !== 1 || kept.edit.files[0].path !== 'README.md') {
  throw new Error('A repository edit should round-trip, and a parent path should be dropped.');
}

console.log('Records checks passed.');
