import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const store = new Map();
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
  crypto: { randomUUID: () => 'id-test' }
};
vm.runInNewContext(readFileSync('records.js', 'utf8') + '\nthis.readRecords = readRecords; this.writeRecords = writeRecords;', context);

store.set('goliath.records.v1', JSON.stringify({
  version: 1,
  activity: [{ title: 'Dashboard ready', time: new Date().toISOString(), result: 'complete' }],
  completed: 2
}));
const migrated = context.readRecords();
if (migrated.completed !== 2) throw new Error('v1 completed count should survive.');
if (!migrated.threads.length || !migrated.currentThreadId) throw new Error('v1 records should gain an empty thread.');
if (migrated.projectInstructions !== '') throw new Error('Missing instructions should be empty.');
context.writeRecords(migrated);
const written = JSON.parse(store.get('goliath.records.v1'));
if (written.version !== 2) throw new Error('writeRecords should persist records v2.');
if (!written.threads[0].id) throw new Error('v2 threads should be written.');

written.projectInstructions = 'Be concise.';
written.threads[0].title = 'Hello';
written.threads[0].messages = [{
  id: 'm1',
  role: 'user',
  content: 'Hi',
  status: 'complete',
  model: null,
  createdAt: new Date().toISOString()
}];
store.set('goliath.records.v1', JSON.stringify(written));
const loaded = context.readRecords();
if (loaded.projectInstructions !== 'Be concise.' || loaded.threads[0].messages[0].content !== 'Hi') {
  throw new Error('v2 threads and instructions should round-trip.');
}

console.log('Records checks passed.');
